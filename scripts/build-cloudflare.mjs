import {copyFile,mkdir,readFile,rm,stat} from 'node:fs/promises';
import {join} from 'node:path';

const output='dist';

// GitHub Pages / Cloudflare Pages: publish only explicitly reviewed assets.
// New root-level .js, .html or credential files must never be copied automatically.
const publicAssets=[
  'index.html',
  'style.css',
  'app.js',
  'print-pdf.js',
  'backup-dialog.js',
  'employee-dialog.js',
  'employee-identity.js',
  'store-dialog.js',
  'state-manager.js',
  'week-finalization.js',
  'cloud-sync.js',
  'employee-view-config.js',
  'employee-view-connection.js',
  'employee-view-grid.js',
  'employee-view-sender.js',
  'employee-view-production.js',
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

// The held production candidate must publish no owner/store mapping or enabled switch.
const heldConfig='export const employeeViewConfig=Object.freeze({enabled:false});\n';
if(await readFile('employee-view-config.js','utf8')!==heldConfig){
 throw Error('Employee viewer release is held: public configuration must be exactly OFF.');
}

await rm(output,{recursive:true,force:true});
await mkdir(output,{recursive:true});

for(const name of publicAssets){
 const info=await stat(name).catch(()=>null);
 if(!info?.isFile())throw Error(`Public build is missing required reviewed asset: ${name}`);
 await copyFile(name,join(output,name));
}
console.log(`Public build ready: ${output} (${publicAssets.length} reviewed assets)`);
