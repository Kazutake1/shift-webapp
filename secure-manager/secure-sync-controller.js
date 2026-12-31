// Fixture-only synchronization controller, independent of Firebase employee access.
// Never creates cloud rows, never rewrites legacy cloud payloads, never retries an uncertain write.
import {storageKey} from './stores.js';
import {projectScheduleRoot,mergeScheduleRoot} from './schedule-sync.js';
import {journalKey,parseJournal,validateJournal,canonical,sharedDigest} from './sync-journal.js';
import {compareSharedSchedules} from './sync-differences.js';
export function createSecureSyncController({storage,getOwner,verifyAdmin,readRemote,patchExisting,isVerifiedBackup=()=>false,onStatus=()=>{},onRemoteApplied=()=>true,canAutoApply=()=>true}){
 let active=false,busy=false,epoch=0,phase='未接続',automatic=false;
 const status=value=>{phase=value;onStatus(value);return {ok:value==='同期準備完了'||value==='同期済み'||value==='受信済み',status:value};};
 const stop=value=>{active=false;return status(value);};
 const ownerNow=()=>getOwner()||'';
 function rootText(){const raw=storage.getItem(storageKey);if(typeof raw!=='string')throw Error('NO_LOCAL_ROOT');return raw;}
 function journal(){return parseJournal(storage.getItem(journalKey));}
 async function idle(){if(!await storage.whenIdle()||storage.isFailed?.())throw Error('STORE_FAILED');}
 const check=(owner,token,raw)=>{if(owner!==ownerNow()||epoch!==token||storage.isFailed?.()||(raw!==undefined&&raw!==rootText()))throw Error('STATE_CHANGED');};
 async function remoteRow(owner){const rows=await readRemote(owner);if(!Array.isArray(rows)||rows.length!==1)throw Error('REMOTE_ABSENT');const row=rows[0];if(row.owner_id!==owner||!Number.isSafeInteger(row.revision)||row.revision<1||row.payload?.syncFormat!=='shift-sheet-v1'||canonical(projectScheduleRoot(row.payload))!==canonical(row.payload))throw Error('INVALID_REMOTE');return {revision:row.revision,payload:row.payload,digest:await sharedDigest(row.payload)};}
 async function persist(value){storage.setItem(journalKey,JSON.stringify(validateJournal(value)));await idle();}
 async function exclusive(task){if(busy)return {ok:false,status:'確認中'};busy=true;try{return await task();}catch{return stop('安全のため同期を停止');}finally{busy=false;}}
 async function activate(){return exclusive(async()=>{
  active=false;await idle();const owner=ownerNow(),token=epoch,raw=rootText();if(!owner||!await verifyAdmin(owner))return stop('管理者未確認');check(owner,token,raw);
  const localDigest=await sharedDigest(JSON.parse(raw)),prior=journal();if(prior&&prior.owner!==owner)return stop('別の管理者を検出');
  if(!prior&&!isVerifiedBackup())return stop('復元未確認');
  const remote=await remoteRow(owner);check(owner,token,raw);let base;
  if(!prior){if(localDigest!==remote.digest)return stop('初回照合不一致');base={owner,revision:remote.revision,baseDigest:remote.digest};}
  else if(prior.phase==='blocked'){if(!isVerifiedBackup()||localDigest!==remote.digest)return stop('復元後の再照合が必要');base={owner,revision:remote.revision,baseDigest:remote.digest};}
  else if(prior.phase==='inflight'){
   // A lost response is resolved only if the server proves that exact write arrived.
   if(remote.revision!==prior.targetRevision||remote.digest!==prior.targetDigest)return stop('前回送信未確定・要確認');
   base={owner,revision:remote.revision,baseDigest:remote.digest};
  }else{if(remote.revision!==prior.revision||remote.digest!==prior.baseDigest)return stop('別端末更新・要確認');base={owner,revision:prior.revision,baseDigest:prior.baseDigest};}
  check(owner,token,raw);await persist({...base,phase:localDigest===base.baseDigest?'clean':'dirty'});check(owner,token);active=true;automatic=true;return status('同期準備完了');
 });}
 async function flush(){return exclusive(async()=>{
  if(!active)return {ok:false,status:phase};await idle();const owner=ownerNow(),token=epoch,raw=rootText(),prior=journal();if(!owner||!prior||prior.owner!==owner||['inflight','blocked'].includes(prior.phase)||!await verifyAdmin(owner))return stop('同期状態未確認');check(owner,token,raw);
  const local=JSON.parse(raw),payload=projectScheduleRoot(local),targetDigest=await sharedDigest(local),remote=await remoteRow(owner);check(owner,token,raw);
  if(remote.revision!==prior.revision||remote.digest!==prior.baseDigest)return stop('別端末更新・要確認');
  if(targetDigest===prior.baseDigest){if(prior.phase!=='clean'){await persist({...prior,phase:'clean'});check(owner,token);}return status('同期済み');}
  if(prior.phase!=='dirty')return stop('未同期記録が不正');
  const pending={owner,revision:prior.revision,baseDigest:prior.baseDigest,phase:'inflight',targetRevision:prior.revision+1,targetDigest};
  // This is the critical write-ahead barrier: root and encrypted journal are durable before any cloud PATCH.
  await persist(pending);check(owner,token,raw);if(!active)return stop('同期停止中');
  const rows=await patchExisting({owner,expectedRevision:prior.revision,newRevision:pending.targetRevision,payload});
  if(!Array.isArray(rows)||rows.length!==1||rows[0].owner_id!==owner||rows[0].revision!==pending.targetRevision||canonical(rows[0].payload)!==canonical(payload))return stop('送信結果未確定・要確認');
  await idle();check(owner,token);const afterRaw=rootText(),afterDigest=await sharedDigest(JSON.parse(afterRaw));check(owner,token,afterRaw);
  await persist({owner,revision:pending.targetRevision,baseDigest:targetDigest,phase:afterDigest===targetDigest?'clean':'dirty'});check(owner,token);return status(afterDigest===targetDigest?'同期済み':'追加変更あり・再確認');
 });}
 // Remote retrieval is deliberately explicit in this fixture. A dirty or unknown local
 // journal, unrecognized stores/week deletions, or private-data loss blocks the import.
 function protectPrivate(local,merged){
  if(local.stores.length!==merged.stores.length)return false;
  for(const source of local.stores){const target=merged.stores.find(s=>s.id===source.id);if(!target||canonical(source.employees)!==canonical(target.employees))return false;
   for(const [weekKey,week] of Object.entries(source.weeks)){const next=target.weeks[weekKey];if(!next||week.days.some((day,i)=>(day.notes||'')!==(next.days[i]?.notes||'')))return false;
    if(week.confirmation?.snapshot?.days?.some(day=>day.notes)&&canonical(week.confirmation.snapshot.days.map(day=>day.notes||''))!==canonical(next.confirmation?.snapshot?.days?.map(day=>day.notes||'')))return false;
   }
  }
  for(const k of ['birthdayAcknowledgements','birthdayGiftDelivered','birthdayGiftDeliveryStores'])if(canonical(local[k])!==canonical(merged[k]))return false;
  return true;
 }
 async function pull({auto=false}={}){return exclusive(async()=>{
  if(auto&&(!automatic||!canAutoApply()))return {ok:false,status:'編集中・受信保留'};
  const wasActive=active;active=false;await idle();const owner=ownerNow(),token=epoch,raw=rootText(),prior=journal();if(!owner||!prior||prior.owner!==owner||prior.phase!=='clean'||!await verifyAdmin(owner))return stop('未同期データあり・受信停止');check(owner,token,raw);
  const local=JSON.parse(raw);if(await sharedDigest(local)!==prior.baseDigest)return stop('未同期データあり・受信停止');
  const remote=await remoteRow(owner);check(owner,token,raw);
  if(remote.revision===prior.revision&&remote.digest===prior.baseDigest){if(auto)active=true;return status('同期済み');}
  if(remote.revision<=prior.revision)return stop('クラウド版不正・受信停止');
  const merged=mergeScheduleRoot(remote.payload,local);if(!protectPrivate(local,merged)||await sharedDigest(merged)!==remote.digest)return stop('店舗・履歴・非公開情報の差異・受信停止');
  check(owner,token,raw);if(auto&&(!automatic||!canAutoApply())){active=wasActive;return {ok:false,status:'編集中・受信保留'};}const nextRaw=JSON.stringify(merged);storage.commitRemote(nextRaw,{owner,revision:remote.revision,baseDigest:remote.digest,phase:'clean'});await idle();check(owner,token,nextRaw);
  if(!onRemoteApplied(merged))return stop('端末表示を再読み込みしてください');if(auto)active=true;return status('受信済み');
 });}
 // Automatic checks are authorized only by an explicit successful activation in
 // this unlocked session. No automatic retry of an uncertain write or restored data.
 async function poll(){
  if(!automatic||busy||!canAutoApply()||storage.isPending?.()||storage.isFailed?.())return {ok:false,status:'確認保留'};
  const j=journal();if(!j||j.owner!==ownerNow()||!['clean','dirty'].includes(j.phase))return {ok:false,status:'確認保留'};
  if(!active&&phase!=='安全のため同期を停止')return {ok:false,status:'確認保留'};
  if(j.phase==='clean')return pull({auto:true});
  if(!active){const resumed=await activate();if(!resumed.ok||!automatic||!canAutoApply())return resumed;}
  return flush();
 }
 // A previously established encrypted journal is authorization to reconnect to
 // exactly the same account. No new connection, blocked restore or uncertain send.
 async function resume(){
  if(busy||!canAutoApply()||storage.isFailed?.())return {ok:false,status:'確認保留'};
  const j=journal();if(!j||j.owner!==ownerNow()||!['clean','dirty'].includes(j.phase))return {ok:false,status:'確認保留'};
  automatic=true;
  if(j.phase==='clean')return pull({auto:true});
  const result=await activate();if(!result.ok||!automatic||!canAutoApply())return result;
  return flush();
 }
 // Compare without activation, writes, restoring, or replacing the journal.
 // Existing owner and admin authorization are required even for a stopped journal.
 async function inspectDifferences(){
  if(busy)return {ok:false,message:'別の同期処理中です。再確認してください。'};
  busy=true;
  try{
   await idle();const owner=ownerNow(),token=epoch,raw=rootText(),prior=journal();
   if(!owner||!prior||prior.owner!==owner||!await verifyAdmin(owner))return {ok:false,message:'この端末の同期記録と管理者を確認できません。'};
   check(owner,token,raw);
   const remote=await remoteRow(owner);check(owner,token,raw);
   const local=JSON.parse(raw),localDigest=await sharedDigest(local);
   const result=compareSharedSchedules(local,remote.payload);
   check(owner,token,raw);
   if(!sameJournal(prior,journal()))throw Error('JOURNAL_CHANGED');
   return {ok:true,...result,phase:prior.phase,localRevision:prior.revision,cloudRevision:remote.revision,localChanged:localDigest!==prior.baseDigest,cloudChanged:remote.digest!==prior.baseDigest};
  }catch{return {ok:false,message:'差分を確認できませんでした。通信や管理者の接続状態を確認して再試行してください。'};}
  finally{busy=false;}
 }
 function sameJournal(a,b){return canonical(a)===canonical(b);}
 function deactivate(){epoch++;active=false;automatic=false;status('同期停止中');}
 return {activate,flush,pull,poll,resume,inspectDifferences,deactivate,getStatus:()=>({active,busy,phase,journal:journal()?.phase??'未登録'})};
}
