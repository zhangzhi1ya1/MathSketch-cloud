import {assets} from './generated/assets.ts';
import {EngineError,PARSE_SCHEMA,getParserDiagnostics,getConditionSummary,isExampleFastPath,parseWithModel,solve} from './engine.ts';
import {REQUIREMENT_CATALOG,BRANCHES} from './conditions.ts';
import {renderSvg} from './render.ts';
import {chooseTechnique} from './techniques.ts';
import {createModelRecipient,resolveModelKey} from './model-secret.ts';
import {SITE_ORIGIN,bridgeTarget,bridgeRoute,bridgeHeaders} from './local-bridge.ts';
import {parseDrawingFacts,renderDrawingFacts,isAdvancedDrawingText,recognizeImage,type DrawingTrace} from './drawing-facts.ts';
import {findVerifiedExample} from './examples.ts';

type ObjectStore={put(key:string,value:string,options?:unknown):Promise<unknown>;get(key:string):Promise<{text():Promise<string>}|null>};
type Env={BUCKET?:ObjectStore;LOCAL_MODEL?:boolean|string;LOCAL_MODEL_NAME?:string;LOCAL_MODEL_BASE_URL?:string;LOCAL_MODEL_NUM_CTX?:number;EXAMPLE_FAST_PATH?:string;OPENAI_API_KEY?:string;MODEL_API_KEY?:string;MODEL_API_KEY_ENCRYPTED?:string;MODEL_RSA_KEY_ID?:string;MODEL_BOOTSTRAP_ENABLED?:string;MODEL_BASE_URL?:string;MODEL_NAME?:string};
const encoder=new TextEncoder();
/** Verified examples resolve in milliseconds. Their real milestones are spread
 * over ~1s so the progress bar stays
 * visible. The numbers still mean "that stage finished": no timer-inflated or
 * estimated percentage, and normal model inference is never delayed. */
const EXAMPLE_PACE_TOTAL_MS=1000;
const EXAMPLE_PACE_AT_MS=[215,435,700,1000]; // 条件已确认 / 关系已校验 / 图示已生成 / 准备图片

/** Which program stage produced a failure, for dev records only. The last
 * started stage is the fallback: if solve() throws a plain Error, the failure
 * came from the solver; if renderSvg() does, it came from the renderer. This
 * value never reaches the browser event or the SVG. */

const json=(value:unknown,status=200)=>new Response(JSON.stringify(value),{status,headers:{'Content-Type':'application/json;charset=utf-8','Cache-Control':'no-store','X-Content-Type-Options':'nosniff'}});

async function limitedJson(request:Request){
  if(Number(request.headers.get('content-length')||0)>7_100_000)throw Error('题目图片过大，请压缩后重试。');
  const reader=request.body?.getReader(); let total=0;let source='';const decoder=new TextDecoder();
  if(!reader)throw Error('请求为空。');
  while(true){const {done,value}=await reader.read();if(done)break;total+=value.byteLength;if(total>7_100_000){await reader.cancel();throw Error('题目图片过大，请压缩后重试。');}source+=decoder.decode(value,{stream:true});}
  source+=decoder.decode();return JSON.parse(source);
}

async function handleRequest(request:Request,env:Env){
  const url=new URL(request.url);const owner=request.headers.get('oai-authenticated-user-id')||'owner-private';
  const local=env.LOCAL_MODEL===true||env.LOCAL_MODEL==='true';
  const keyConfigured=local||Boolean(env.MODEL_API_KEY||env.OPENAI_API_KEY||(env.MODEL_API_KEY_ENCRYPTED&&env.MODEL_RSA_KEY_ID));
  try{
    if(request.method==='GET'&&url.pathname==='/api/health')return json({app:'mathsketch-lite',mode:local?'local':'remote',model:local?env.LOCAL_MODEL_NAME:env.MODEL_NAME});
    if(request.method==='GET'&&url.pathname==='/api/config')return json({image_supported:Boolean(keyConfigured&&(local?env.LOCAL_MODEL_NAME:env.MODEL_NAME)),local_model:local});
    if(request.method==='GET'&&url.pathname==='/api/schema')return json({kind:'journey'});
    // Public, read-only statement of what each diagram actually needs.
    if(request.method==='GET'&&url.pathname==='/api/requirements')return json({branches:BRANCHES.filter(b=>b.id!=='path'),requirements:{journey:REQUIREMENT_CATALOG.journey}});
    // Maintenance only: Sites' confirmed owner-private entry protects this route.
    // The native environment switch is disabled immediately after enrollment.
    // No private JWK or API key is ever returned to the caller/browser.
    if(request.method==='POST'&&url.pathname==='/api/setup/model-recipient'){
      if(!env.BUCKET||env.MODEL_BOOTSTRAP_ENABLED!=='true')return json({detail:'页面不存在。'},404);
      if(keyConfigured||env.MODEL_RSA_KEY_ID||env.MODEL_API_KEY_ENCRYPTED)return json({detail:'模型安全配置已完成。'},409);
      return json(await createModelRecipient(env),201);
    }
    if(request.method==='POST'&&url.pathname==='/api/generate'){
      const input=await limitedJson(request);
      if(input.kind!=='journey'||typeof input.text!=='string'||input.text.length>6000||(!input.text.trim()&&!input.image))return json({detail:'请输入完整题目或上传图片。'},422);
      if(input.image!==null&&input.image!==undefined&&(!/^data:image\/(png|jpeg|webp);base64,[A-Za-z0-9+/=]+$/.test(input.image)||input.image.length>7_000_000))return json({detail:'请选择不超过5 MB的PNG、JPG或WebP图片。'},422);
      if(!keyConfigured||!(local?env.LOCAL_MODEL_NAME:env.MODEL_NAME))return json({detail:'模型服务尚未接通，暂时无法解析题目。'},503);
      let key:string|null;
      try{key=local?'local-no-api-key':await resolveModelKey(env);}catch{return json({detail:'模型安全配置暂时不可用。'},503);}
      if(!key)return json({detail:'模型服务尚未接通。'},503);
      const modelEnv={...env,MODEL_API_KEY:key};
      const id=crypto.randomUUID();
      let cancelled=false;
      const stream=new ReadableStream({async start(controller){
        let open=true;
        let progress=5;
        const emit=(data:any)=>{if(data.progress)progress=data.progress;if(open&&!cancelled)controller.enqueue(encoder.encode(JSON.stringify(data)+'\n'));};
        const record:any={id,owner,input,provider:local?'local':'remote',model:local?env.LOCAL_MODEL_NAME:env.MODEL_NAME,created_at:new Date().toISOString(),status:'running',progress,parsed:null,solution:null,validation_diagnostics:[],condition_ledger:null,example_fast_path:false,error_code:null,error_message:null,error_stage:null};
        const saveRecord=()=>{
          const attempts:DrawingTrace['attempts']=record.drawing_trace?.attempts??[];
          const known=attempts.filter(a=>a.usage);
          record.token_usage={calls:attempts.length,reported_calls:known.length,complete:attempts.length>0&&known.length===attempts.length,input:known.reduce((n,a)=>n+a.usage!.input,0),output:known.reduce((n,a)=>n+a.usage!.output,0),total:known.reduce((n,a)=>n+a.usage!.total,0)};
          return env.BUCKET?.put(`jobs/${id}.json`,JSON.stringify(record));
        };
        // Dev-record only: the stage that was executing when the failure happened.
        let lastStage='model';
        let paceStart=0,paceStep=0;
        const pace=async()=>{
          if(!paceStart)return;
          const at=EXAMPLE_PACE_AT_MS[Math.min(paceStep,EXAMPLE_PACE_AT_MS.length-1)];
          paceStep++;
          const wait=Math.min(paceStart+at-Date.now(),EXAMPLE_PACE_TOTAL_MS);
          if(wait>0&&open&&!cancelled)await new Promise(resolve=>setTimeout(resolve,wait));
        };
        try{
          emit({status:'running',progress:5,stage:'已接收'});
          await saveRecord();
          const recognizedAt=Date.now();
          emit({status:'running',progress:10,stage:'识别题目'});
          // The advanced text-only route draws known facts, not a solved answer.
          // Keep verified examples, images and ordinary questions on the old path.
          const advanced=input.kind==='journey';
          if(advanced){
            const trace:DrawingTrace={prompt_version:'drawing-v2-source-quotes',model:(local?env.LOCAL_MODEL_NAME:env.MODEL_NAME)||'',attempts:[]};
            record.drawing_trace=trace;
            const source=input.image?await recognizeImage(input.image,modelEnv,trace):input.text;
            record.recognized_text=source;
            if(input.image)emit({status:"running",progress:25,stage:"图片文字已识别",recognized_text:source});
            const facts=await parseDrawingFacts(source,modelEnv,trace);
            record.parsed={drawing_facts:facts};record.template={id:'journey-drawing-v1'};
            lastStage='validation';emit({status:'running',progress:45,stage:'画图条件已确认'});
            record.solution={status:'not_applicable',reason:'本题只画已知事实，未知位置不计算'};
            emit({status:'running',progress:65,stage:'已知与未知条件已标记'});
            lastStage='render';
            const svg=renderDrawingFacts(facts);
            emit({status:'running',progress:80,stage:'图示已生成'});
            await env.BUCKET?.put(`images/${id}.svg`,svg,{httpMetadata:{contentType:'image/svg+xml'}});
            record.status='rendered';record.progress=90;record.finished_at=new Date().toISOString();
            await saveRecord();emit({id,status:'rendered',progress:90,stage:'准备图片',svg,recognized_text:input.image?source:undefined,token_usage:record.token_usage});console.log('mathsketch usage',id,JSON.stringify(record.token_usage));return;
          }
          const envelope=await parseWithModel(input.kind,input.text,input.image||null,modelEnv);
          record.parsed=envelope;
          // Explicitly copy safe, program-generated diagnostics: WeakMap values
          // otherwise disappear when an envelope is saved as JSON. They belong
          // to development records only, never the browser event or SVG.
          record.validation_diagnostics=getParserDiagnostics(envelope);
          record.condition_ledger=getConditionSummary(envelope);
          // Development record only: marks that this job used hand-verified
          // example facts. It is never put into the NDJSON event or the SVG.
          record.example_fast_path=isExampleFastPath(envelope);
          // Only hand-verified examples get the paced sequence; it starts from
          // the moment the UI showed "识别题目" so the total stays ~2s.
          if(record.example_fast_path)paceStart=recognizedAt;
          if(envelope.status!=='ok'||!envelope.problem){
            record.status='needs_clarification';record.progress=progress;record.finished_at=new Date().toISOString();
            await saveRecord();
            emit({id,status:'needs_clarification',progress:10,stage:'需要补充',questions:envelope.questions});return;
          }
          await pace();emit({status:'running',progress:45,stage:'条件已确认'});
          lastStage='solver';
          const result=solve(envelope.problem);record.solution=result;
          record.template=chooseTechnique(envelope.problem,result,envelope);
          await pace();emit({status:'running',progress:65,stage:'关系已校验'});
          lastStage='render';
          const svg=renderSvg(envelope.problem,result,envelope);
          await pace();emit({status:'running',progress:80,stage:'图示已生成'});
          await env.BUCKET?.put(`images/${id}.svg`,svg,{httpMetadata:{contentType:'image/svg+xml'}});
          record.status='rendered';record.progress=90;record.finished_at=new Date().toISOString();
          await saveRecord();
          await pace();emit({id,status:'rendered',progress:90,stage:'准备图片',svg});
        }catch(error){
          const code=error instanceof EngineError&&/^[A-Z][A-Z0-9_]{0,79}$/.test(error.code)?error.code:'GENERATION_FAILED';
          const message=code==='LOCAL_MODEL_PARSE_FAILED'?'模型这次未能完成可靠解析，请重试。':error instanceof EngineError?error.message:'生成暂时失败，请稍后重试。';
          const clarification=code==='SHUTTLE_UNRESOLVED';
          const diagnostics=getParserDiagnostics(error as any);
          if(diagnostics.length)record.validation_diagnostics=diagnostics;
          record.condition_ledger=getConditionSummary(error);
          record.status=clarification?'needs_clarification':'failed';record.progress=progress;
          record.error_code=code;record.error_message=message.slice(0,300);record.finished_at=new Date().toISOString();
          // Dev-record only. EngineError carries its own stage; a plain Error
          // thrown by solve()/renderSvg() falls back to the stage that was
          // executing. Never emitted to the browser.
          record.error_stage=error instanceof EngineError?error.stage:lastStage;
          // A storage failure must not replace the original failure or leave the
          // stream hanging. No arbitrary exception, stack or provider body is
          // copied to storage or returned to the caller.
          try{await saveRecord();}catch{/* Preserve the original safe outcome. */}
          if(clarification){
            emit({id,status:'needs_clarification',progress,stage:'需要补充',questions:[message.slice(0,300)]});
          }else{
            emit({id,status:'failed',progress,stage:'未能生成',message:message.slice(0,300),token_usage:record.token_usage});
          }
        }finally{open=false;if(!cancelled)controller.close();}
      },cancel(){cancelled=true;}});
      return new Response(stream,{headers:{'Content-Type':'application/x-ndjson;charset=utf-8','Cache-Control':'no-store','X-Content-Type-Options':'nosniff'}});
    }
    const match=url.pathname.match(/^\/api\/jobs\/([a-f0-9-]{36})\/feedback$/);
    if(request.method==='POST'&&match){
      if(!env.BUCKET)return json({detail:'反馈存储未启用。'},404);
      const payload=await limitedJson(request);
      if(!['parsing','math','rendering','other'].includes(payload.error_type)||typeof payload.correction!=='string'||!payload.correction.trim()||payload.correction.length>3000||Object.keys(payload).some(k=>!['error_type','correction'].includes(k)))return json({detail:'请填写错误类型与修正。'},422);
      const object=await env.BUCKET.get(`jobs/${match[1]}.json`);if(!object)return json({detail:'任务不存在。'},404);
      const original=JSON.parse(await object.text());if(original.owner!==owner)return json({detail:'无权访问此任务。'},403);
      const id=crypto.randomUUID();await env.BUCKET?.put(`feedback/${id}.json`,JSON.stringify({...original,feedback_id:id,error_type:payload.error_type,correction:payload.correction.trim(),feedback_at:new Date().toISOString()}));return json({id},201);
    }
    if(request.method==='GET'){
      const file=url.pathname==='/'?'index.html':url.pathname.replace(/^\/(?:static\/)?/,'');
      if(Object.hasOwn(assets,file))return new Response(assets[file as keyof typeof assets],{headers:{'Content-Type':file.endsWith('.css')?'text/css;charset=utf-8':file.endsWith('.js')?'application/javascript;charset=utf-8':'text/html;charset=utf-8','Cache-Control':'no-cache','X-Content-Type-Options':'nosniff','Referrer-Policy':'same-origin',...(file==='index.html'?{'Content-Security-Policy':"connect-src 'self' http://127.0.0.1:8001;"}:{})}});
    }
    return json({detail:'页面不存在。'},404);
  }catch{return json({detail:'请求未完成，请检查输入。'},400);}
}

export default {async fetch(request:Request,env:Env){
  const url=new URL(request.url),origin=request.headers.get('origin');
  const crossOrigin=Boolean(origin&&origin!==url.origin);
  const local=env.LOCAL_MODEL===true||env.LOCAL_MODEL==='true';
  if(crossOrigin){
    const method=request.method==='OPTIONS'?request.headers.get('Access-Control-Request-Method')||'':request.method;
    if(!local||!bridgeTarget(url)||origin!==SITE_ORIGIN||!bridgeRoute(url.pathname,method))return json({detail:'请求来源不匹配。'},403);
    if(request.method==='OPTIONS'){
      const requested=(request.headers.get('Access-Control-Request-Headers')||'').split(',').map(s=>s.trim().toLowerCase()).filter(Boolean);
      if(requested.some(name=>!['content-type','accept'].includes(name)))return json({detail:'请求头不受支持。'},403);
      return new Response(null,{status:204,headers:bridgeHeaders(request)});
    }
  }
  const response=await handleRequest(request,env);
  if(!crossOrigin)return response;
  const headers=new Headers(response.headers);
  bridgeHeaders(request).forEach((value,key)=>headers.set(key,value));
  return new Response(response.body,{status:response.status,headers});
}};
