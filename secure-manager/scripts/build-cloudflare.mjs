import {copyFile,mkdir,rm,stat,readFile,writeFile} from 'node:fs/promises';
import {join} from 'node:path';

const output='dist';
const deploy=process.env.SHIFT_BUILD_MODE||'fixture';
if(!['fixture','production'].includes(deploy))throw Error('Invalid build mode');
let origin,key;
if(deploy==='production'){
 origin=process.env.SHIFT_SUPABASE_URL;key=process.env.SHIFT_SUPABASE_PUBLISHABLE_KEY;
 if(!/^https:\/\/[a-z0-9]+\.supabase\.co$/.test(origin||'')||!/^sb_publishable_[A-Za-z0-9_-]{20,100}$/.test(key||''))throw Error('Production needs a validated public origin and publishable key');
}

// GitHub Pages / Cloudflare Pages: publish only explicitly reviewed assets.
// New root-level .js, .html or credential files must never be copied automatically.
const publicAssets=[
  'index.html',
  'style.css',
  'app.js',
  'shift-aggregation.js',
  'encrypted-vault.js',
  'biometric-prf.js',
  'biometric-settings.js',
  'encrypted-auth.js',
  'secure-session.js',
  'secure-bootstrap.js',
  'sync-journal.js',
  'secure-sync-controller.js',
  'print-pdf.js',
  'backup-dialog.js',
  'employee-dialog.js',
  'employee-identity.js',
  'store-dialog.js',
  'state-manager.js',
  'week-finalization.js',
  'cloud-sync.js',
  'employee-view-config.js',
  'employee-view-bridge.js',
  'employee-view-coordinator.js',
  'employee-view-queue.js',
  'employee-view-projection.js',
  'employee-view-week.js',
  'schedule-sync.js',
  'supabase-config.js',
  'model.js',
  'stores.js',
  'crypto-backup.js',
  'birthdays.js',
  'birthday-ui.js',
  'holidays.js',
  'manifest.webmanifest',
  'icon.svg',
  'icon-180.png',
  'icon-192.png',
  'icon-512.png',
  'sw.js',
  '_headers',
];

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
 const sw=join(output,'sw.js');await writeFile(sw,(await readFile(sw,'utf8')).replace('encrypted-sync-auth-candidate-v6','secure-manager-v197'));
}
console.log(`Public build ready: ${output} (${publicAssets.length} reviewed assets)`);
