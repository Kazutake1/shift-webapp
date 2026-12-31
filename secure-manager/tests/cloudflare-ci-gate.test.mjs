import test from 'node:test';
import assert from 'node:assert/strict';
import {assessRuns,assertBuildContext,assertGithubBuildContext,waitForFormalCI} from '../scripts/cloudflare-ci-gate.mjs';
const sha='a'.repeat(40),other='b'.repeat(40);
const paths=['.github/workflows/regression-tests.yml','.github/workflows/secure-manager.yml'];
const run=(i,more={})=>({id:i+1,path:paths[i],head_sha:sha,head_branch:'main',event:'push',status:'completed',conclusion:'success',...more});
const good={workflow_runs:[run(0),run(1)]};
test('only both exact main push workflows can pass',()=>{assert.equal(assessRuns(good,sha),'passed');for(const props of [{head_sha:other},{head_branch:'feature'},{event:'pull_request'},{path:'other.yml'}])assert.equal(assessRuns({workflow_runs:[run(0),run(1,props)]},sha),'waiting');});
test('pending, missing, failure, and cancellation are never successes',()=>{assert.equal(assessRuns({workflow_runs:[run(0)]},sha),'waiting');assert.equal(assessRuns({workflow_runs:[run(0),run(1,{status:'queued',conclusion:null})]},sha),'waiting');for(const conclusion of ['failure','cancelled','skipped','neutral','timed_out'])assert.equal(assessRuns({workflow_runs:[run(0),run(1,{conclusion})]},sha),'failed');});
test('newer CI rerun overrides older success',()=>{assert.equal(assessRuns({workflow_runs:[...good.workflow_runs,run(1,{id:99,status:'in_progress',conclusion:null})]},sha),'waiting');});
test('actual checkout and Cloudflare main context must match',()=>{const env={WORKERS_CI:'1',WORKERS_CI_BRANCH:'main',WORKERS_CI_COMMIT_SHA:sha};assert.equal(assertBuildContext(env,sha),sha);for(const changed of [{WORKERS_CI:'0'},{WORKERS_CI_BRANCH:'feature'},{WORKERS_CI_COMMIT_SHA:other}])assert.throws(()=>assertBuildContext({...env,...changed},sha));assert.throws(()=>assertBuildContext(env,other));});
function fake(responses,refs=[sha,sha]){
 let n=0,ref=0;return async url=>({ok:true,json:async()=>url.includes('/git/ref/')?{object:{sha:refs[ref++]}}:responses[n++]});
}
test('waits for both results and rechecks main before release',async()=>{let sleeps=0;const f=fake([{workflow_runs:[run(0)]},good]);assert.equal(await waitForFormalCI({sha,fetchImpl:f,sleep:async()=>{sleeps++;},attempts:2}),true);assert.equal(sleeps,1);});
test('stale commit before or after CI cannot deploy',async()=>{await assert.rejects(waitForFormalCI({sha,fetchImpl:fake([good],[other]),attempts:1}),/stale/);await assert.rejects(waitForFormalCI({sha,fetchImpl:fake([good],[sha,other]),attempts:1}),/stale/);});
test('failed or unavailable API and timeout cannot deploy',async()=>{await assert.rejects(waitForFormalCI({sha,fetchImpl:fake([{workflow_runs:[run(0),run(1,{conclusion:'failure'})]}]),attempts:1}),/did not pass/);await assert.rejects(waitForFormalCI({sha,fetchImpl:async()=>({ok:false,status:429}),attempts:1}),/unavailable/);await assert.rejects(waitForFormalCI({sha,fetchImpl:fake([{workflow_runs:[]}]),attempts:1}),/deadline/);});

import {parseBrowserConfig} from '../scripts/cloudflare-browser-config.mjs';
test('publishable browser identifiers only, reject secret or invalid destinations',()=>{const valid=`export const SUPABASE_URL='https://shiftfictional.supabase.co';export const SUPABASE_PUBLISHABLE_KEY='sb_publishable_FICTIONAL_ONLY_TEST_123456';`;assert.equal(parseBrowserConfig(valid).origin,'https://shiftfictional.supabase.co');for(const v of [valid.replace('sb_publishable_','sb_secret_'),valid.replace('supabase.co','example.invalid'),valid+valid,''])assert.throws(()=>parseBrowserConfig(v));});

test('GitHub deployment context rejects non-main, fork, PR event, and mismatched checkout',()=>{const env={GITHUB_ACTIONS:'true',GITHUB_REPOSITORY:'Kazutake1/shift-webapp',GITHUB_REF:'refs/heads/main',GITHUB_EVENT_NAME:'workflow_run',SHIFT_DEPLOY_SHA:sha};assert.equal(assertGithubBuildContext(env,sha),sha);for(const change of [{GITHUB_ACTIONS:'false'},{GITHUB_REPOSITORY:'other/repo'},{GITHUB_REF:'refs/heads/feature'},{GITHUB_EVENT_NAME:'pull_request'},{SHIFT_DEPLOY_SHA:other}])assert.throws(()=>assertGithubBuildContext({...env,...change},sha));assert.equal(assertGithubBuildContext({...env,GITHUB_EVENT_NAME:'workflow_dispatch'},sha),sha);});

import {publicAssets,assertReviewedAssets} from '../scripts/cloudflare-public-assets.mjs';
import {mkdtemp,copyFile,writeFile,readdir,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {execFileSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';

test('reviewed v202 asset set rejects missing, extra, duplicate and substituted entries',()=>{
 const names=[...publicAssets];
 assert.equal(names.length,42);
 assert.equal(assertReviewedAssets(names),41);
 assert.ok(names.includes('shift-aggregation.js')&&names.includes('sync-differences.js')&&names.includes('_headers'));
 for(const other of [names.slice(1),[...names,'unreviewed.js'],[...names.slice(1),'unreviewed.js'],[...names.slice(1),names[1]]]){
  assert.throws(()=>assertReviewedAssets(other),/Unreviewed asset set/);
 }
});

test('real fixture and production builds match the reviewed gate before deploy',async()=>{
 const source=fileURLToPath(new URL('../',import.meta.url));
 const script=fileURLToPath(new URL('../scripts/build-cloudflare.mjs',import.meta.url));
 const dir=await mkdtemp(join(tmpdir(),'shift-reviewed-assets-'));
 try{
  for(const name of publicAssets)await copyFile(join(source,name),join(dir,name));
  await writeFile(join(dir,'unreviewed.js'),'// fictional excluded file');
  for(const mode of ['fixture','production']){
   const env={...process.env,SHIFT_BUILD_MODE:mode,SHIFT_SUPABASE_URL:'https://shiftfictional.supabase.co',SHIFT_SUPABASE_PUBLISHABLE_KEY:'sb_publishable_FICTIONAL_ONLY_TEST_123456'};
   execFileSync(process.execPath,[script],{cwd:dir,env});
   const names=await readdir(join(dir,'dist'));
   assert.equal(assertReviewedAssets(names),41);
   assert.equal(names.includes('unreviewed.js'),false);
  }
 }finally{await rm(dir,{recursive:true,force:true});}
});
