import {build} from 'esbuild';
import {readFile,mkdir,writeFile,copyFile} from 'node:fs/promises';
const assets={};
for(const name of ['index.html','app.css','app.js']) assets[name]=await readFile(`public/${name}`,'utf8');
await mkdir('src/generated',{recursive:true});
await writeFile('src/generated/assets.ts','export const assets = '+JSON.stringify(assets)+';\n');
await mkdir('dist/server',{recursive:true});
await build({entryPoints:['src/worker.ts'],outfile:'dist/server/index.js',bundle:true,format:'esm',platform:'browser',target:'es2022',minify:true});
console.log('Built Worker and embedded app assets.');
