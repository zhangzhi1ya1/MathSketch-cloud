/** Drawing-first journey parsing. No answer solving and no fixture lookup.
 * Unknowns remain null; a schematic coordinate is never a mathematical fact.
 */
import { EngineError } from './engine.ts';
import type { ModelEnv } from './engine.ts';

export type Direction = 'right' | 'left' | 'unknown';
export type EventKind = 'meeting' | 'overtake' | 'turn' | 'wait' | 'speed_change' | 'finish' | 'condition';
export type DrawingFacts = {
  endpoints: { left: string; right: string; distance: number | null; unit: 'km' | 'm' | null };
  travelers: { name: string; start: 'left' | 'right' | 'unknown'; direction: Direction;
    speed: number | null; speed_unit: 'km/h' | 'm/min' | 'm/s' | null }[];
  events: { type: EventKind; index: number | null; reference: string | null; distance: number | null;
    unit: 'km' | 'm' | null; directions: Direction[]; quote: string }[];
};
const object = (properties: Record<string, any>) => ({ type: 'object', additionalProperties: false, required: Object.keys(properties), properties });
const nullable = (schema: any) => ({ anyOf: [schema, { type: 'null' }] });
const enumeration = (...values: string[]) => ({ type: 'string', enum: values });
const number = { type: 'number', minimum: 0, maximum: 1e9 };
export const DRAWING_FACTS_SCHEMA = object({
  endpoints: object({ left: { type: 'string' }, right: { type: 'string' }, distance: nullable(number), unit: nullable(enumeration('km', 'm')) }),
  travelers: { type: 'array', minItems: 2, maxItems: 2, items: object({ name: { type: 'string' }, start: enumeration('left', 'right', 'unknown'),
    direction: enumeration('right', 'left', 'unknown'), speed: nullable(number), speed_unit: nullable(enumeration('km/h', 'm/min', 'm/s')) }) },
  events: { type: 'array', minItems: 0, maxItems: 24, items: object({ type: enumeration('meeting', 'overtake', 'turn', 'wait', 'speed_change', 'finish', 'condition'),
    index: nullable({ type: 'integer', minimum: 1, maximum: 100000 }), reference: nullable({ type: 'string' }), distance: nullable(number),
    unit: nullable(enumeration('km', 'm')), directions: { type: 'array', minItems: 2, maxItems: 2, items: enumeration('right', 'left', 'unknown') },
    quote: { type: 'string' } }) },
});
export const DRAWING_PROMPT = `你是直线路段教学图的事实抽取器，不解题，不求答案，不生成SVG，只输出JSON。
任务是读出两个运动者、路段、原文已知速度、相遇/追上位置及事件。距离和速度未知填null，不要求补充条件，不估算或套公式。
左端=题中A/甲地，右端=B/乙地；direction right代表左往右，left右往左；同起点向B都right。不要把甲地乙地误当人物名字。摩托车与货车是两个运动对象，球不是第三名运动者。
endpoints.distance只填原文明确的AB总距离；两次相遇点的距离差不是AB总距离。speed只填初始已知绝对速度；原文没有给绝对速度填null。
events逐条保留关键条件和问法：meeting相遇，overtake追上，turn折返/掉头，wait停留，speed_change变速，finish到达，condition时间/比例/位置差/重复计数等其他条件。一个引文包含多个动作时可分成多条。
index填明确第几次；首次=1，第二次=2，未明确填null；问第n次也建一条，未知位置null，若题目要求前n次，或明确要求画到第n次（n≤24），为每个所需次数建立事件，未知字段留空；若只问极高次数，只列明确要求的次数。
reference是距离测量的参照端点或C地点，distance只填该事件已给的相遇点距离。距B5千米要保留reference=B,distance=5，不能换成距A未知的数。两相遇点相距120必须用condition且distance=null。
directions是该事件当时两人的运动方向；只在原文/明确折返足以确定时填，无法确定填unknown。不要把相遇都当迎面；追上时同向，不确定左右仍unknown。
quote必须连续逐字摘自原文，保留数值、时间口径、停留、速度变化、分数以及请求的相遇次数。禁止编数字、复制答案、添加未给的恒速/不休息。最多24条。
独立示例：小青小蓝从X、Y同时相向出发，在距X9米处首次相遇，到对方端点后折返，求第三次相遇。总长和速度都null；初始方向right/left；事件首次meeting reference=X distance=9 index=1，再有turn，若要求前三次则第二次也建meeting，第三次meeting index=3 distance=null，方向不确定unknown。
本轮quote只能从提供的原文片段选取，不得改写。所问第2017次与第2018次等多个次数必须各列一条meeting，不能只列前两次。标志桶四等分、时间窗口、出发延迟都作为condition保留。未知speed必须speed_unit=null；未知AB距离必须unit=null。距离差、速度变化幅度、出发时距端点的距离用condition原文，不把它们冒充相遇点坐标。`;

/** Canonicalize optional fields; discard unsupported numeric claims. */
export function normalizeDrawingFacts(value: unknown, source: string): unknown {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return value;
  const root = value as any;
  const v = !root.travelers && Array.isArray(root.properties?.travelers) ? root.properties : root;
  const str = (x: any) => typeof x === 'string' ? x.trim().slice(0,6000) : '';
  const num = (x: any): number | null => {
    if (typeof x === 'string' && /^\d+(?:\.\d+)?$/.test(x.trim())) x = Number(x);
    return typeof x === 'number' && Number.isFinite(x) && x >= 0 && x <= 1e9 ? x : null;
  };
  const given = (n: number | null, evidence: string) => n !== null && (evidence.match(/\d+(?:\.\d+)?/g) || []).some(x => Number(x) === n);
  const dir = (x: any): Direction => ['right','向右','右','→'].includes(x) ? 'right' : ['left','向左','左','←'].includes(x) ? 'left' : 'unknown';
  const unit = (x: any): 'km'|'m'|null => ['km','千米','公里'].includes(x) ? 'km' : ['m','米'].includes(x) ? 'm' : null;
  const speedUnit = (x: any): 'km/h'|'m/min'|'m/s'|null => ['km/h','千米/小时','公里/小时','千米/时'].includes(x) ? 'km/h' : ['m/min','米/分钟','米/分'].includes(x) ? 'm/min' : ['m/s','米/秒'].includes(x) ? 'm/s' : null;
  const ep = v.endpoints?.properties || v.endpoints || {};
  const left = str(ep.left?.const ?? ep.left) || 'A', right = str(ep.right?.const ?? ep.right) || 'B';
  const d = num(ep.distance), u = unit(ep.unit);
  const endpoints = {left, right: right === left ? (left === 'B' ? 'A' : 'B') : right, distance: given(d,source)&&u ? d : null, unit: given(d,source)&&u ? u : null};
  const travelers = (Array.isArray(v.travelers) ? v.travelers : []).filter((t:any)=>t && typeof t==='object').map((t:any)=>{
    let name = str(t.name);
    if (/^[甲乙][车人]$/.test(name) && !source.includes(name) && source.includes(name[0])) name=name[0];
    const speed=num(t.speed), su=speedUnit(t.speed_unit), ok=given(speed,source)&&su;
    const start = ['left','左','左端',endpoints.left].includes(t.start) ? 'left' : ['right','右','右端',endpoints.right].includes(t.start) ? 'right' : 'unknown';
    return {name,start,direction:dir(t.direction),speed:ok?speed:null,speed_unit:ok?su:null};
  }).filter((t:any)=>t.name && source.includes(t.name));
  const unique = travelers.filter((t:any,i:number)=>travelers.findIndex((q:any)=>q.name===t.name)===i);
  const kinds: Record<string,EventKind> = {meeting:'meeting',overtake:'overtake',turn:'turn',wait:'wait',speed_change:'speed_change',finish:'finish',condition:'condition','相遇':'meeting','追及':'overtake','追上':'overtake','折返':'turn','掉头':'turn','停留':'wait','变速':'speed_change','到达':'finish'};
  const events = (Array.isArray(v.events)?v.events:[]).filter((e:any)=>e && typeof e==='object').slice(0,24).map((e:any)=>{
    const type = Object.hasOwn(kinds,str(e.type)) ? kinds[str(e.type)] : 'condition';
    const quote = str(e.quote), evidence = quote && source.includes(quote) ? quote : '';
    const distance=num(e.distance), eu=unit(e.unit), reference=str(e.reference);
    const ok=Boolean(evidence && given(distance,evidence) && eu && reference && source.includes(reference));
    const index=num(e.index);
    const dirs=Array.isArray(e.directions)?e.directions:[];
    return {type,index:index!==null&&Number.isInteger(index)&&index>=1&&index<=100000?index:null,reference:ok?reference:null,distance:ok?distance:null,unit:ok?eu:null,directions:[dir(dirs[0]),dir(dirs[1])],quote:evidence};
  });
  // Prefer explicit ordinal and endpoint evidence over a paraphrased model quote.
  for (const m of source.matchAll(/第([一二三四五六七八九]|\d+)次相遇时?距([A-Z甲乙])地?(\d+(?:\.\d+)?)(千米|公里|米)/g)) {
    const index=Number(m[1]) || '零一二三四五六七八九'.indexOf(m[1]);
    const event=events.find((e:any)=>e.type==='meeting' && e.index===index)
      ?? events.filter((e:any)=>e.type==='meeting')[index-1];
    if (event) Object.assign(event,{index,reference:m[2],distance:Number(m[3]),unit:unit(m[4]),quote:m[0]});
  }
  if (/求.{0,8}两地距离/.test(source) && !/相距\s*\d/.test(source)) {
    endpoints.distance=null;
    endpoints.unit=null;
  }
  return {endpoints,travelers:unique,events};
}
function schemaForSource(source: string): any {
  const schema = structuredClone(DRAWING_FACTS_SCHEMA);
  const clauses = source.split(/[，。；;！？!?]/u).map(s => s.trim()).filter(Boolean);
  schema.properties.events.items.properties.quote = { type: 'string', enum: [...new Set(clauses)] };
  return schema;
}

function matches(value: any, schema: any): boolean {
  if (schema.anyOf) return schema.anyOf.some((s: any) => matches(value, s));
  if (schema.type === 'null') return value === null;
  if (schema.enum && !schema.enum.includes(value)) return false;
  if (schema.type === 'string') return typeof value === 'string' && value.length <= 6000;
  if (schema.type === 'number' || schema.type === 'integer') return typeof value === 'number' && Number.isFinite(value) &&
    (schema.type !== 'integer' || Number.isInteger(value)) && value >= schema.minimum && value <= schema.maximum;
  if (schema.type === 'array') return Array.isArray(value) && value.length >= schema.minItems && value.length <= schema.maxItems && value.every(x => matches(x, schema.items));
  if (schema.type === 'object') return value && typeof value === 'object' && !Array.isArray(value) &&
    Object.keys(value).length === schema.required.length && schema.required.every((k: string) => Object.hasOwn(value, k) && matches(value[k], schema.properties[k]));
  return false;
}
function invalidFields(value:any, schema:any, path='$'):string[] {
  if (matches(value,schema)) return [];
  if (schema.type==='object' && value && typeof value==='object' && !Array.isArray(value)) {
    return [...schema.required.flatMap((key:string)=>invalidFields(value[key],schema.properties[key],path+'.'+key)),
      ...Object.keys(value).filter(k=>!Object.hasOwn(schema.properties,k)).map(k=>path+'.'+k)];
  }
  if (schema.type==='array' && Array.isArray(value)) {
    const fields=value.flatMap((item,i)=>invalidFields(item,schema.items,path+'['+i+']'));
    if(value.length<schema.minItems || value.length>schema.maxItems) fields.push(path+'.length');
    return fields;
  }
  return [path];
}
export function validateDrawingFacts(value: unknown, source: string): DrawingFacts {
  const fields=invalidFields(value,DRAWING_FACTS_SCHEMA);
  if (fields.length) throw new EngineError('DRAWING_SCHEMA_INVALID', '无效字段：'+fields.join('、'), 'model');
  const facts = value as DrawingFacts;
  const issues: string[] = [];
  if (source.includes('第一次相遇') && source.includes('第二次相遇')) {
    for (const index of [1,2]) {
      if (!facts.events.some(e=>e.type==='meeting' && e.index===index)) issues.push('events.meeting.index='+index);
    }
  }
  if (!facts.endpoints.left.trim() || !facts.endpoints.right.trim() || facts.endpoints.left === facts.endpoints.right) issues.push('endpoints');
  const names = new Set(facts.travelers.map(t => t.name));
  if (names.size !== 2 || facts.travelers.some(t => !t.name.trim() || !source.includes(t.name))) issues.push('travelers.name');
  const isGiven = (v: number | null, quote: string) => v === null || (quote.match(/\d+(?:\.\d+)?/g) || []).some(x => Number(x) === v);
  facts.events.forEach((e, i) => {
    if (e.quote && !source.includes(e.quote)) issues.push(`events[${i}].quote`);
    if (!isGiven(e.distance, e.quote)) issues.push(`events[${i}].distance`);
    if (e.distance !== null && (!e.unit || !e.reference || !source.includes(e.reference))) issues.push(`events[${i}].reference/unit`);
  });
  facts.travelers.forEach((t, i) => {
    if (!isGiven(t.speed, source) || t.speed !== null && !t.speed_unit) issues.push(`travelers[${i}].speed`);
  });
  if (!isGiven(facts.endpoints.distance, source) || facts.endpoints.distance !== null && !facts.endpoints.unit) issues.push('endpoints.distance');
  if (issues.length) throw new EngineError('DRAWING_EVIDENCE_INVALID', `画图事实不符合原文：${issues.join('、')}`, 'validation');
  return facts;
}
export function isAdvancedDrawingText(text: string): boolean {
  return /往返|折返|折回|返回|掉头|来回|第二次|第三次|第[0-9]+次/.test(text) && /相遇|追上|追及|追赶/.test(text);
}
export type TokenUsage = { input: number; output: number; total: number };
export function readUsage(body: any): TokenUsage | undefined {
  const u=body.usage; const input=u?.prompt_tokens ?? body.prompt_eval_count; const output=u?.completion_tokens ?? body.eval_count;
  if(!Number.isFinite(input)||!Number.isFinite(output))return undefined;
  return {input,output,total:u?.total_tokens ?? input+output};
}
export async function recognizeImage(image:string,env:ModelEnv,trace:DrawingTrace):Promise<string>{
  const local=env.LOCAL_MODEL===true||env.LOCAL_MODEL==='true';
  const base=new URL(local?(env.LOCAL_MODEL_BASE_URL||'http://127.0.0.1:11434'):(env.MODEL_BASE_URL||'https://api.openai.com/v1'));
  if(base.username||base.password||base.search||base.hash||!(base.protocol==='https:'||base.protocol==='http:'&&['localhost','127.0.0.1','[::1]'].includes(base.hostname))||local&&!['localhost','127.0.0.1'].includes(base.hostname))throw new EngineError('MODEL_CONFIG_INVALID','模型地址无效。');
  const prompt='逐字转录图片中的数学题目，保留数字、单位和条件，不解题，不补充缺失信息，只输出题目文字。';
  const payload=local?{model:env.LOCAL_MODEL_NAME,stream:false,think:false,messages:[{role:'user',content:prompt,images:[image.split(',')[1]]}]}:{model:env.MODEL_NAME,messages:[{role:'user',content:[{type:'text',text:prompt},{type:'image_url',image_url:{url:image}}]}]};
  const attempt:DrawingTrace['attempts'][number]={raw:'',error:null};trace.attempts.push(attempt);
  const response=await fetch(local?new URL('/api/chat',base.origin):base.toString().replace(/\/$/,'')+'/chat/completions',{method:'POST',redirect:'manual',signal:AbortSignal.timeout(60000),headers:{'Content-Type':'application/json',...(local?{}:{Authorization:`Bearer ${env.MODEL_API_KEY}`})},body:JSON.stringify(payload)});
  if(!response.ok){attempt.error='IMAGE_MODEL_ERROR';throw new EngineError('IMAGE_MODEL_ERROR','图片识别失败，请确认模型支持图片输入。');}
  const body:any=await response.json();attempt.usage=readUsage(body);
  const source=local?body.message?.content:body.choices?.[0]?.message?.content;
  if(typeof source!=='string'||!source.trim()||source.length>6000)throw new EngineError('IMAGE_TEXT_INVALID','未识别到有效题目文字。');
  attempt.raw=source;return source.trim();
}
export type DrawingTrace = { prompt_version: string; model: string; attempts: { raw: string; error: string | null; usage?: TokenUsage }[] };
export async function parseDrawingFacts(source: string, env: ModelEnv, trace?: DrawingTrace): Promise<DrawingFacts> {
  if (!(env.LOCAL_MODEL === true || env.LOCAL_MODEL === 'true')) {
    const base = new URL((env.MODEL_BASE_URL || 'https://api.openai.com/v1').replace(/\/$/, ''));
    if (base.username || base.password || base.search || base.hash || !(base.protocol === 'https:' || base.protocol === 'http:' && ['localhost','127.0.0.1','[::1]'].includes(base.hostname))) throw new EngineError('MODEL_CONFIG_INVALID','模型地址无效。');
    const template = {
      endpoints:{left:'X',right:'Y',distance:null,unit:null},
      travelers:[{name:'小青',start:'left',direction:'right',speed:null,speed_unit:null},
                 {name:'小蓝',start:'right',direction:'left',speed:null,speed_unit:null}],
      events:[{type:'meeting',index:1,reference:'X',distance:9,unit:'m',directions:['right','left'],quote:'在距X9米处首次相遇'}]
    };
    const messages = [{role:'system',content:DRAWING_PROMPT+"\n仅返回题目事实的 JSON 实例，顶层只有 endpoints、travelers、events。不要输出 Schema 或 properties。以下仅示范格式，按本题原文替换所有值，逐次列出全部事件："+JSON.stringify(template)},{role:'user',content:source}];
    for(let i=0;i<2;i++) {
      const response=await fetch(base.toString().replace(/\/$/,'')+'/chat/completions',{method:'POST',redirect:'manual',signal:AbortSignal.timeout(60000),headers:{'Content-Type':'application/json',Authorization:`Bearer ${env.MODEL_API_KEY}`},body:JSON.stringify({model:env.MODEL_NAME,messages,...(env.MODEL_NAME==='qwen-flash'?{enable_thinking:false}:{}),response_format:{type:'json_object'}})});
      if(!response.ok) throw new EngineError('MODEL_API_ERROR','模型请求失败，请检查额度及配置。');
      const body:any=await response.json(); const choice=body.choices?.[0]; const raw=choice?.message?.content || '';
      const attempt={raw,error:null as string|null,usage:readUsage(body)}; trace?.attempts.push(attempt);
      try { if(choice?.finish_reason!=='stop') throw Error('输出未完成'); return validateDrawingFacts(normalizeDrawingFacts(JSON.parse(raw.replace(/^\s*```(?:json)?\s*|\s*```\s*$/gi,'')),source),source); }
      catch(error:any){
        attempt.error=error instanceof EngineError ? error.message : 'choices[0].message.content: '+error.message;
        console.error('drawing validation',JSON.stringify({attempt:i+1,error:attempt.error,raw}));
        if(i===1)throw new EngineError('DRAWING_PARSE_FAILED','未能可靠识别题目条件，请检查题目后重试。');
        messages.push({role:'assistant',content:raw},{role:'user',content:'修正JSON格式与原文证据：'+attempt.error});
      }
    }
    throw new EngineError('DRAWING_PARSE_FAILED','未取得画图事实。');
  }
  const model = env.LOCAL_MODEL_NAME?.trim() || '';
  if (!model || /cloud|https?:|ollama\.com/i.test(model)) throw new EngineError('LOCAL_MODEL_CONFIG_INVALID', '画图事实解析需要已下载的本地模型。');
  const base = new URL(env.LOCAL_MODEL_BASE_URL || 'http://127.0.0.1:11434');
  if (!['localhost', '127.0.0.1'].includes(base.hostname) || !['http:', 'https:'].includes(base.protocol) || base.username || base.password || base.search || base.hash || !['', '/', '/api', '/v1'].includes(base.pathname)) throw new EngineError('LOCAL_MODEL_CONFIG_INVALID', '仅连接本机 Ollama。');
  if (!source.trim() || source.length > 6000) throw new EngineError('DRAWING_INPUT_INVALID', '请输入6000字以内的行程题。');
  const controller = new AbortController(), timer = setTimeout(() => controller.abort(), 180000);
  const request = async (route: string, init?: RequestInit) => {
    const response = await fetch(new URL(route, base.origin), { ...init, signal: controller.signal, redirect: 'manual' });
    if (!response.ok || response.status >= 300 && response.status < 400) throw new EngineError('LOCAL_MODEL_ERROR', '本地模型请求未成功。');
    return response.json() as Promise<any>;
  };
  try {
    const status = await request('/api/status');
    if (status?.cloud?.disabled !== true) throw new EngineError('LOCAL_MODEL_CLOUD_ENABLED', 'Ollama未禁用云功能，已停止。');
    const tags = await request('/api/tags');
    const tag = tags?.models?.find((t: any) => [model, `${model}:latest`].includes(t.name) || t.model === model);
    if (!tag || !(tag.size > 0) || !tag.digest || tag.remote_model || tag.remote_host) throw new EngineError('LOCAL_MODEL_NOT_DOWNLOADED', '未找到可信的本地模型权重。');
    const messages: { role: string; content: string }[] = [{ role: 'system', content: DRAWING_PROMPT }, { role: 'user', content: source }];
    for (let i = 0; i < 2; i++) {
      const body = await request('/api/chat', { method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ model, messages, format: schemaForSource(source), stream: false, think: false,
          options: { temperature: 0, num_ctx: Number(env.LOCAL_MODEL_NUM_CTX || 8192), num_predict: 6000, repeat_penalty: 1 } }) });
      const raw = typeof body.message?.content === 'string' ? body.message.content : '';
      const attempt = { raw, error: null as string | null, usage:readUsage(body) }; trace?.attempts.push(attempt);
      try {
        if (!body.done || body.done_reason && body.done_reason !== 'stop') throw new EngineError('DRAWING_INCOMPLETE', '模型输出未完成。', 'model');
        return validateDrawingFacts(normalizeDrawingFacts(JSON.parse(raw), source), source);
      } catch (error: any) {
        attempt.error = error.message;
        console.error('drawing validation',JSON.stringify({attempt:i+1,error:attempt.error,raw}));
        if (i === 1) throw new EngineError('DRAWING_PARSE_FAILED', '未能可靠识别题目条件，请检查题目后重试。', 'model');
        messages.push({ role: 'assistant', content: raw }, { role: 'user', content: `只纠正格式/引文问题并重新输出完整JSON：${error.message}。未知数填null，不计算答案。` });
      }
    }
    throw new EngineError('DRAWING_PARSE_FAILED', '未取得画图事实。', 'model');
  } catch (error: any) {
    if (error instanceof EngineError) throw error;
    throw new EngineError(controller.signal.aborted ? 'LOCAL_MODEL_TIMEOUT' : 'LOCAL_MODEL_OFFLINE', controller.signal.aborted ? '本地模型超时。' : '无法连接本地模型。', 'model');
  } finally { clearTimeout(timer); }
}
const escape = (value: unknown) => String(value).replace(/[&<>"']/g, s => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&apos;' }[s]!));
/** Schematic geometry is presentation only, never a solved distance. */
export function renderDrawingFacts(facts: DrawingFacts): string {
  const L=240, R=1000, W=1080, ink='#233e46', colors=['#4db6ac','#f8a5a5'];
  const events=facts.events.filter(e=>e.type==='meeting'||e.type==='overtake');
  const H=200+events.length*102;
  const text=(x:number,y:number,v:unknown,c=ink,a='start',size=18)=>`<text x="${x}" y="${y}" fill="${c}" text-anchor="${a}" font-size="${size}">${escape(v)}</text>`;
  const line=(a:number,b:number,y:number,c=ink,w=2.6,extra='')=>`<line x1="${a}" x2="${b}" y1="${y}" y2="${y}" stroke="${c}" stroke-width="${w}" stroke-linecap="round" ${extra}/>`;
  const dot=(x:number,y:number,r=4,c=ink)=>`<circle cx="${x}" cy="${y}" r="${r}" fill="${c}"/>`;
  const arrow=(a:number,b:number,y:number,j:number,w=3.8)=>line(a,b,y,colors[j],w,`marker-end="url(#facts-arrow-${j})"`);
  const out=[`<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}" role="img" data-template="journey-drawing-v2"><title>行程示意图</title><rect width="100%" height="100%" rx="20" fill="#fff"/><defs>`,...colors.map((c,j)=>`<marker id="facts-arrow-${j}" viewBox="0 0 12 12" refX="10" refY="6" markerWidth="7" markerHeight="7" orient="auto"><path d="M1 1 11 6 1 11Z" fill="${c}"/></marker>`),'</defs><g font-family="Microsoft YaHei,PingFang SC,Noto Sans SC,Arial,sans-serif">'];
  const ep=facts.endpoints;
  const unit=(u:string|null)=>u==='km'?'千米':u==='m'?'米':'';
  const km=(n:number,u:string|null)=>u==='m'?n/1000:n;
  const total=ep.distance===null?null:km(ep.distance,ep.unit);
  const side=(ref:string|null)=>ref===ep.left?'left':ref===ep.right?'right':null;
  const baseline=(y:number)=>line(L,R,y)+dot(L,y)+dot(R,y);
  if(ep.distance!==null)out.push(text((L+R)/2,32,`${ep.distance} ${unit(ep.unit)}`,ink,'middle'));
  out.push(baseline(100),text(L,83,ep.left),text(R,83,ep.right,ink,'end'),text(52,106,'出发状态'));
  facts.travelers.forEach((t,j)=>{if(t.start==='unknown')return;const x=t.start==='left'?L:R;const y=125+j*24;out.push(text(x,y-5,t.name,colors[j],t.start==='left'?'start':'end'));if(t.direction!=='unknown')out.push(arrow(x,x+(t.direction==='right'?65:-65),y,j));if(t.speed!==null)out.push(text(x,56,`${t.speed} ${t.speed_unit??''}`,colors[j],t.start==='left'?'start':'end'));});
  const known=new Map<string,number>();
  for(const e of events){if(e.distance===null||!side(e.reference))continue;const d=km(e.distance,e.unit);const k=side(e.reference)+':'+d; if(known.has(k))continue;let f=.5;if(total!==null&&total>0)f=side(e.reference)==='left'?d/total:1-d/total;else {const peers=events.filter(v=>v.distance!==null&&side(v.reference)===side(e.reference));const max=Math.max(d,...peers.map(v=>km(v.distance!,v.unit)),1);f=.18+.25*d/max;if(side(e.reference)==='right')f=1-f;}known.set(k,L+Math.max(0,Math.min(1,f))*(R-L));}
  events.forEach((e,i)=>{const y=205+i*102;const k=side(e.reference)+':'+(e.distance===null?'':km(e.distance,e.unit));const x=known.get(k)??(L+(R-L)*.5);const title=`第${e.index??i+1}次${e.type==='overtake'?'追及':'相遇'}`;
    out.push(`<g data-event="${e.type}" data-position-known="${e.distance!==null}">`,text(52,y+6,title),baseline(y));
    const same=e.directions[0]===e.directions[1]&&e.directions[0]!=='unknown';
    e.directions.forEach((d,j)=>{if(d==='unknown'){out.push(text(x+(j?18:-18),y+(j?30:-14),facts.travelers[j].name,colors[j],j?'start':'end'));return;}const a=d==='right'?L:R;const start=same&&j===1?a+(x-a)*.25:a;const yy=y;out.push(text(start,y+(same&&j===1?29:-14),facts.travelers[j].name,colors[j],d==='right'?'start':'end'),arrow(start,x,yy,j,same?(j===0?6:2.8):3.8));});
    out.push(dot(x,y,5,'#c8bfe7'),`<circle cx="${x}" cy="${y}" r="5" fill="none" stroke="${ink}" stroke-width="1.2"/>`);
    if(e.distance!==null){const a=side(e.reference)==='left'?L:side(e.reference)==='right'?R:null;out.push(text(a===null?x:(a+x)/2,y+32,`${a===null?'距'+(e.reference??''):''}${e.distance} ${unit(e.unit)}`,ink,'middle'));}out.push('</g>');});
  out.push('</g></svg>');return out.join('');
}
