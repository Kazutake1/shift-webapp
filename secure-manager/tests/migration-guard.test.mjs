import test from 'node:test';import assert from 'node:assert/strict';
import {createCloudSync} from '../cloud-sync.js';import {migrate} from '../stores.js';import {projectScheduleRoot} from '../schedule-sync.js';
const owner='fake-manager-fixture',nextOwner='fake-other-fixture';
const response=(value,status=200)=>new Response(JSON.stringify(value),{status});
function fixture({proof=true,rows,networkError=false,admin=true,mutation=false,stored=false}={}){
 const root=migrate();root.stores[0].store='架空移行店舗';root.stores[0].weeks[root.stores[0].current].days[0].notes='架空の備考';
 const remote=projectScheduleRoot(root);const before=JSON.stringify(root);let rootReads=0,replace=0,publish=0,verified=proof;const calls=[];
 const session={user:{id:owner,email:'fixture@example.invalid'},access_token:'FIXTURE_ACCESS_ONLY',refresh_token:'FIXTURE_REFRESH_ONLY',expires_at:Math.floor(Date.now()/1000)+300};
 const values=new Map(stored?[['shift-supabase-session-v1',JSON.stringify(session)],['shift-supabase-owner-v1',owner],['shift-supabase-sync-v1',JSON.stringify({userId:owner,revision:3,unsynced:true})]]:[]);
 const storage={getItem:key=>values.get(key)??null,setItem:(key,value)=>values.set(key,String(value)),removeItem:key=>values.delete(key)};
 const row={owner_id:owner,payload:remote,revision:3,updated_at:'2026-12-29T00:00:00Z'};
 const fetchImpl=async(url,options={})=>{const u=new URL(url);const method=options.method||'GET';calls.push([method,u.pathname]);
  if(u.pathname.includes('/auth/v1/token'))return response(session);
  if(u.pathname.includes('/auth/v1/logout'))return response({});
  if(u.pathname.includes('/rest/v1/shift_app_admins'))return response(admin?[{user_id:owner}]:[]);
  if(u.pathname.includes('/rest/v1/shift_app_state')){assert.equal(method,'GET');if(networkError)throw Error('fixture offline');if(mutation){root.stores[0].store='変更';verified=false;}return response(rows===undefined?[row]:typeof rows==='function'?rows(row):rows);}
  assert.fail('unexpected request: '+method+' '+u.pathname);
 };
 const cloud=createCloudSync({getRoot:()=>{rootReads++;return root;},replaceRoot:()=>{replace++;return true;},storage,fetchImpl,onAcceptedSchedule:()=>publish++,migrationReadOnly:true,isVerifiedMigrationBackup:()=>verified});
 return {cloud,root,before,calls,values,setProof:value=>verified=value,replace:()=>replace,publish:()=>publish,rootReads:()=>rootReads};
}
const signIn=f=>f.cloud.signIn('fixture@example.invalid','fake-password-only');
function assertNoWrite(f){assert.ok(!f.calls.some(([method,path])=>path.includes('/rest/v1/')&&method!=='GET'));assert.equal(f.replace(),0);assert.equal(f.publish(),0);assert.equal(f.cloud.getStatus().enabled,false);assert.equal(f.cloud.getStatus().revision,null);}
test('バックアップ復元前はクラウドシフトの読取りも書込みもしない',async()=>{const f=fixture({proof:false});await signIn(f);assert.equal(f.cloud.getStatus().migrationResult,'復元未確認');assert.ok(!f.calls.some(([,p])=>p.includes('shift_app_state')));assert.equal(f.rootReads(),0);assertNoWrite(f);});
test('完全一致しても端末上書きもクラウド書込みも公開も行わない',async()=>{const f=fixture();await signIn(f);assert.equal(f.cloud.getStatus().migrationResult,'一致');assert.equal(JSON.stringify(f.root),f.before);assertNoWrite(f);});
test('データ差異を件数一致だけで合格にしない',async()=>{const f=fixture({rows:r=>[{...r,payload:{...r.payload,stores:r.payload.stores.map(s=>({...s,store:'架空別店舗'}))}}]});await signIn(f);assert.equal(f.cloud.getStatus().migrationResult,'不一致');assert.equal(JSON.stringify(f.root),f.before);assertNoWrite(f);});
for(const [name,rows] of [['クラウド空',[]],['複数行',r=>[r,r]],['不正な応答',{}],['別管理者',r=>[{...r,owner_id:nextOwner}]],['不正な版',r=>[{...r,revision:0}]],['旧形式',r=>[{...r,payload:{...r.payload,syncFormat:'legacy'}}]],['余計な項目',r=>[{...r,payload:{...r.payload,unexpected:'fixture'}}]]])test(name+'では安全停止する',async()=>{const f=fixture({rows});await signIn(f);assert.equal(f.cloud.getStatus().migrationResult,'クラウド未確認');assert.equal(JSON.stringify(f.root),f.before);assertNoWrite(f);});
test('通信断でも空データを生成・保存しない',async()=>{const f=fixture({networkError:true});await signIn(f);assert.equal(f.cloud.getStatus().migrationResult,'照合失敗');assertNoWrite(f);});
test('比較中の端末変更を検出する',async()=>{const f=fixture({mutation:true});await signIn(f);assert.equal(f.cloud.getStatus().migrationResult,'復元未確認');assertNoWrite(f);});
test('保存済み未同期セッションでも自動書込み・上書きを行わない',async()=>{const f=fixture({stored:true});await f.cloud.initialize();assert.equal(f.cloud.getStatus().migrationResult,'一致');assertNoWrite(f);});
test('一致後も保存・再読込み・パスワード変更・公開を拒否',async()=>{const f=fixture();await signIn(f);const count=f.calls.length;f.cloud.queueSave(f.root);await f.cloud.checkForRemoteUpdate({force:true});await assert.rejects(f.cloud.reloadFromCloud());await assert.rejects(f.cloud.changePassword('fake-other-password'));assert.equal(await f.cloud.getAcceptedScheduleForPublication(),null);assert.equal(f.calls.length,count);assertNoWrite(f);});
test('復元証明失効で表示も未確認へ戻る',async()=>{const f=fixture();await signIn(f);f.setProof(false);assert.equal(f.cloud.getStatus().migrationResult,'復元未確認');assertNoWrite(f);});
test('管理者未登録はログインを拒否し照合も更新もしない',async()=>{const f=fixture({admin:false});await assert.rejects(signIn(f));assert.ok(!f.calls.some(([,p])=>p.includes('shift_app_state')));assertNoWrite(f);});
