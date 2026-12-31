import {copyFile,mkdir,rm,stat,readFile,writeFile} from 'node:fs/promises';
import {join} from 'node:path';
import {publicAssets} from './cloudflare-public-assets.mjs';

const output='dist';
const deploy=process.env.SHIFT_BUILD_MODE||'fixture';
if(!['fixture','production'].includes(deploy))throw Error('Invalid build mode');
let origin,key;
if(deploy==='production'){
 origin=process.env.SHIFT_SUPABASE_URL;key=process.env.SHIFT_SUPABASE_PUBLISHABLE_KEY;
 if(!/^https:\/\/[a-z0-9]+\.supabase\.co$/.test(origin||'')||!/^sb_publishable_[A-Za-z0-9_-]{20,100}$/.test(key||''))throw Error('Production needs a validated public origin and publishable key');
}

// Build only the explicit reviewed allowlist.


await rm(output,{recursive:true,force:true});
await mkdir(output,{recursive:true});

for(const name of publicAssets){
 const info=await stat(name).catch(()=>null);
 if(!info?.isFile())throw Error(`Public build is missing required reviewed asset: ${name}`);
 await copyFile(name,join(output,name));
}
if(deploy==='production'){
 await writeFile(join(output,'supabase-config.js'),`export const APP_MODE='production';\nexport const SUPABASE_URL=${JSON.stringify(origin)};\nexport const SUPABASE_PUBLISHABLE_KEY=${JSON.stringify(key)};\n`);
 for(const name of ['index.html','_headers']){const path=join(output,name);const source=await readFile(path,'utf8');if(!source.includes("connect-src 'self' blob:;"))throw Error('Missing CSP template');const changed=source.replace("connect-src 'self' blob:;","connect-src 'self' blob: "+origin+";").replace('シフト作成（暗号化検証専用）','シフト作成');await writeFile(path,changed);}
 const sw=join(output,'sw.js');await writeFile(sw,(await readFile(sw,'utf8')).replace('encrypted-sync-auth-candidate-v11','secure-manager-v202'));
}
console.log(`Public build ready: ${output} (${publicAssets.length} reviewed assets)`);
