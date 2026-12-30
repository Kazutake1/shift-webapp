import {readFile,readdir} from 'node:fs/promises';
import {assertReviewedAssets} from './cloudflare-public-assets.mjs';
const origin='https://shift-manager-jp.i8ayxda1tonezzo.workers.dev/';
const names=await readdir('dist');
const publicCount=assertReviewedAssets(names);
const headers=(await readFile('dist/_headers','utf8')).split('\n').map(s=>s.trim()).filter(s=>s.includes(':')).map(s=>{const i=s.indexOf(':');return [s.slice(0,i).toLowerCase(),s.slice(i+1).trim()];});
if(headers.length!==6)throw Error('Unexpected security header configuration');
const get=url=>fetch(url,{headers:{'Cache-Control':'no-cache'},redirect:'error',signal:AbortSignal.timeout(20000)});
async function verify(){
 const matches=await Promise.all(names.filter(n=>n!=='_headers').map(async n=>{
  const r=await get(origin+(n==='index.html'?'':n));
  if(!r.ok)return false;
  const bytes=Buffer.from(await r.arrayBuffer());
  if(!bytes.equals(await readFile('dist/'+n)))return false;
  return n!=='index.html'||headers.every(([key,value])=>r.headers.get(key)===value);
 }));
 const hidden=await get(origin+'_headers');
 return matches.every(Boolean)&&hidden.status===404;
}
for(let i=0;i<5;i++){
 if(await verify().catch(()=>false)){console.log(`Public production assets matched: ${publicCount}/${publicCount}; security headers: 6/6.`);process.exit(0);}
 if(i<4)await new Promise(r=>setTimeout(r,10000));
}
throw Error('Public assets or security headers did not match the approved release');
