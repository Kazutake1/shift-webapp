import {execFileSync} from 'node:child_process';
import {pathToFileURL} from 'node:url';
const api='https://api.github.com/repos/Kazutake1/shift-webapp';
const required=['.github/workflows/regression-tests.yml','.github/workflows/secure-manager.yml'];
const shaPattern=/^[0-9a-f]{40}$/;
export function assessRuns(data,sha){
 if(!shaPattern.test(sha)||!Array.isArray(data?.workflow_runs))throw Error('Invalid CI response');
 const states=required.map(path=>{
  const runs=data.workflow_runs.filter(r=>r.path===path&&r.head_sha===sha&&r.head_branch==='main'&&r.event==='push');
  if(!runs.length)return 'waiting';
  const newest=runs.reduce((a,b)=>Number(b.id)>Number(a.id)?b:a);
  if(!Number.isSafeInteger(newest.id))throw Error('Invalid CI run ID');
  if(newest.status!=='completed')return 'waiting';
  return newest.conclusion==='success'?'passed':'failed';
 });
 return states.includes('failed')?'failed':states.every(x=>x==='passed')?'passed':'waiting';
}
export function assertBuildContext(env=process.env,head){
 const sha=env.WORKERS_CI_COMMIT_SHA;
 if(env.WORKERS_CI!=='1'||env.WORKERS_CI_BRANCH!=='main'||!shaPattern.test(sha||'')||head!==sha)throw Error('Only the exact Cloudflare main checkout may deploy');
 return sha;
}
// External GitHub Actions is authorized only from verified default-branch CI.
export function assertGithubBuildContext(env=process.env,head){
 const sha=env.SHIFT_DEPLOY_SHA;
 if(env.GITHUB_ACTIONS!=='true'||env.GITHUB_REPOSITORY!=='Kazutake1/shift-webapp'||env.GITHUB_REF!=='refs/heads/main'||!['workflow_run','workflow_dispatch'].includes(env.GITHUB_EVENT_NAME)||!shaPattern.test(sha||'')||head!==sha)throw Error('Only the exact GitHub main checkout may deploy');
 return sha;
}
export function assertDeploymentBuildContext(env,head){
 return env.GITHUB_ACTIONS==='true'?assertGithubBuildContext(env,head):assertBuildContext(env,head);
}
async function json(fetchImpl,url){
 const response=await fetchImpl(url,{headers:{Accept:'application/vnd.github+json'},redirect:'error',signal:AbortSignal.timeout(15000)});
 if(!response.ok)throw Error('CI status API unavailable: '+response.status);
 return response.json();
}
export async function waitForFormalCI({sha,fetchImpl=globalThis.fetch,sleep=ms=>new Promise(r=>setTimeout(r,ms)),attempts=24}={}){
 if(!shaPattern.test(sha||'')||!Number.isInteger(attempts)||attempts<1||attempts>24)throw Error('Invalid gate request');
 async function ensureCurrent(){
  const ref=await json(fetchImpl,api+'/git/ref/heads/main');
  if(ref?.object?.sha!==sha)throw Error('Main has moved: refusing stale deployment');
 }
 await ensureCurrent();
 for(let i=0;i<attempts;i++){
  const data=await json(fetchImpl,api+'/actions/runs?head_sha='+sha+'&event=push&branch=main&per_page=30');
  const state=assessRuns(data,sha);
  if(state==='failed')throw Error('A required main workflow did not pass');
  if(state==='passed'){await ensureCurrent();return true;}
  if(i+1<attempts)await sleep(30000);
 }
 throw Error('Required main CI did not complete before deadline');
}
if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href){
 const head=execFileSync('git',['rev-parse','HEAD'],{encoding:'utf8'}).trim();
 const sha=assertDeploymentBuildContext(process.env,head);
 await waitForFormalCI({sha,attempts:process.argv.includes('--once')?1:24});
 console.log('Exact main SHA: both formal CI workflows passed.');
}
