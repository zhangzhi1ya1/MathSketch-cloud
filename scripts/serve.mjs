/** Node HTTP adapter for the built Worker. No dotenv, SDK or paid provider fallback.
 * Importing this module does not bind a port, load a model, or read process.env.
 */
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { mkdir, readFile, writeFile, rename } from 'node:fs/promises';
import { createHash, timingSafeEqual, randomUUID } from 'node:crypto';
import { isIP } from 'node:net';

const DEFAULT_MODEL = 'qwen3.5:9b-q4_K_M';
const MAX_BODY_BYTES = 7_100_000;
const MAX_EVENT_BYTES = 4 * 1024 * 1024;
const utf8 = new TextDecoder('utf-8', { fatal: true });

class HttpError extends Error {
  constructor(status, message) { super(message); this.status = status; }
}

function json(res, status, value, extra = {}) {
  if (res.destroyed || res.writableEnded) return;
  res.writeHead(status, { 'Content-Type': 'application/json;charset=utf-8', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff', ...extra });
  res.end(JSON.stringify(value));
}

function publicOrigin(value) {
  if (!value) return null;
  try {
    const url = new URL(value);
    if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password || url.pathname !== '/' || url.search || url.hash) throw Error();
    return url.origin;
  } catch { throw Error('PUBLIC_BASE_URL must be a complete HTTP(S) origin without credentials or a path.'); }
}

function positiveInteger(value, fallback, name) {
  if (value === undefined || value === '') return fallback;
  if (!/^\d+$/.test(String(value)) || !Number.isSafeInteger(Number(value)) || Number(value) <= 0) throw Error(`${name} must be a positive integer.`);
  return Number(value);
}

/** Explicit server-only environment mapping; credentials never enter app assets. */
export function settingsFromEnvironment(values = {}) {
  const port = positiveInteger(values.PORT, 8001, 'PORT');
  if (port > 65535) throw Error('PORT is out of range.');
  const host = values.HOST || '127.0.0.1';
  if (!isIP(host)) throw Error('HOST must be an explicit IP address.');
  return {
    host, port, publicBaseUrl: publicOrigin(values.PUBLIC_BASE_URL),
    dataDir: values.DATA_DIR || '.local-data',
    apiToken: values.MATHSKETCH_API_TOKEN || '',
    maxRequestsPerWindow: positiveInteger(values.RATE_LIMIT_MAX, 6, 'RATE_LIMIT_MAX'),
    windowMs: positiveInteger(values.RATE_LIMIT_WINDOW_MS, 60_000, 'RATE_LIMIT_WINDOW_MS'),
    trustProxy: values.TRUST_PROXY === 'true',
    env: {
      LOCAL_MODEL: values.LOCAL_MODEL !== 'false',
      MODEL_API_KEY: values.MODEL_API_KEY || values.DASHSCOPE_API_KEY || '',
      MODEL_NAME: values.MODEL_NAME || '',
      MODEL_BASE_URL: values.MODEL_BASE_URL || '',
      LOCAL_MODEL_NAME: values.LOCAL_MODEL_NAME || DEFAULT_MODEL,
      LOCAL_MODEL_BASE_URL: values.LOCAL_MODEL_BASE_URL || 'http://127.0.0.1:11434',
      LOCAL_MODEL_NUM_CTX: positiveInteger(values.LOCAL_MODEL_NUM_CTX, 16384, 'LOCAL_MODEL_NUM_CTX'),
    },
  };
}

export function createFileStore(directory) {
  const root = path.resolve(directory);
  function filename(key) {
    if (typeof key !== 'string' || key.includes('\\') || key.includes('\0')) throw Error('Invalid storage key.');
    const result = path.resolve(root, key);
    if (!result.startsWith(root + path.sep)) throw Error('Invalid storage key.');
    return result;
  }
  return {
    async put(key, value) {
      const target = filename(key); await mkdir(path.dirname(target), { recursive: true });
      const temporary = `${target}.${randomUUID()}.tmp`;
      await writeFile(temporary, value, 'utf8');
      await rename(temporary, target);
    },
    async get(key) {
      try { const value = await readFile(filename(key), 'utf8'); return { text: async () => value }; }
      catch (error) { if (error.code === 'ENOENT') return null; throw error; }
    },
  };
}

function tokenMatches(actual, expected) {
  if (typeof actual !== 'string') return false;
  const digest = value => createHash('sha256').update(value).digest();
  return timingSafeEqual(digest(actual), digest(expected));
}

async function readInput(req, maximum) {
  if (Number(req.headers['content-length'] || 0) > maximum) throw new HttpError(413, '题目图片过大，请压缩后重试。');
  const chunks = []; let total = 0;
  for await (const chunk of req.iterator({ destroyOnReturn: false })) {
    total += chunk.length;
    if (total > maximum) throw new HttpError(413, '题目图片过大，请压缩后重试。');
    chunks.push(chunk);
  }
  let value;
  try { value = JSON.parse(utf8.decode(Buffer.concat(chunks))); }
  catch { throw new HttpError(400, '请提交有效的 JSON 题目。'); }
  if (!value || typeof value !== 'object' || Array.isArray(value) || Object.keys(value).some(key => !['kind', 'text', 'image'].includes(key)) ||
      !['path', 'journey'].includes(value.kind) || typeof value.text !== 'string' || value.text.length > 6000 || (!value.text.trim() && !value.image)) {
    throw new HttpError(422, '请输入完整题目或上传图片，并明确选择路径或行程题型。');
  }
  const image = value.image ?? null;
  if (image !== null && (typeof image !== 'string' || image.length > 7_000_000 || !/^data:image\/(png|jpeg|webp);base64,[A-Za-z0-9+/=]+$/.test(image))) {
    throw new HttpError(422, '请选择不超过5 MB的PNG、JPG或WebP图片。');
  }
  return { kind: value.kind, text: value.text, image };
}

function wantsSvg(accept = '') {
  let svg = 0, json = 0;
  for (const part of accept.toLowerCase().split(',')) {
    const [type, ...parameters] = part.trim().split(';');
    const parameter = parameters.map(value => value.trim()).find(value => value.startsWith('q='));
    const quality = parameter ? Number(parameter.slice(2)) : 1;
    if (!Number.isFinite(quality) || quality <= 0 || quality > 1) continue;
    if (type === 'image/svg+xml') svg = Math.max(svg, quality);
    if (type === 'application/json') json = Math.max(json, quality);
  }
  return svg > 0 && svg >= json;
}

/** This function always consumes to EOF, even after a terminal/protocol error.
 * Releasing a lock after cancelling the body could leave its model still busy.
 */
async function diagramResult(response) {
  let terminal = null; let invalid = false; let buffered = ''; let bytes = 0;
  const decoder = new TextDecoder();
  function event(line) {
    if (!line.trim() || invalid) return;
    let value;
    try { value = JSON.parse(line); } catch { invalid = true; return; }
    if (!value || typeof value !== 'object' || terminal) { invalid = true; return; }
    if (value.status === 'running') return;
    if (['rendered', 'needs_clarification', 'failed'].includes(value.status)) terminal = value;
    else invalid = true;
  }
  if (response.body) {
    for await (const chunk of response.body) {
      bytes += chunk.byteLength;
      if (bytes > MAX_EVENT_BYTES * 2) { invalid = true; buffered = ''; continue; }
      if (invalid) continue;
      buffered += decoder.decode(chunk, { stream: true });
      if (buffered.length > MAX_EVENT_BYTES) { invalid = true; buffered = ''; continue; }
      let boundary;
      while ((boundary = buffered.indexOf('\n')) !== -1) {
        event(buffered.slice(0, boundary)); buffered = buffered.slice(boundary + 1);
      }
    }
  }
  if (!invalid) { buffered += decoder.decode(); if (buffered.trim()) event(buffered); }
  if (!response.ok) return { status: response.status >= 500 ? 503 : response.status, body: { status: 'failed', message: '生成服务暂时无法处理请求，请稍后重试。' } };
  if (invalid || !terminal) return { status: 502, body: { status: 'failed', message: '生成响应未完成，请重试。' } };
  if (terminal.status === 'needs_clarification') {
    const questions = Array.isArray(terminal.questions) ? terminal.questions.filter(question => typeof question === 'string' && question.trim()).slice(0, 8).map(question => question.slice(0, 500)) : [];
    return { status: 422, body: { status: 'needs_clarification', questions: questions.length ? questions : ['请补充完整、清晰的题目条件。'] } };
  }
  if (terminal.status === 'failed') return { status: 502, body: { status: 'failed', message: '模型暂时未能可靠生成图示，请补充清晰条件后重试。' } };
  if (typeof terminal.id !== 'string' || !terminal.id || typeof terminal.svg !== 'string' || !terminal.svg.startsWith('<svg')) {
    return { status: 502, body: { status: 'failed', message: '生成图片内容无效，请重试。' } };
  }
  return { status: 200, body: { id: terminal.id, svg: terminal.svg } };
}

async function forwardResponse(response, res) {
  let disconnected = res.destroyed;
  const markDisconnected = () => { disconnected = true; };
  res.on('close', markDisconnected); res.on('error', markDisconnected);
  try {
    if (!disconnected) res.writeHead(response.status, Object.fromEntries(response.headers));
    if (response.body) for await (const chunk of response.body) {
      if (disconnected || res.destroyed || res.writableEnded) continue;
      // Drain the model independently of a slow receiver. Node's outgoing
      // queue is bounded; disconnect a stalled receiver rather than blocking
      // the model slot or allowing its queue to grow without a limit.
      if (res.writableLength + chunk.byteLength > MAX_EVENT_BYTES * 2) {
        disconnected = true; res.destroy(); continue;
      }
      try { res.write(chunk); } catch { disconnected = true; }
    }
    if (!disconnected && !res.destroyed && !res.writableEnded) res.end();
  } finally { res.off('close', markDisconnected); res.off('error', markDisconnected); }
}

/** Returns an unbound HTTP server. Tests can inject a memory Worker and storage.
 * waitForIdle() is useful when shutting down after a disconnected client.
 */
export function createMathSketchServer({ worker, env = {}, dataDir = '.local-data', publicBaseUrl = null,
  apiToken = '', maxRequestsPerWindow = 6, windowMs = 60_000, now = Date.now, trustProxy = false,
  maxBodyBytes = MAX_BODY_BYTES } = {}) {
  if (!worker || typeof worker.fetch !== 'function') throw Error('A built Worker fetch handler is required.');
  const publicBase = publicOrigin(publicBaseUrl);
  maxRequestsPerWindow = positiveInteger(maxRequestsPerWindow, 6, 'maxRequestsPerWindow');
  windowMs = positiveInteger(windowMs, 60_000, 'windowMs');
  const localEnv = { BUCKET: env.BUCKET || createFileStore(dataDir),
    LOCAL_MODEL: env.LOCAL_MODEL !== false,
    MODEL_API_KEY: env.MODEL_API_KEY || '',
    MODEL_NAME: env.MODEL_NAME || '',
    MODEL_BASE_URL: env.MODEL_BASE_URL || '',
    LOCAL_MODEL_NAME: env.LOCAL_MODEL_NAME || DEFAULT_MODEL,
    LOCAL_MODEL_BASE_URL: env.LOCAL_MODEL_BASE_URL || 'http://127.0.0.1:11434',
    LOCAL_MODEL_NUM_CTX: env.LOCAL_MODEL_NUM_CTX || 16384 };
  const rates = new Map(); let inFlight = null;
  function rate(ip) {
    const current = now(); let value = rates.get(ip);
    if (!value && rates.size >= 10_000) {
      for (const [key, entry] of rates) if (current - entry.start >= windowMs) rates.delete(key);
      if (rates.size >= 10_000) return Math.ceil(windowMs / 1000);
    }
    if (!value || current < value.start || current - value.start >= windowMs) { value = { start: current, count: 0 }; rates.set(ip, value); }
    value.count += 1;
    return value.count > maxRequestsPerWindow ? Math.max(1, Math.ceil((value.start + windowMs - current) / 1000)) : 0;
  }
  const server = http.createServer(async (req, res) => {
    // A client may disappear after its model stream has already finished.
    res.on('error', () => {});
    let release = null;
    try {
      const authority = req.headers.host;
      if (typeof authority !== 'string' || !/^[a-zA-Z0-9.\-:[\]]+$/.test(authority)) throw new HttpError(403, '请求主机不受支持。');
      const port = server.address()?.port;
      const localHosts = [`127.0.0.1:${port}`, `localhost:${port}`, `[::1]:${port}`];
      const normalizedHost = new URL(`http://${authority}`).host.toLowerCase();
      const publicHost = publicBase ? new URL(publicBase).host.toLowerCase() : null;
      const isPublicHost = publicHost && (authority.toLowerCase() === publicHost || new URL(`${new URL(publicBase).protocol}//${authority}`).host.toLowerCase() === publicHost);
      if (!isPublicHost && !localHosts.includes(normalizedHost)) throw new HttpError(403, '请求主机不受支持。');
      // Quick Tunnel may use a fixed loopback Host while retaining the
      // browser's public HTTPS Origin. Only the exact configured public
      // origin may select that canonical origin through an allowed alias.
      const publicThroughLoopback = publicBase && localHosts.includes(normalizedHost) && req.headers.origin === publicBase;
      const origin = isPublicHost || publicThroughLoopback ? publicBase : `http://${normalizedHost}`;
      const url = new URL(req.url, origin);
      if (url.origin !== origin) throw new HttpError(403, '请求地址不受支持。');
      const sdk = url.pathname === '/v1/diagrams';
      if (sdk && req.method !== 'POST') { json(res, 405, { status: 'failed', message: '此接口仅接受 POST。' }, { Allow: 'POST' }); req.resume(); return; }
      const generation = req.method === 'POST' && (sdk || url.pathname === '/api/generate');
      if (sdk && apiToken && !tokenMatches(req.headers['x-mathsketch-key'], apiToken)) {
        json(res, 401, { status: 'unauthorized', message: '调用凭据无效。' }); req.resume(); return;
      }
      if ((sdk || publicBase) && req.headers.origin && req.headers.origin !== origin) throw new HttpError(403, '请求来源不匹配。');
      if (generation) {
        // Only trust forwarded IPs when an operator explicitly places this
        // listener behind a trusted proxy and keeps it unreachable directly.
        const forwarded = trustProxy && typeof req.headers['x-forwarded-for'] === 'string' ? req.headers['x-forwarded-for'].split(',')[0].trim() : '';
        const ip = forwarded && isIP(forwarded) ? forwarded : req.socket.remoteAddress || 'unknown';
        const retry = rate(ip);
        if (retry) { json(res, 429, { status: 'rate_limited', message: '请求过于频繁，请稍后重试。' }, { 'Retry-After': String(retry) }); req.resume(); return; }
        if (inFlight) { json(res, 429, { status: 'busy', message: '已有任务正在生成，请稍后重试。' }, { 'Retry-After': '3' }); req.resume(); return; }
        const input = await readInput(req, maxBodyBytes);
        if (inFlight) { json(res, 429, { status: 'busy', message: '已有任务正在生成，请稍后重试。' }, { 'Retry-After': '3' }); return; }
        inFlight = new Promise(resolve => { release = resolve; });
        const headers = new Headers({ 'Content-Type': 'application/json', Accept: 'application/x-ndjson' });
        if (req.headers.origin) headers.set('Origin', req.headers.origin);
        const response = await worker.fetch(new Request(`${origin}/api/generate`, { method: 'POST', headers, body: JSON.stringify(input) }), localEnv);
        if (sdk) {
          const result = await diagramResult(response);
          if (result.status === 200 && wantsSvg(req.headers.accept)) {
            if (!res.destroyed && !res.writableEnded) {
              res.writeHead(200, { 'Content-Type': 'image/svg+xml;charset=utf-8', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' }); res.end(result.body.svg);
            }
          } else json(res, result.status, result.body);
        } else await forwardResponse(response, res);
      } else {
        const headers = new Headers();
        for (const name of ['content-type', 'accept', 'origin', 'access-control-request-method', 'access-control-request-headers', 'access-control-request-private-network']) {
          if (typeof req.headers[name] === 'string') headers.set(name, req.headers[name]);
        }
        const init = { method: req.method, headers };
        if (!['GET', 'HEAD'].includes(req.method)) {
          let size = 0; const chunks = [];
          for await (const chunk of req.iterator({ destroyOnReturn: false })) { size += chunk.length; if (size > maxBodyBytes) throw new HttpError(413, '请求内容过大。'); chunks.push(chunk); }
          init.body = Buffer.concat(chunks);
        }
        await forwardResponse(await worker.fetch(new Request(url, init), localEnv), res);
      }
    } catch (error) {
      if (!res.headersSent) json(res, error instanceof HttpError ? error.status : 503,
        { status: 'failed', message: error instanceof HttpError ? error.message : '生成服务暂时不可用，请稍后重试。' });
      else if (!res.destroyed && !res.writableEnded) res.end();
      req.resume();
    } finally { if (release) { const finish = release; inFlight = null; finish(); } }
  });
  server.waitForIdle = () => inFlight || Promise.resolve();
  server.requestTimeout = 60_000; server.headersTimeout = 15_000; server.keepAliveTimeout = 5_000;
  server.maxConnections = 64;
  return server;
}

export async function startFromEnvironment(values = process.env) {
  const settings = settingsFromEnvironment(values);
  const directory = path.dirname(fileURLToPath(import.meta.url));
  const root = path.basename(directory) === 'scripts' ? path.dirname(directory) : directory;
  const { default: worker } = await import(pathToFileURL(path.join(root, 'dist/server/index.js')).href);
  const server = createMathSketchServer({ ...settings, worker, dataDir: path.resolve(root, settings.dataDir) });
  await new Promise((resolve, reject) => { server.once('error', reject); server.listen(settings.port, settings.host, resolve); });
  console.log(`MathSketch: ${settings.publicBaseUrl || `http://127.0.0.1:${settings.port}`}`);
  const shutdown = () => { server.close(); };
  process.once('SIGINT', shutdown); process.once('SIGTERM', shutdown);
  return server;
}

if (process.argv[1] && pathToFileURL(path.resolve(process.argv[1])).href === import.meta.url) {
  startFromEnvironment().catch(() => { console.error('MathSketch 服务启动失败，请检查构建文件、端口和部署配置。'); process.exitCode = 1; });
}
