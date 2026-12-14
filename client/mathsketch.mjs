/** Dependency-free client for a deployed MathSketch service (Node.js or browser). */
export class MathSketchError extends Error {
  constructor(message, status, questions = []) {
    super(message); this.name = 'MathSketchError'; this.status = status; this.questions = questions;
  }
}

export class MathSketchClient {
  constructor({ baseUrl, apiKey = '', fetch: fetchImpl = globalThis.fetch }) {
    const url = new URL(baseUrl);
    if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password || url.search || url.hash) throw new TypeError('请提供不含凭据的HTTP(S)服务地址。');
    this.baseUrl = url.toString().replace(/\/$/, '');
    this.apiKey = apiKey;
    this.fetch = fetchImpl;
  }
  async generate({ kind, text = '', image = null }, { signal, svgOnly = false } = {}) {
    const headers = { 'Content-Type': 'application/json', Accept: svgOnly ? 'image/svg+xml' : 'application/json' };
    if (this.apiKey) headers['X-MathSketch-Key'] = this.apiKey;
    const response = await this.fetch(`${this.baseUrl}/v1/diagrams`, {
      method: 'POST', headers, body: JSON.stringify({ kind, text, image }), signal,
      credentials: 'omit', redirect: 'error',
    });
    if (!response.ok) {
      let detail; try { detail = await response.json(); } catch { detail = null; }
      throw new MathSketchError(detail?.message || detail?.detail || '生成未完成。', response.status, Array.isArray(detail?.questions) ? detail.questions : []);
    }
    return svgOnly ? response.text() : response.json();
  }
}
