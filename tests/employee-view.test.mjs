import test from 'node:test';import assert from 'node:assert/strict';
import {createCloudSync} from '../cloud-sync.js';
import {createStateManager} from '../state-manager.js';
import {projectScheduleRoot} from '../schedule-sync.js';
import {fixture,week} from './employee-view-fixture.mjs';
import {createEmployeeViewBridge} from '../employee-view-bridge.js';
import {makeParts,reconstructDays} from './employee-view-grid-schema.fixture.mjs';
const owner='test-owner-only',now=()=>new Date('2026-12-27T12:00:00Z'),mappings=[{owner,sourceStore:'src-a',viewerStore:'demo-a'}];
const sleep=()=>new Promise(r=>setTimeout(r,5));
function harness({mode='ok',enabled=true}={}){
 const root=fixture(),reports=[],jobs=[],clean=[],queue=[];
 const mem=new Map([['shift-supabase-session-v1',JSON.stringify({access_token:'fake',refresh_token:'fake',expires_at:4102444800,user:{id:owner}})],['shift-supabase-owner-v1',owner],['shift-supabase-sync-v1',JSON.stringify({userId:owner,revision:1,unsynced:false})],['shift-ipad-stores-v2',JSON.stringify(root)]]);
 const storage={getItem:k=>mem.get(k)??null,setItem:(k,v)=>mem.set(k,v),removeItem:k=>mem.delete(k)};
 let remote={owner_id:owner,revision:1,payload:projectScheduleRoot(root)},cloud,manager,bridge;
 const resp=(body,status=200)=>({ok:status<400,status,text:async()=>JSON.stringify(body)});
 const fetchImpl=async(url,opt={})=>{
  const u=new URL(url);assert.ok(u.pathname.startsWith('/rest/v1/'));
  if(u.pathname.endsWith('/shift_app_admins'))return resp([{user_id:owner}]);
  if((opt.method||'GET')==='PATCH'){
   if(mode==='conflict')return resp([]);
   if(mode==='network')throw Error('offline');
   const body=JSON.parse(opt.body);remote={...remote,...body};return resp(mode==='no-proof'?[{revision:remote.revision}]:[remote]);
  }
  if(u.searchParams.get('select')==='revision')return resp([{revision:remote.revision}]);
  return resp([remote]);
 };
 manager=createStateManager({storage,onSaved:(r,{sync})=>{if(sync)cloud.queueSave(r)}});
 cloud=createCloudSync({storage,fetchImpl,getRoot:()=>manager.getRoot(),replaceRoot:r=>manager.replaceRoot(r,{edit:false,notifySaved:false}),onAcceptedSchedule:e=>bridge.onAcceptedSchedule?.(e),onStatus:()=>bridge?.onStatus()});
 let fail=false,failCleanup=false;
 bridge=createEmployeeViewBridge({config:{enabled,mode:'fixture',owner,mappings},cloud,storage,now,schedule:fn=>queue.push(fn),adapter:{mode:'fixture',publish:async j=>{if(fail)throw Error('viewer offline');const parts=makeParts(j);if(j.visible)assert.deepEqual(reconstructDays(parts,j.revision),j.days);else assert.deepEqual(parts,[]);jobs.push(j)},cleanup:async store=>{clean.push(store);return {cleaned:failCleanup?0:1,pending:failCleanup?1:0}}},report:(...args)=>reports.push(args)});
 const drain=async()=>{for(let i=0;i<100;i++){await sleep();while(queue.length)await queue.shift()();if(!cloud.getStatus().pendingSaves&&!queue.length)return;}throw Error('stalled')};
 const edit=(end=510)=>manager.persistChange(()=>{manager.getState().weeks[week].days[0].shifts[0][0].end=end});
 return {cloud,manager,bridge,mem,jobs,clean,reports,drain,edit,setMode:m=>mode=m,setFail:f=>fail=f,setFailCleanup:f=>failCleanup=f};
}
test('既存アプリの確定済み保存→サーバー同期→閲覧用への反映',async()=>{
 const h=harness();assert.equal(await h.cloud.initialize(),true);await h.drain();assert.equal(h.jobs.length,2);h.jobs.length=0;
 assert.equal(h.edit(),true);await h.drain();assert.equal(h.jobs.length,2);
 const j=h.jobs.find(x=>x.week===week);assert.equal(j.revision,2);assert.equal(j.days[0].rows[0].end,510);
 const output=JSON.stringify(h.jobs);for(const bad of ['private-id','非公開業務メモ','非公開金額','2000-01-01','employeeId'])assert.ok(!output.includes(bad),bad);
 assert.ok(h.clean.length>=2);assert.equal(h.cloud.getStatus().unsynced,false);
});
test('既存アプリ側の競合、通信切断、同期証明不足では新しい公開処理を行わない',async()=>{
 for(const mode of ['conflict','network','no-proof']){
  const h=harness();await h.cloud.initialize();await h.drain();h.jobs.length=0;h.setMode(mode);h.edit();await h.drain();assert.equal(h.jobs.length,0,mode);
 }
});
test('Firebase相当の通信失敗は既存シフトの保存を失敗扱いにしない・再接続を確認',async()=>{
 const h=harness();await h.cloud.initialize();await h.drain();h.jobs.length=0;h.setFail(true);h.edit();await h.drain();assert.equal(h.cloud.getStatus().unsynced,false);assert.equal(h.bridge.status().pending,2);assert.equal(h.jobs.length,0);
 h.setFail(false);assert.equal(await h.bridge.retry(),'published');assert.equal(h.jobs.length,2);assert.equal(h.bridge.status().pending,0);
});
test('機能OFF・未承認所有者・店舗設定では発信しない',async()=>{
 const h=harness({enabled:false});await h.cloud.initialize();h.edit();await h.drain();assert.equal(h.jobs.length,0);assert.equal(await h.bridge.retry(),'disabled');
 assert.throws(()=>createEmployeeViewBridge({config:{enabled:true,mode:'fixture',owner:'real-owner',mappings},adapter:{mode:'fixture'},cloud:h.cloud,storage:{}}));
 assert.throws(()=>createEmployeeViewBridge({config:{enabled:true,mode:'fixture',owner,mappings:[{owner,sourceStore:'src-a',viewerStore:'real-store'}]},adapter:{mode:'fixture'},cloud:h.cloud,storage:{}}));
});
test('管理者側で連携を停止した後の保存は閲覧サイトへ送信しない',async()=>{
 const h=harness();await h.cloud.initialize();await h.drain();h.jobs.length=0;h.bridge.disconnect();h.edit();await h.drain();assert.equal(h.jobs.length,0);
});

test('旧版整理に失敗しても保存成功・公開状態を維持し、状態回復時に整理を再試行',async()=>{
 const h=harness();await h.cloud.initialize();await h.drain();h.setFailCleanup(true);h.edit();await h.drain();
 assert.equal(h.cloud.getStatus().unsynced,false);assert.equal(h.bridge.status().pending,0);
 assert.equal(h.bridge.status().maintenancePending,true);
 assert.ok(h.reports.some(([kind,data])=>kind==='cleanup-pending'&&data.pending===1));
 h.setFailCleanup(false);h.bridge.onStatus();await h.drain();assert.equal(h.bridge.status().maintenancePending,false);
 assert.ok(h.reports.some(([kind,data])=>kind==='cleanup-complete'&&data.cleaned===1));
});
