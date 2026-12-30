import {execFileSync} from 'node:child_process';
import {readFile,mkdtemp,writeFile,rm,readdir} from 'node:fs/promises';
import {createHash} from 'node:crypto';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {assertDeploymentBuildContext,waitForFormalCI} from './cloudflare-ci-gate.mjs';
import {parseBrowserConfig} from './cloudflare-browser-config.mjs';
import {assertReviewedAssets} from './cloudflare-public-assets.mjs';
const cwd=fileURLToPath(new URL('../',import.meta.url));
const root=fileURLToPath(new URL('../../',import.meta.url));
const head=execFileSync('git',['rev-parse','HEAD'],{cwd,encoding:'utf8'}).trim();
const sha=assertDeploymentBuildContext(process.env,head);
await waitForFormalCI({sha});
const scannerUrl='https://raw.githubusercontent.com/Kazutake1/app-development-rules/dc48de461cecbf317e030ffe9827295532c2ee5e/tools/check_secrets.py';
const scannerDigest='da13d436a04deacab1188787587936e33332cd9d39c5591197815a923a67f877';
const dir=await mkdtemp(join(tmpdir(),'shift-publish-gate-'));
try{
 const response=await fetch(scannerUrl,{redirect:'error',signal:AbortSignal.timeout(30000)});
 if(!response.ok)throw Error('Shared security scanner unavailable');
 const scanner=Buffer.from(await response.arrayBuffer());
 if(createHash('sha256').update(scanner).digest('hex')!==scannerDigest)throw Error('Shared scanner integrity mismatch');
 const file=join(dir,'check_secrets.py');await writeFile(file,scanner,{mode:0o600});
 execFileSync('python3',[file,'--tree','HEAD'],{cwd:root,stdio:'inherit'});
 // Reuse the already-public browser identifiers from the previous app; no new credentials in GitHub or build logs.
 const config=await readFile(join(root,'supabase-config.js'),'utf8');
 const {origin,key}=parseBrowserConfig(config);
 execFileSync(process.execPath,['scripts/build-cloudflare.mjs'],{cwd,env:{...process.env,SHIFT_BUILD_MODE:'production',SHIFT_SUPABASE_URL:origin,SHIFT_SUPABASE_PUBLISHABLE_KEY:key},stdio:'inherit'});
 const assets=await readdir(join(cwd,'dist'));
 assertReviewedAssets(assets);
 const viewer=await readFile(join(cwd,'dist','employee-view-config.js'),'utf8');
 if(!/^export const employeeViewConfig=Object\.freeze\(\{enabled:false\}\);\s*$/.test(viewer))throw Error('Employee-view activation requires a separately reviewed release');
 execFileSync('python3',[file,'--artifact',join(cwd,'dist')],{cwd,stdio:'inherit'});
 console.log('Production assets and shared security gate passed; no credentials printed.');
}finally{await rm(dir,{recursive:true,force:true});}
