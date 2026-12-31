import test from 'node:test';import assert from 'node:assert/strict';import {migrate,storageKey} from '../stores.js';import {projectScheduleRoot} from '../schedule-sync.js';import {createDurableStorage} from '../encrypted-vault.js';import {createSecureSyncController} from '../secure-sync-controller.js';import {journalKey,parseJournal,sharedDigest} from '../sync-journal.js';
const owner='fictional-owner-A',other='fictional-owner-B',clone=structuredClone;
function fixture(){const root=migrate(),initial=projectScheduleRoot(root);let durable={[storageKey]:JSON.stringify(root)},remote={owner_id:owner,revision:2,payload:initial},localOwner=owner,proof=true,admin=true,fail=null,readFail=false,uncertain=null,hold=null,patchCalled=0,reads=0,autoApply=true;const writes=[];
 const vault={get values(){return clone(durable);},async save(v){if(hold){const wait=hold;hold=null;await wait;}if(fail&&fail(v))throw Error('FIXTURE_DISK');durable=clone(v);writes.push(clone(v));},close(){}};
 let storage=createDurableStorage(vault);const options=()=>({storage,getOwner:()=>localOwner,verifyAdmin:async id=>admin&&id===localOwner,isVerifiedBackup:()=>proof,canAutoApply:()=>autoApply,readRemote:async()=>{reads++;if(readFail)throw Error('FIXTURE_OFFLINE');return remote?[clone(remote)]:[];},patchExisting:async request=>{patchCalled++;const j=parseJournal(durable[journalKey]);assert.equal(j.phase,'inflight');assert.equal(j.targetRevision,request.newRevision);assert.equal(j.owner,request.owner);assert.equal(j.targetDigest,await sharedDigest(JSON.parse(durable[storageKey])));assert.equal(request.owner,owner);if(uncertain==='race'){remote={...remote,revision:remote.revision+1};return [];}if(!remote||remote.revision!==request.expectedRevision)return [];if(uncertain==='lost-before')throw Error('OFFLINE');remote={owner_id:owner,revision:request.newRevision,payload:clone(request.payload)};if(uncertain==='lost-after')throw Error('LOST_RESPONSE');if(uncertain==='bad-ack')return [{...remote,owner_id:other}];return [clone(remote)];}});
 let ctl=createSecureSyncController(options());const change=(fn)=>{const r=JSON.parse(storage.getItem(storageKey));fn(r);storage.setItem(storageKey,JSON.stringify(r));return r;};
 return {get ctl(){return ctl;},get storage(){return storage;},get durable(){return clone(durable);},get remote(){return clone(remote);},get writes(){return writes.length;},get patchCount(){return patchCalled;},get reads(){return reads;},setRemote:v=>remote=v,setOwner:v=>localOwner=v,setProof:v=>proof=v,setAutoApply:v=>autoApply=v,setAdmin:v=>admin=v,setFail:v=>fail=v,setReadFail:v=>readFail=v,setUncertain:v=>uncertain=v,setHold:v=>hold=v,change,reopen(){ctl.deactivate();storage=createDurableStorage(vault);ctl=createSecureSyncController(options());proof=false;},journal:()=>parseJournal(durable[journalKey])};}
const edit=f=>f.change(r=>r.stores[0].fixed[0]='架空同期変更');
const active=async f=>{const r=await f.ctl.activate();assert.equal(r.status,'同期準備完了');assert.equal(f.patchCount,0);};
test('復元前の初回接続は同期停止、クラウドデータ未取得',async()=>{const f=fixture();f.setProof(false);assert.equal((await f.ctl.activate()).status,'復元未確認');assert.equal(f.reads,0);assert.equal(f.patchCount,0);assert.equal(f.journal(),null);});
test('管理者未確認では接続しない',async()=>{const f=fixture();f.setAdmin(false);assert.equal((await f.ctl.activate()).status,'管理者未確認');assert.equal(f.patchCount,0);assert.equal(f.reads,0);});
test('クラウド0件でも新規行を作らない',async()=>{const f=fixture();f.setRemote(null);assert.equal((await f.ctl.activate()).status,'安全のため同期を停止');assert.equal(f.patchCount,0);});
test('初回不一致は上書きも同期開始もしない',async()=>{const f=fixture();edit(f);await f.storage.whenIdle();assert.equal((await f.ctl.activate()).status,'初回照合不一致');assert.equal(f.patchCount,0);});
test('完全一致後のみ暗号化の同期記録を作る、初回書込みなし',async()=>{const f=fixture();await active(f);assert.equal(f.journal().phase,'clean');assert.equal(f.journal().owner,owner);assert.equal(f.ctl.getStatus().active,true);});
test('備考・表示位置の変更は同期記録を汚さない',async()=>{const f=fixture();await active(f);f.change(r=>{r.stores[0].weeks[r.stores[0].current].days[0].notes='架空私的備考';});await f.storage.whenIdle();assert.equal(f.journal().phase,'clean');await f.ctl.flush();assert.equal(f.patchCount,0);});
test('共有変更と未同期記録を同じ暗号化保存に記録',async()=>{const f=fixture();await active(f);edit(f);await f.storage.whenIdle();assert.equal(f.journal().phase,'dirty');assert.equal(JSON.parse(f.durable[storageKey]).stores[0].fixed[0],'架空同期変更');});
test('確定した端末データと送信前記録の永続化完了後のみPATCH',async()=>{const f=fixture();await active(f);let release;f.setHold(new Promise(r=>release=r));edit(f);const task=f.ctl.flush();await new Promise(r=>setTimeout(r,20));assert.equal(f.patchCount,0);release();assert.equal((await task).status,'同期済み');assert.equal(f.patchCount,1);assert.equal(f.journal().phase,'clean');assert.equal(f.journal().revision,3);});
test('端末保存失敗では送信しない',async()=>{const f=fixture();await active(f);f.setFail(v=>JSON.parse(v[storageKey]).stores[0].fixed[0]==='架空同期変更');edit(f);await f.storage.whenIdle();await f.ctl.flush();assert.equal(f.patchCount,0);assert.equal(f.journal().phase,'clean');});
test('送信前記録の保存失敗でも送信しない',async()=>{const f=fixture();await active(f);edit(f);await f.storage.whenIdle();f.setFail(v=>parseJournal(v[journalKey])?.phase==='inflight');await f.ctl.flush();assert.equal(f.patchCount,0);assert.equal(f.journal().phase,'dirty');});
test('通信切断後も未同期データを保持、新規行なし',async()=>{const f=fixture();await active(f);edit(f);await f.storage.whenIdle();f.setReadFail(true);await f.ctl.flush();assert.equal(f.patchCount,0);assert.equal(f.journal().phase,'dirty');assert.equal(JSON.parse(f.durable[storageKey]).stores[0].fixed[0],'架空同期変更');});
test('別端末が先に更新した場合はPATCHせず停止',async()=>{const f=fixture();await active(f);edit(f);await f.storage.whenIdle();f.setRemote({...f.remote,revision:3});assert.equal((await f.ctl.flush()).status,'別端末更新・要確認');assert.equal(f.patchCount,0);assert.equal(f.journal().phase,'dirty');});
test('照合直後の競合もCAS拒否、再送禁止',async()=>{const f=fixture();await active(f);edit(f);await f.storage.whenIdle();f.setUncertain('race');await f.ctl.flush();assert.equal(f.patchCount,1);assert.equal(f.journal().phase,'inflight');await f.ctl.flush();assert.equal(f.patchCount,1);});
test('送信済みだが応答喪失なら次回照合で確定、再送なし',async()=>{const f=fixture();await active(f);edit(f);await f.storage.whenIdle();f.setUncertain('lost-after');await f.ctl.flush();assert.equal(f.journal().phase,'inflight');assert.equal(f.remote.revision,3);f.reopen();await activeAfterLost(f);assert.equal(f.journal().phase,'clean');assert.equal(f.journal().revision,3);assert.equal(f.patchCount,1);});
async function activeAfterLost(f){assert.equal((await f.ctl.activate()).status,'同期準備完了');}
test('未着信不確定なら次回も再送なし',async()=>{const f=fixture();await active(f);edit(f);await f.storage.whenIdle();f.setUncertain('lost-before');await f.ctl.flush();f.reopen();assert.equal((await f.ctl.activate()).status,'前回送信未確定・要確認');assert.equal(f.patchCount,1);});
test('不正な成功応答は確定せず、記録を残す',async()=>{const f=fixture();await active(f);edit(f);await f.storage.whenIdle();f.setUncertain('bad-ack');await f.ctl.flush();assert.equal(f.journal().phase,'inflight');assert.equal(f.ctl.getStatus().active,false);});
test('再起動後は同期停止、未同期は明示的な再照合後だけ送信',async()=>{const f=fixture();await active(f);edit(f);await f.storage.whenIdle();f.reopen();await f.ctl.flush();assert.equal(f.patchCount,0);await activeAfterLost(f);await f.ctl.flush();assert.equal(f.patchCount,1);});
test('別管理者で再開しても元の記録を変更しない',async()=>{const f=fixture();await active(f);f.reopen();f.setOwner(other);assert.equal((await f.ctl.activate()).status,'別の管理者を検出');assert.equal(f.journal().owner,owner);assert.equal(f.patchCount,0);});
test('バックアップ復元による変更は同期再開を停止しクラウドへ送信しない',async()=>{const f=fixture();await active(f);f.ctl.deactivate();assert.equal(f.storage.blockBeforeRestore(),true);edit(f);await f.storage.whenIdle();assert.equal(f.journal().phase,'blocked');assert.equal((await f.ctl.activate()).status,'復元後の再照合が必要');assert.equal(f.patchCount,0);});
test('送信結果が不明の状態ではバックアップで同期記録を消せない',async()=>{const f=fixture();await active(f);edit(f);await f.storage.whenIdle();f.setUncertain('lost-before');await f.ctl.flush();assert.equal(f.storage.blockBeforeRestore(),false);assert.equal(f.journal().phase,'inflight');});
test('端末の共有変更がないときだけ、別端末変更を原子的に受信する',async()=>{const f=fixture();await active(f);f.change(r=>{r.stores[0].weeks[r.stores[0].current].days[0].notes='架空端末だけの備考';});await f.storage.whenIdle();const remote=f.remote;remote.revision=3;remote.payload.stores[0].fixed[0]='架空他端末の変更';f.setRemote(remote);assert.equal((await f.ctl.pull()).status,'受信済み');assert.equal(f.patchCount,0);const updated=JSON.parse(f.durable[storageKey]);assert.equal(updated.stores[0].fixed[0],'架空他端末の変更');assert.equal(updated.stores[0].weeks[updated.stores[0].current].days[0].notes,'架空端末だけの備考');assert.deepEqual(updated.stores[0].employees,rootEmployeeFixture());assert.equal(f.journal().revision,3);assert.equal(f.journal().phase,'clean');});
function rootEmployeeFixture(){return migrate().stores[0].employees;}
test('未同期の端末変更があれば他端末からの受信も停止',async()=>{const f=fixture();await active(f);edit(f);await f.storage.whenIdle();const before=f.durable;f.setRemote({...f.remote,revision:3});assert.equal((await f.ctl.pull()).status,'未同期データあり・受信停止');assert.deepEqual(f.durable,before);});
test('別端末側で週が削除された場合は既存履歴を消さない',async()=>{const f=fixture();await active(f);const before=f.durable;const remote=f.remote;remote.revision=3;const source=remote.payload.stores[0];const week=source.weeks[source.current];delete source.weeks[source.current];const otherStart='2027-01-04';const days=week.days.map((d,i)=>({...d,date:'2027-01-'+String(4+i).padStart(2,'0')}));source.current=otherStart;source.weeks[otherStart]={start:otherStart,days};f.setRemote(remote);assert.equal((await f.ctl.pull()).status,'店舗・履歴・非公開情報の差異・受信停止');assert.deepEqual(f.durable,before);});
test('受信の暗号化保存が失敗すると元データと元の同期版を維持',async()=>{const f=fixture();await active(f);const before=f.durable;const remote=f.remote;remote.revision=3;remote.payload.stores[0].fixed[0]='架空他端末';f.setRemote(remote);f.setFail(v=>parseJournal(v[journalKey])?.revision===3);assert.equal((await f.ctl.pull()).status,'安全のため同期を停止');assert.deepEqual(f.durable,before);});

test('自動更新は初回照合後、同一の解除セッションだけで可能',async()=>{const f=fixture();await f.ctl.poll();assert.equal(f.reads,0);await active(f);const r=f.remote;r.revision=3;r.payload.stores[0].fixed[0]='架空自動受信';f.setRemote(r);assert.equal((await f.ctl.poll()).status,'受信済み');assert.equal(f.ctl.getStatus().active,true);assert.equal(f.journal().revision,3);assert.equal(f.patchCount,0);f.reopen();await f.ctl.poll();assert.equal(f.journal().revision,3);assert.equal(f.ctl.getStatus().active,false);});
test('編集中は自動受信しない、編集終了後に受信',async()=>{const f=fixture();await active(f);const r=f.remote;r.revision=3;r.payload.stores[0].fixed[0]='架空自動受信';f.setRemote(r);f.setAutoApply(false);const before=f.reads;await f.ctl.poll();assert.equal(f.reads,before);assert.equal(f.journal().revision,2);f.setAutoApply(true);assert.equal((await f.ctl.poll()).status,'受信済み');});
test('ネット切断で止まった未同期変更は同一セッションかつ元の版一致時だけ復旧',async()=>{const f=fixture();await active(f);edit(f);await f.storage.whenIdle();f.setReadFail(true);await f.ctl.flush();assert.equal(f.patchCount,0);f.setReadFail(false);assert.equal((await f.ctl.poll()).status,'同期済み');assert.equal(f.patchCount,1);assert.equal(f.journal().phase,'clean');});
test('応答喪失や別端末競合は自動再送しない',async()=>{const f=fixture();await active(f);edit(f);await f.storage.whenIdle();f.setUncertain('lost-after');await f.ctl.flush();await f.ctl.poll();assert.equal(f.patchCount,1);assert.equal(f.journal().phase,'inflight');const g=fixture();await active(g);edit(g);await g.storage.whenIdle();g.setRemote({...g.remote,revision:3});await g.ctl.flush();await g.ctl.poll();assert.equal(g.patchCount,0);assert.equal(g.journal().phase,'dirty');});
test('明示的な同期停止後は自動更新しない',async()=>{const f=fixture();await active(f);f.ctl.deactivate();const before=f.reads;await f.ctl.poll();assert.equal(f.reads,before);assert.equal(f.patchCount,0);});


test('差分確認は競合した端末とクラウドの読み取りのみ、同期記録も状態も不変',async()=>{
 const f=fixture();await active(f);edit(f);await f.storage.whenIdle();
 const remote=f.remote;remote.revision=3;remote.payload.stores[0].fixed[0]='架空クラウド変更';f.setRemote(remote);
 await f.ctl.flush();assert.equal(f.ctl.getStatus().active,false);
 const before=f.durable,st=f.ctl.getStatus(),writes=f.writes,reads=f.reads;
 const result=await f.ctl.inspectDifferences();
 assert.equal(result.ok,true);assert.equal(result.identical,false);assert.equal(result.phase,'dirty');
 assert.equal(result.localRevision,2);assert.equal(result.cloudRevision,3);assert.equal(result.localChanged,true);assert.equal(result.cloudChanged,true);
 assert.equal(result.rows.length,1);assert.equal(result.rows[0].local,'架空同期変更');assert.equal(result.rows[0].cloud,'架空クラウド変更');
 assert.equal(f.reads,reads+1);assert.equal(f.patchCount,0);assert.equal(f.writes,writes);assert.deepEqual(f.durable,before);assert.deepEqual(f.ctl.getStatus(),st);
});
test('差分確認は同じシフト内容で版だけ異なることも判定',async()=>{
 const f=fixture();await active(f);f.setRemote({...f.remote,revision:3});await f.ctl.deactivate();
 const before=f.durable,result=await f.ctl.inspectDifferences();
 assert.equal(result.ok,true);assert.equal(result.identical,true);assert.deepEqual(result.rows,[]);assert.equal(result.localChanged,false);assert.equal(result.cloudChanged,false);assert.equal(result.cloudRevision,3);
 assert.deepEqual(f.durable,before);assert.equal(f.ctl.getStatus().active,false);assert.equal(f.patchCount,0);
});
test('差分確認は別管理者・無権限・未登録では取得しない',async()=>{
 const f=fixture();assert.equal((await f.ctl.inspectDifferences()).ok,false);assert.equal(f.reads,0);await active(f);
 const before=f.durable,reads=f.reads;f.setAdmin(false);assert.equal((await f.ctl.inspectDifferences()).ok,false);
 f.setAdmin(true);f.setOwner(other);assert.equal((await f.ctl.inspectDifferences()).ok,false);
 assert.equal(f.reads,reads);assert.equal(f.patchCount,0);assert.deepEqual(f.durable,before);
});
test('差分確認の通信障害・不正な取得結果で一致や空データ扱いをしない',async()=>{
 const f=fixture();await active(f);const before=f.durable,st=f.ctl.getStatus();f.setReadFail(true);
 const result=await f.ctl.inspectDifferences();assert.equal(result.ok,false);assert.equal(result.rows,undefined);
 f.setReadFail(false);f.setRemote({...f.remote,owner_id:other});assert.equal((await f.ctl.inspectDifferences()).ok,false);
 f.setRemote(null);assert.equal((await f.ctl.inspectDifferences()).ok,false);
 assert.deepEqual(f.durable,before);assert.deepEqual(f.ctl.getStatus(),st);assert.equal(f.patchCount,0);
});
test('差分確認は送信未確定記録を消さず比較できる',async()=>{
 const f=fixture();await active(f);edit(f);await f.storage.whenIdle();f.setUncertain('lost-after');await f.ctl.flush();
 const before=f.durable,patch=f.patchCount,result=await f.ctl.inspectDifferences();
 assert.equal(result.ok,true);assert.equal(result.phase,'inflight');assert.equal(result.identical,true);assert.deepEqual(f.durable,before);assert.equal(f.patchCount,patch);assert.equal(f.ctl.getStatus().active,false);
});
test('差分確認は固定作業・日付ごとの勤務・研修・週確定日時・作成週を区別し私的項目と位置を除外',async()=>{
 const {compareSharedSchedules}=await import('../sync-differences.js');
 const {emptyWeek}=await import('../model.js');
 const local=migrate(),remote=projectScheduleRoot(local),s=local.stores[0],r=remote.stores[0],week=s.current,d=s.weeks[week].days[0],rd=r.weeks[week].days[0];
 d.notes='架空非公開備考';s.employees[0].birthDate='2000-01-01';
 assert.equal(compareSharedSchedules(local,remote).identical,true);
 d.shifts[0][0].end-=15;
 rd.extras[0]={type:'task',text:'架空臨時作業',start:360,end:540};
 r.fixed[0]='架空クラウド固定作業';
 s.weeks['2027-01-04']=emptyWeek('2027-01-04');
 s.weeks[week].confirmation={confirmedAt:'2026-12-31T01:00:00Z',snapshot:{days:s.weeks[week].days.map(x=>({shifts:clone(x.shifts),extras:clone(x.extras),notes:x.notes}))}};
 const before=clone(local),after=clone(remote),result=compareSharedSchedules(local,remote);
 assert.equal(result.identical,false);assert.ok(result.rows.some(x=>x.date===d.date&&x.field.startsWith('従業員①')));assert.ok(result.rows.some(x=>x.field.startsWith('臨時・研修')));
 assert.ok(result.rows.some(x=>x.field==='週の確定日時'));assert.ok(result.rows.some(x=>x.field==='週の作成状況'));assert.ok(result.rows.some(x=>x.field.startsWith('固定作業')));
 assert.ok(!JSON.stringify(result).includes('架空非公開備考'));assert.ok(!JSON.stringify(result).includes('2000-01-01'));assert.deepEqual(local,before);assert.deepEqual(remote,after);
});

test('共有名が匿名でもこの端末の名簿で従業員の違いを判別表示、非共有属性は出さない',async()=>{
 const {compareSharedSchedules}=await import('../sync-differences.js');
 const local=migrate(),store=local.stores[0],day=store.weeks[store.current].days[0],remote=projectScheduleRoot(local);
 store.employees[0].birthDate='2000-01-01';store.employees[1].employeeNumber='架空番号';
 const r=remote.stores[0].weeks[store.current].days[0].shifts[0][0];r.employeeId=store.employees[1].id;
 const result=compareSharedSchedules(local,remote);
 assert.equal(result.rows.length,1);assert.ok(result.rows[0].local.includes(store.employees[0].name));assert.ok(result.rows[0].cloud.includes(store.employees[1].name));
 assert.ok(!JSON.stringify(result).includes('2000-01-01'));assert.ok(!JSON.stringify(result).includes('架空番号'));assert.equal(day.shifts[0][0].employeeId,store.employees[0].id);
});
