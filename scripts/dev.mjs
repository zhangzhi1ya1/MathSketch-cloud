import http from 'node:http';
import {readFile,writeFile,mkdir} from 'node:fs/promises';
import path from 'node:path';
import {Readable} from 'node:stream';
import {spawnSync} from 'node:child_process';

const root=path.resolve(import.meta.dirname,'..');process.chdir(root);
// The local app deliberately never loads paid API credentials from env files.
let model=process.env.LOCAL_MODEL_NAME;
if(!model){try{model=(await readFile('.local-runtime/model-name.txt','utf8')).trim();}catch{model='qwen3.5:9b-q4_K_M';}}
let built=false;try{await readFile('dist/server/index.js');built=true;}catch{}
if(!built||process.env.MATHSKETCH_REBUILD==='1'){
  if(spawnSync(process.execPath,['scripts/build.mjs'],{stdio:'inherit'}).status!==0)process.exit(1);
}
const {default:worker}=await import('../dist/server/index.js');
const store=path.join(root,'.local-data');await mkdir(store,{recursive:true});
const bucket={
  async put(key,value){const dest=path.join(store,key);await mkdir(path.dirname(dest),{recursive:true});await writeFile(dest,value,'utf8');},
  async get(key){try{const content=await readFile(path.join(store,key),'utf8');return{text:async()=>content};}catch{return null;}}
};
const env={BUCKET:bucket,LOCAL_MODEL:true,LOCAL_MODEL_NAME:model,LOCAL_MODEL_BASE_URL:'http://127.0.0.1:11434',LOCAL_MODEL_NUM_CTX:16384};
const server=http.createServer(async(req,res)=>{
  try{
    // Prevent a public hostname resolving to loopback from becoming an
    // additional trusted origin. Browsers cannot forge their Host header.
    if(!['127.0.0.1:8001','localhost:8001'].includes(req.headers.host)){
      res.writeHead(403,{'Content-Type':'text/plain;charset=utf-8'});res.end('Unrecognized local host');return;
    }
    const init={method:req.method,headers:req.headers};
    if(!['GET','HEAD'].includes(req.method)){init.body=Readable.toWeb(req);init.duplex='half';}
    const response=await worker.fetch(new Request(`http://${req.headers.host}${req.url}`,init),env);
    res.writeHead(response.status,Object.fromEntries(response.headers));
    if(response.body){for await(const part of response.body)res.write(part);}res.end();
  }catch{res.writeHead(500);res.end('Service unavailable');}
});
server.listen(8001,'127.0.0.1',()=>console.log('MathSketch App: http://127.0.0.1:8001'));
