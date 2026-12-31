import test from 'node:test';import assert from 'node:assert/strict';
import {createProductionEmployeeView} from '../employee-view-production.js';
import {openPilotPublisherSession} from '../employee-view-connection.js';
import {createGridPublisher} from '../employee-view-sender.js';
import {employeeViewConfig} from '../employee-view-config.js';
import {projectScheduleRoot} from '../schedule-sync.js';
import {fixture,week} from './employee-view-fixture.mjs';
const project='shift-viewer-jp-8ee046',root='projects/'+project+'/databases/(default)/documents';
const owner='test-owner-only',sourceStore='src-a',viewerStore='pilot-01';
const config={enabled:true,mode:'production',mappings:[{owner,sourceStore,viewerStore}]};
const fixed=new Date('2026-12-28T00:00:00Z'),response=(status,data={})=>({ok:status>=200&&status<300,status,json:async()=>structuredClone(data)});
const member={name:root+'/stores/pilot-01/members/test-uid',fields:{active:{booleanValue:true},role:{stringValue:'publisher'},validAfter:{integerValue:'0'}}};
const fixtureAuth={idToken:'fictional-session-value',localId:'test-uid',expiresIn:'3600',refreshToken:'never-store-fixture'};
function transport({auth=fixtureAuth,memberData=member}={}){
 const calls=[],db=new Map();let failAt=0,deny=false;
 const fetchImpl=async(url,options)=>{
  const u=new URL(url);calls.push({url,method:options.method,body:options.body?JSON.parse(options.body):null,options});
  if(u.hostname==='shift-viewer-jp-8ee046.web.app')return response(200,{projectId:project,apiKey:'FictionalWebConfigKey123456789'});
  if(u.hostname==='identitytoolkit.googleapis.com')return response(200,auth);
  assert.equal(u.hostname,'firestore.googleapis.com');
  assert.equal(options.headers.Authorization,'Bearer fictional-session-value');
  if(deny)return response(403);
  if(u.pathname.endsWith('/members/test-uid'))return response(200,memberData);
  assert.ok(u.pathname.includes('/stores/pilot-01/')||u.pathname.endsWith('/documents:commit')||u.pathname.endsWith('/stores/pilot-01:runQuery'));
  const path=u.pathname.slice('/v1/'.length);
  if(options.method==='GET'){const d=db.get(path);return d?response(200,d):response(404);}
  const body=JSON.parse(options.body);
  if(path.endsWith(':runQuery')){
   const cursor=body.structuredQuery.startAt?.values[0]?.referenceValue;
   const rows=[...db.values()].filter(d=>d.name.includes('/publicationIndex/')&&d.fields.cleaned?.booleanValue===false&&(!cursor||d.name>cursor)).sort((a,b)=>a.name.localeCompare(b.name)).slice(0,100);
   return response(200,rows.map(document=>({document})));
  }
  const w=body.writes[0],n=w.update?.name??w.delete;
  if(w.delete){db.delete(n);return response(200,{});}
  if(failAt&&--failAt===0)throw Error('fixture network interruption');
  const exists=db.has(n);if(exists!==w.currentDocument.exists)return response(409);
  const f=w.updateMask?{...db.get(n).fields,...w.update.fields}:structuredClone(w.update.fields);
  if(w.updateTransforms)f.updatedAt={timestampValue:fixed.toISOString()};
  db.set(n,{name:n,fields:f});return response(200,{writeResults:[{updateTime:fixed.toISOString()}]});
 };
 return {calls,db,fetchImpl,setFail:n=>failAt=n,setDeny:v=>deny=v};
}
function harness({c=config,network=transport()}={}){
 const mem=new Map(),queue=[],reports=[];let selected=sourceStore,user=owner,r=1,ready=true,ended=false;
 const state=()=>({signedIn:!ended,enabled:true,reauthRequired:false,unsynced:!ready,conflicted:false,pendingSaves:0});
 const cloud={getPublicationOwner:()=>user,getStatus:state,getAcceptedScheduleForPublication:async()=>({owner:user,revision:r,payload:projectScheduleRoot(fixture())})};
 const controller=createProductionEmployeeView({config:c,cloud,getSelectedStore:()=>selected,storage:{getItem:k=>mem.get(k)??null,setItem:(k,v)=>mem.set(k,v)},fetchImpl:network.fetchImpl,now:()=>fixed,schedule:f=>queue.push(f),report:(...x)=>reports.push(x)});
 const flush=async()=>{for(let i=0;i<20&&queue.length;i++)await queue.shift()();};
 return {controller,...network,mem,queue,reports,flush,ready:v=>ready=v,revision:v=>r=v,selected:v=>selected=v,user:v=>user=v,end:()=>ended=true,cloud};
}
test('実公開用の設定は初期OFFで接続・保存・起動時に通信しない',async()=>{
 const h=harness({c:employeeViewConfig});assert.equal(h.controller.enabled,false);assert.equal(await h.controller.retry(),'disabled');
 assert.equal(h.controller.onAcceptedSchedule,null);h.controller.onStatus();await assert.rejects(h.controller.connect({password:'fictional-password'}));assert.equal(h.calls.length,0);
});
test('公開対象の正当な単一店舗対応がない限り生成しない',()=>{
 for(const c of [{enabled:true},{...config,mappings:[]},{...config,mappings:[...config.mappings,...config.mappings]},{...config,mappings:[{...config.mappings[0],viewerStore:'other'}]}])assert.throws(()=>harness({c}));
});
test('公開担当ログイン前に選択店舗・管理者・同期状態を確認',async()=>{
 for(const f of [h=>h.selected('other'),h=>h.user('other'),h=>h.ready(false),h=>h.end()]){
  const h=harness();f(h);await assert.rejects(h.controller.connect({password:'fictional-password'}));assert.equal(h.calls.length,0);
 }
});
test('承認済み条件を模擬した接続から実送信プロトコルを通し、必要項目だけを保存',async()=>{
 const h=harness();await h.controller.connect({password:'fictional-password'});await h.flush();
 assert.equal(h.controller.connected(),true);assert.equal(h.db.get(root+'/stores/pilot-01/weeksV3/'+week).fields.revision.integerValue,'1');
 const part=h.db.get(root+'/stores/pilot-01/weeksV3/'+week+'/versions/1/parts/0-0');assert.ok(part);
 assert.doesNotMatch(JSON.stringify([...h.db.values()]),/employeeId|private-id|非公開業務メモ|非公開金額|2000-01-01|架空 姓名/);
 assert.ok([...h.mem.values()].every(v=>!v.includes('fictional-session-value')&&!v.includes('never-store-fixture')&&!v.includes('サンプルA')));
 assert.ok(h.calls.every(c=>c.options.cache==='no-store'&&c.options.credentials==='omit'&&c.options.redirect==='error'));
});
test('途中の失敗では旧版維持、再試行成功で新しい版・旧版のみ整理',async()=>{
 const h=harness();await h.controller.connect({password:'fictional-password'});await h.flush();
 h.revision(2);h.setFail(7);h.controller.onAcceptedSchedule(await h.cloud.getAcceptedScheduleForPublication());await h.flush();
 const m=root+'/stores/pilot-01/weeksV3/'+week;
 assert.equal(h.db.get(m).fields.revision.integerValue,'1');assert.equal(await h.controller.retry(),'published');
 assert.equal(h.db.get(m).fields.revision.integerValue,'2');assert.equal(h.db.has(m+'/versions/1/parts/0-0'),false);assert.equal(h.db.has(m+'/versions/2/parts/0-0'),true);
});
test('保存中は停止し同期後に再開、別店舗・別所有者・ログアウトでは切断',async()=>{
 const h=harness();await h.controller.connect({password:'fictional-password'});await h.flush();h.ready(false);h.controller.onStatus();const before=h.calls.length;
 h.revision(2);h.controller.onAcceptedSchedule(await h.cloud.getAcceptedScheduleForPublication());await h.flush();assert.equal(h.calls.length,before);
 h.ready(true);h.controller.onStatus();await h.flush();assert.ok(h.calls.length>before);h.selected('other');h.controller.onStatus();assert.equal(h.controller.connected(),false);
 const n=h.calls.length;await h.controller.retry();assert.equal(h.calls.length,n);
});
test('閲覧者・無効会員・期限不足を拒否、権限追加も通信も発生しない',async()=>{
 for(const f of [transport({memberData:{...member,fields:{...member.fields,role:{stringValue:'employee'}}}}),transport({memberData:{...member,fields:{...member.fields,active:{booleanValue:false}}}}),transport({auth:{...fixtureAuth,expiresIn:'10'}})]){
  const h=harness({network:f});await assert.rejects(h.controller.connect({password:'fictional-password'}));assert.equal(h.controller.connected(),false);assert.equal(h.calls.length,3);assert.ok(h.calls.every(x=>!x.url.endsWith(':commit')));
 }
});
test('権限剥奪応答でセッションを閉じて生の応答を出さない',async()=>{
 const h=harness();await h.controller.connect({password:'fictional-password'});await h.flush();h.setDeny(true);h.revision(2);h.controller.onAcceptedSchedule(await h.cloud.getAcceptedScheduleForPublication());await h.flush();assert.equal(h.controller.connected(),false);
});
test('セッションの通信先・書込対象を固定し、会員情報や任意文書の書込を拒否',async()=>{
 const f=transport(),s=await openPilotPublisherSession({password:'fictional-password',fetchImpl:f.fetchImpl,ready:()=>true,now:()=>fixed.getTime()});
 const before=f.calls.length;for(const args of [['GET','/stores/other/weeksV3/'+week],['GET','/stores/pilot-01/members/test-uid'],['POST',':commit',{writes:[{update:{name:root+'/stores/pilot-01/members/test-uid'}}]}],['POST','/stores/other:runQuery',{structuredQuery:{from:[{collectionId:'publicationIndex'}],limit:100}}]])await assert.rejects(s.request(...args));
 assert.equal(f.calls.length,before);s.close();await assert.rejects(s.request('GET','/stores/pilot-01/weeksV3/'+week));assert.equal(f.calls.length,before);
});
test('期限またはOFFの後は認証済でも通信しない',async()=>{
 const f=transport();let t=fixed.getTime(),ready=true;const s=await openPilotPublisherSession({password:'fictional-password',fetchImpl:f.fetchImpl,ready:()=>ready,now:()=>t});
 const n=f.calls.length;ready=false;await assert.rejects(s.request('GET','/stores/pilot-01/weeksV3/'+week));ready=true;t+=3_550_000;await assert.rejects(s.request('GET','/stores/pilot-01/weeksV3/'+week));assert.equal(f.calls.length,n);
});
test('不正な書式・店舗・期間は送信前に拒否',async()=>{
 let n=0;const a=createGridPublisher({store:'pilot-01',rootName:root,request:async()=>{n++;throw Error('unexpected')},now:()=>fixed});
 for(const j of [{},{week,revision:1,schema:'row-grid-v1',visible:false,days:[],viewerStore:'other',visibleUntil:new Date('2027-01-03T15:00:00Z')},{week,revision:1,schema:'row-grid-v1',visible:false,days:[],viewerStore:'pilot-01',visibleUntil:new Date('2027-01-03T15:00:00Z'),notes:'非公開'}])await assert.rejects(a.publish(j));
 assert.equal(n,0);
});

test('接続確認の途中で停止されたらパスワード送信や追加要求を行わない',async()=>{
 let ready=true,n=0;await assert.rejects(openPilotPublisherSession({password:'fictional-password',ready:()=>ready,fetchImpl:async()=>{n++;ready=false;return response(200,{projectId:project,apiKey:'FictionalWebConfigKey123456789'})}}));assert.equal(n,1);
});
test('転送中の通信中断後に古い要求の成功を返さない',async()=>{
 const f=transport();let resolve;const session=await openPilotPublisherSession({password:'fictional-password',ready:()=>true,now:()=>fixed.getTime(),fetchImpl:async(u,o)=>{if(u.endsWith('/weeksV3/'+week))return await new Promise(r=>resolve=r);return f.fetchImpl(u,o)}});
 const pending=session.request('GET','/stores/pilot-01/weeksV3/'+week);session.pause();resolve(response(200,{}));await assert.rejects(pending);session.close();
});
