import {APP_MODE,SUPABASE_URL,SUPABASE_PUBLISHABLE_KEY} from './supabase-config.js';
import {mergeScheduleRoot,projectScheduleRoot} from './schedule-sync.js';
import {createSecureSyncController} from './secure-sync-controller.js';
import {journalKey,parseJournal} from './sync-journal.js';

const SESSION_KEY='shift-supabase-session-v1';
const SYNC_META_KEY='shift-supabase-sync-v1';
const OWNER_KEY='shift-supabase-owner-v1';
const UNSYNCED_STATUS='複数端末共有：クラウド未同期（端末には保存済み）。通信復旧後に自動再同期します。';
const SESSION_STORE_ERROR='ログイン情報を端末に保存できません。空き容量を確認してください。';
const REAUTH_STATUS='ログイン情報の有効期限が切れています。設定の複数端末共有から再ログインしてください。';
const REAUTH_SYNC_STATUS='複数端末共有：'+REAUTH_STATUS+' 端末の保存データは保持されます。';
const SESSION_CLEAR_ERROR='ログイン情報を端末から削除できません。再読み込みせず、空き容量を確認してください。';

const canonical=value=>Array.isArray(value)?value.map(canonical):value&&typeof value==='object'?Object.fromEntries(Object.keys(value).sort().map(key=>[key,canonical(value[key])])):value;
const sameJson=(a,b)=>JSON.stringify(canonical(a))===JSON.stringify(canonical(b));
const readJson=(storage,key)=>{try{return JSON.parse(storage.getItem(key)||'null');}catch{return null;}};
const readStoredSession=storage=>readJson(storage,SESSION_KEY);
const writeStoredSession=(storage,session)=>{
 try{
  if(session){
   const value=JSON.stringify(session);
   storage.setItem(SESSION_KEY,value);
   return storage.getItem(SESSION_KEY)===value;
  }
  storage.removeItem(SESSION_KEY);
  return storage.getItem(SESSION_KEY)===null;
 }catch{return false;}
};
const readStoredSyncMeta=storage=>readJson(storage,SYNC_META_KEY);
const writeStoredSyncMeta=(storage,meta)=>{
 try{
  storage.setItem(SYNC_META_KEY,JSON.stringify(meta));
  return storage.getItem(SYNC_META_KEY)!==null;
 }catch{return false;}
};
const readStoredOwner=storage=>{try{return storage.getItem(OWNER_KEY)||'';}catch{return '';}};
const writeStoredOwner=(storage,userId)=>{
 try{
  storage.setItem(OWNER_KEY,userId);
  if(storage.getItem(OWNER_KEY)!==userId)throw Error('owner binding write failed');
 }catch{
  throw Error('この端末の管理者アカウント情報を保存できません。空き容量を確認してください。');
 }
};

export function preserveLocalView(remoteRoot,localRoot){
 return mergeScheduleRoot(remoteRoot,localRoot);
}

async function responseJson(response){
 const text=await response.text();
 let data=null;
 try{data=text?JSON.parse(text):null;}catch{}
 if(!response.ok){
  const error=Error(data?.msg||data?.message||data?.error_description||data?.error||`通信エラー（${response.status}）`);
  error.code=data?.error_code||data?.code;error.status=response.status;
  throw error;
 }
 return data;
}

export function createCloudSync({
 getRoot,replaceRoot,storage=globalThis.localStorage,fetchImpl=globalThis.fetch,
 onStatus=()=>{},onConflict=()=>{},onRemoteLoaded=()=>{},canAutoApply=()=>true,
 onAcceptedSchedule=null,onPublicationError=()=>{},
 migrationReadOnly=false,isVerifiedMigrationBackup=()=>false,fixtureDurableStorage=null,encryptedAuth=null
}={}){
 const initialAuth=encryptedAuth?.read();
 let session=encryptedAuth?(initialAuth?.phase==='signed-in'?initialAuth.session:null):readStoredSession(storage);
 let storedMeta=readStoredSyncMeta(storage);
 let ownerUserId=initialAuth?.owner||readStoredOwner(storage);
 let ownerMismatchDetected=false;
 let sessionStorageWriteFailed=false,reauthRequired=initialAuth?.phase==='refresh-pending',refreshPromise=null;
 if(!ownerUserId&&storedMeta?.userId)ownerUserId=storedMeta.userId;
 if(ownerUserId&&session?.user?.id&&ownerUserId!==session.user.id){
  ownerMismatchDetected=true;
  session=null;
  sessionStorageWriteFailed=encryptedAuth?true:!writeStoredSession(storage,null);
 }
 if(storedMeta?.userId!==session?.user?.id)storedMeta=null;

 let revision=Number.isFinite(Number(storedMeta?.revision))?Number(storedMeta.revision):null;
 let unsynced=Boolean(storedMeta?.unsynced);
 let enabled=Boolean(session?.access_token&&revision!==null);
 let conflicted=false;
 let resumeRequested=false;
 let migrationResult='未照合';
 if(migrationReadOnly){enabled=false;revision=null;unsynced=false;}
 let syncMetaWriteFailed=false;
 let saveQueue=Promise.resolve(),pendingSaves=0,lastRemoteCheckAt=0,checkPromise=null,deferredRemoteCheck=false;

 const status=message=>onStatus([
  message,
  sessionStorageWriteFailed?'端末のログイン情報を保存・削除できません。再読み込みせず、空き容量を確認してください。':'',
  syncMetaWriteFailed?'端末の同期状態を保存できません。再読み込みせず、空き容量を確認してください。':''
 ].filter(Boolean).join(' '));
 const authHeaders=token=>({apikey:SUPABASE_PUBLISHABLE_KEY,...(token?{Authorization:`Bearer ${token}`}:{})});

 function verifyOwnerBinding(userId){
  if(!userId)throw Error('管理者アカウントを確認できません。');
  const metaOwner=readStoredSyncMeta(storage)?.userId||'';
  const protectedOwner=fixtureDurableStorage?parseJournal(fixtureDurableStorage.getItem(journalKey))?.owner:'';
  if(protectedOwner&&protectedOwner!==userId)throw Error('この暗号化端末は別の管理者に紐づいています。');
  const bound=ownerUserId||readStoredOwner(storage)||metaOwner;
  if(bound&&bound!==userId){
   throw Error('この端末は別の管理者アカウントに紐づいています。既存のシフトデータ保護のため、別アカウントではログインできません。');
  }
  return bound||userId;
 }
 function bindOrVerifyOwner(userId){
  const owner=verifyOwnerBinding(userId);
  if(!encryptedAuth&&!readStoredOwner(storage))writeStoredOwner(storage,owner);
  ownerUserId=owner;
  ownerMismatchDetected=false;
 }
 async function verifyAdminMembership(data){
  if(encryptedAuth)await encryptedAuth.current();
  const userId=data?.user?.id,token=data?.access_token;
  if(!userId||!token)throw Error('管理者アカウントを確認できません。');
  const rows=await responseJson(await fetchImpl(`${SUPABASE_URL}/rest/v1/shift_app_admins?select=user_id&user_id=eq.${encodeURIComponent(userId)}&limit=1`,{
   headers:authHeaders(token)
  }));
  return Array.isArray(rows)&&rows.some(row=>row?.user_id===userId);
 }
 async function rejectForeignSession(data){
  try{
   if(data?.access_token)await fetchImpl(`${SUPABASE_URL}/auth/v1/logout?scope=local`,{method:'POST',headers:authHeaders(data.access_token)});
  }catch{}
 }

 function persistSyncMeta(){
  if(!session?.user?.id)return true;
  const ok=writeStoredSyncMeta(storage,{userId:session.user.id,revision,unsynced,updatedAt:new Date().toISOString()});
  syncMetaWriteFailed=!ok;
  return ok;
 }
 function setUnsynced(message=UNSYNCED_STATUS){
  unsynced=true;persistSyncMeta();status(message);
 }
 function setConflict(){
  conflicted=true;enabled=false;unsynced=true;persistSyncMeta();onConflict();
  status('複数端末共有：別の端末で更新されています。クラウドから最新データを読み込んでください。');
 }

 function requireReauth(){
  reauthRequired=true;enabled=false;
  return Error(REAUTH_STATUS);
 }
 async function refreshSession(){
  if(reauthRequired)throw Error(REAUTH_STATUS);
  if(!session?.refresh_token)throw requireReauth();
  if(refreshPromise)return refreshPromise;
  const previous=session;
  refreshPromise=(async()=>{
   let data;
   if(encryptedAuth){
    if(globalThis.navigator?.onLine===false)throw Error('通信に接続できません。');
    try{await encryptedAuth.reserve(previous);}catch{sessionStorageWriteFailed=true;throw Error(SESSION_STORE_ERROR);}
   }
   try{
    data=await responseJson(await fetchImpl(`${SUPABASE_URL}/auth/v1/token?grant_type=refresh_token`,{
     method:'POST',headers:{...authHeaders(),'Content-Type':'application/json'},
     body:JSON.stringify({refresh_token:previous.refresh_token})
    }));
   }catch(error){
    // Only an explicit invalid-session response warrants reauthentication.
    // A transient network/server/rate-limit failure must not replace the session.
    const invalid=[400,401,403].includes(error.status)&&(
     ['refresh_token_not_found','refresh_token_already_used','session_not_found','session_expired'].includes(error.code)||
     /^Invalid Refresh Token(?::|$)/i.test(error.message));
    if(encryptedAuth||invalid&&session===previous){throw requireReauth();}
    throw error;
   }
   if(session!==previous)throw Error('ログイン状態が変わりました。');
   let nextSession={...data,expires_at:data.expires_at||Math.floor(Date.now()/1000)+(data.expires_in||3600)};
   if(encryptedAuth){
    try{nextSession=await encryptedAuth.complete(data,previous.user.id);}catch{sessionStorageWriteFailed=true;throw requireReauth();}
   }else if(!writeStoredSession(storage,nextSession)){
    sessionStorageWriteFailed=true;
    throw Error(SESSION_STORE_ERROR);
   }
   sessionStorageWriteFailed=false;
   session=nextSession;
   return session;
  })();
  try{return await refreshPromise;}finally{refreshPromise=null;}
 }
 async function ensureSession(){
  if(refreshPromise)return refreshPromise;
  if(reauthRequired)throw Error(REAUTH_STATUS);
  if(encryptedAuth){const auth=await encryptedAuth.current();if(session&&auth?.phase!=='signed-in'&&!refreshPromise)throw requireReauth();}
  if(!session?.access_token)return null;
  if((session.expires_at||0)*1000>Date.now()+60000)return session;
  return refreshSession();
 }
 async function dataRequest(path,{method='GET',body,prefer}={}){
  if(migrationReadOnly&&method!=='GET')throw Error('移行検証中はクラウド書込みを停止しています。');
  const current=await ensureSession();
  if(!current)throw Error('ログインしてください。');
  return responseJson(await fetchImpl(`${SUPABASE_URL}/rest/v1/${path}`,{
   method,
   headers:{...authHeaders(current.access_token),...(body?{'Content-Type':'application/json'}:{}),...(prefer?{Prefer:prefer}:{})},
   ...(body?{body:JSON.stringify(body)}:{})
  }));
 }
 // Only the encrypted controller can write existing rows. The fixture build is never connected to production.
 const fixtureMode=APP_MODE==='fixture'&&SUPABASE_PUBLISHABLE_KEY==='FICTIONAL_FIXTURE_ONLY'&&SUPABASE_URL.endsWith('/__migration_fixture');
 const productionMode=APP_MODE==='production'&&/^https:\/\/[a-z0-9]+\.supabase\.co$/.test(SUPABASE_URL)&&SUPABASE_PUBLISHABLE_KEY!=='FICTIONAL_FIXTURE_ONLY';
 const secureFixtureController=migrationReadOnly&&fixtureDurableStorage&&(fixtureMode||productionMode)?createSecureSyncController({
  storage:fixtureDurableStorage,getOwner:()=>session?.user?.id,verifyAdmin:async id=>session?.user?.id===id&&await verifyAdminMembership(await ensureSession()),isVerifiedBackup:isVerifiedMigrationBackup,canAutoApply,onStatus:message=>status((productionMode?'複数端末共有：':'架空同期検証：')+message),onRemoteApplied:root=>{const ok=replaceRoot(root);if(ok)onRemoteLoaded();return ok;},
  readRemote:owner=>dataRequest(`shift_app_state?select=owner_id,payload,revision,updated_at&owner_id=eq.${encodeURIComponent(owner)}`),
  patchExisting:async({owner,expectedRevision,newRevision,payload})=>{
   // A validated, encrypted journal and owner/revision filter are mandatory in both modes.
   if(!fixtureMode&&!productionMode)throw Error('INVALID_MODE');
   const current=await ensureSession();if(current?.user?.id!==owner)throw Error('OWNER_CHANGED');
   return responseJson(await fetchImpl(`${SUPABASE_URL}/rest/v1/shift_app_state?owner_id=eq.${encodeURIComponent(owner)}&revision=eq.${expectedRevision}`,{method:'PATCH',headers:{...authHeaders(current.access_token),'Content-Type':'application/json',Prefer:'return=representation'},body:JSON.stringify({payload,revision:newRevision,...(productionMode?{updated_at:new Date().toISOString()}: {})})}));
  }
 }):null;
 async function readCloud(){
  const userId=session?.user?.id;
  if(!userId)throw Error('ログイン情報を確認できません。');
  const rows=await dataRequest(`shift_app_state?select=payload,revision,updated_at&owner_id=eq.${encodeURIComponent(userId)}`);
  return Array.isArray(rows)&&rows.length?rows[0]:null;
 }
 async function readCloudRevision(){
  const userId=session?.user?.id;
  if(!userId)throw Error('ログイン情報を確認できません。');
  const rows=await dataRequest(`shift_app_state?select=revision&owner_id=eq.${encodeURIComponent(userId)}`);
  return Array.isArray(rows)&&rows.length?Number(rows[0].revision):null;
 }
 // Independent viewer integration: only a validated authoritative cloud snapshot.
 // No raw roster is passed. Publication failure never changes manager save-success state.
 function notifyAcceptedSchedule(payload,acceptedRevision,owner){
  if(migrationReadOnly||typeof onAcceptedSchedule!=='function'||!owner||session?.user?.id!==owner||!Number.isSafeInteger(acceptedRevision)||acceptedRevision<1||payload?.syncFormat!=='shift-sheet-v1')return;
  try{
   const safe=projectScheduleRoot(payload);
   if(!sameJson(safe,payload))return;
   const event={owner,revision:acceptedRevision,payload:structuredClone(safe)};
   Promise.resolve(onAcceptedSchedule(event)).catch(()=>{try{onPublicationError();}catch{}});
  }catch{try{onPublicationError();}catch{}}
 }
 function notifyAcceptedWrite(rows,payload,expectedRevision,owner){
  if(typeof onAcceptedSchedule!=='function')return;
  const row=Array.isArray(rows)&&rows.length===1?rows[0]:null;
  if(row?.owner_id!==owner||Number(row?.revision)!==expectedRevision||!sameJson(row?.payload,payload))return;
  notifyAcceptedSchedule(payload,expectedRevision,owner);
 }
 // Read-only recovery: do not reload/replace local data or send local drafts.
 async function getAcceptedScheduleForPublication(){
  const owner=session?.user?.id;
  if(migrationReadOnly||!owner||!enabled||conflicted||unsynced||pendingSaves||reauthRequired)return null;
  const row=await readCloud();
  if(!row||session?.user?.id!==owner||!enabled||conflicted||unsynced||pendingSaves||reauthRequired||Number(row.revision)!==revision)return null;
  const safe=projectScheduleRoot(row.payload);
  if(row.payload?.syncFormat!=='shift-sheet-v1'||!sameJson(safe,row.payload))return null;
  return {owner,revision,payload:structuredClone(safe)};
 }
 async function createCloud(){
  if(migrationReadOnly)throw Error('移行検証中は新規作成できません。');
  const payload=projectScheduleRoot(getRoot()), owner=session.user.id;
  const rows=await dataRequest('shift_app_state',{
   method:'POST',prefer:'return=representation',
   body:{owner_id:session.user.id,payload,revision:1}
  });
  revision=Number(rows?.[0]?.revision||1);
  enabled=true;conflicted=false;unsynced=false;persistSyncMeta();
  notifyAcceptedWrite(rows,payload,1,owner);
  status(`複数端末共有：同期済み（rev.${revision}）`);
 }
 async function loadRemote(row){
  if(migrationReadOnly)throw Error('移行検証中は端末データを上書きできません。');
  const remote=projectScheduleRoot(row.payload);
  let loadedRevision=Number(row.revision);
  const owner=session.user.id;
  let proof=typeof onAcceptedSchedule==='function'&&sameJson(remote,row.payload)&&row.payload?.syncFormat==='shift-sheet-v1';
  if(!sameJson(remote,row.payload)){
   const next=loadedRevision+1;
   const rows=await dataRequest(`shift_app_state?owner_id=eq.${encodeURIComponent(session.user.id)}&revision=eq.${loadedRevision}`,{
    method:'PATCH',prefer:'return=representation',
    body:{payload:remote,revision:next,updated_at:new Date().toISOString()}
   });
   if(!Array.isArray(rows)||rows.length===0){setConflict();throw Error('クラウドのデータを安全に切り替えられませんでした。最新データを読み込んでください。');}
   loadedRevision=Number(rows[0].revision||next);
   proof=typeof onAcceptedSchedule==='function'&&rows.length===1&&rows[0]?.owner_id===owner&&Number(rows[0]?.revision)===next&&sameJson(rows[0]?.payload,remote);
  }
  const payload=mergeScheduleRoot(remote,getRoot());
  if(!replaceRoot(payload))throw Error('クラウドのシフト表を端末へ保存できませんでした。');
  revision=loadedRevision;
  enabled=true;conflicted=false;unsynced=false;persistSyncMeta();
  onRemoteLoaded();
  if(proof)notifyAcceptedSchedule(remote,loadedRevision,owner);
  status(`複数端末共有：同期済み（rev.${revision}）`);
 }
 // Compare an authenticated, verified existing schedule to the locally restored backup.
 // The fixture candidate never enables cloud writes, even on exact equality.
 async function inspectMigration(){
  if(!migrationReadOnly)throw Error('移行検証モードではありません。');
  const stop=(value,message)=>{migrationResult=value;enabled=false;revision=null;status(message);return {matched:value==='一致',result:value};};
  if(!session?.access_token)return stop('未ログイン','移行検証：未ログイン。同期停止中');
  try{
   if(!isVerifiedMigrationBackup())return stop('復元未確認','移行検証：暗号化した全店舗バックアップの復元が未確認です。同期停止中');
   const before=structuredClone(getRoot()),owner=session.user.id;
   const current=await ensureSession();
   if(!current||current.user?.id!==owner||!await verifyAdminMembership(current))return stop('管理者未確認','移行検証：管理者を確認できません。同期停止中');
   verifyOwnerBinding(owner);
   const rows=await dataRequest(`shift_app_state?select=owner_id,payload,revision,updated_at&owner_id=eq.${encodeURIComponent(owner)}`);
   if(!Array.isArray(rows)||rows.length!==1)return stop('クラウド未確認','移行検証：クラウドの既存データを確認できません。同期停止中');
   const row=rows[0];
   if(row?.owner_id!==owner||!Number.isSafeInteger(row.revision)||row.revision<1||row.payload?.syncFormat!=='shift-sheet-v1')return stop('クラウド未確認','移行検証：クラウドのデータ形式・管理者・版が不正です。同期停止中');
   const remote=projectScheduleRoot(row.payload),local=projectScheduleRoot(before);
   if(!sameJson(remote,row.payload))return stop('クラウド未確認','移行検証：クラウドに旧形式または不明な項目があります。同期停止中');
   if(session?.user?.id!==owner||!isVerifiedMigrationBackup()||!sameJson(before,getRoot()))return stop('復元データ変更','移行検証：照合中に端末データが変わりました。同期停止中');
   if(!sameJson(local,remote))return stop('不一致','移行検証：端末とクラウドのシフト表に差があります。同期停止中');
   return stop('一致','移行検証：シフト表は一致しました。同期停止中');
  }catch{return stop('照合失敗','移行検証：通信またはデータの確認に失敗しました。同期停止中');}
 }
 async function bootstrap(){
  if(migrationReadOnly){await inspectMigration();return false;}
  await ensureSession();
  if(!session?.access_token)return false;
  status('複数端末共有：同期中…');
  const row=await readCloud();
  if(row)await loadRemote(row);else await createCloud();
  return true;
 }
 async function saveSnapshot(snapshot){
  if(migrationReadOnly)return false;
  if(!enabled||conflicted||!session?.user?.id||revision===null)return false;
  const expected=revision,next=expected+1,owner=session.user.id,payload=projectScheduleRoot(snapshot);
  const rows=await dataRequest(`shift_app_state?owner_id=eq.${encodeURIComponent(session.user.id)}&revision=eq.${expected}`,{
   method:'PATCH',prefer:'return=representation',
   body:{payload,revision:next,updated_at:new Date().toISOString()}
  });
  if(!Array.isArray(rows)||rows.length===0){setConflict();return false;}
  revision=Number(rows[0].revision||next);persistSyncMeta();
  notifyAcceptedWrite(rows,payload,next,owner);
  return true;
 }
 function queueSave(root){
  if(migrationReadOnly){migrationResult='未照合';enabled=false;if(secureFixtureController?.getStatus().active){void secureFixtureController.flush();return;}status('移行検証：端末に保存しました。同期停止中');return;}
  if(!session?.access_token||conflicted)return;
  const snapshot=structuredClone(root);
  setUnsynced();
  if(reauthRequired){status(REAUTH_SYNC_STATUS);return;}
  if(revision===null){
   status('複数端末共有：クラウド未同期（端末には保存済み）。初期同期の確認後に再同期します。');
   return;
  }
  enabled=true;pendingSaves++;
  let saved=false;
  saveQueue=saveQueue.then(async()=>{
   saved=await saveSnapshot(snapshot);
   return saved;
  }).catch(error=>{
   status(reauthRequired?REAUTH_SYNC_STATUS:`${UNSYNCED_STATUS}（${error.message}）`);
   return false;
  }).finally(()=>{
   pendingSaves=Math.max(0,pendingSaves-1);
   if(saved&&pendingSaves===0&&!conflicted){
    unsynced=false;persistSyncMeta();
    status(`複数端末共有：同期済み（rev.${revision}）`);
   }
   if(pendingSaves===0&&deferredRemoteCheck&&!conflicted){
    deferredRemoteCheck=false;
    queueMicrotask(()=>checkForRemoteUpdate({force:true}));
   }
  });
 }

 async function resumePendingSync(){
  if(migrationReadOnly)return {checked:false,synced:false};
  if(!unsynced||revision===null||pendingSaves>0||conflicted)return {checked:false,synced:false};
  enabled=true;
  const remoteRevision=await readCloudRevision();
  if(!Number.isFinite(remoteRevision)||remoteRevision!==revision){
   setConflict();
   return {checked:true,synced:false,conflicted:true};
  }
  const saved=await saveSnapshot(getRoot());
  if(!saved)return {checked:true,synced:false,conflicted};
  unsynced=false;persistSyncMeta();
  status(`複数端末共有：再同期しました（rev.${revision}）`);
  return {checked:true,synced:true};
 }

 async function signIn(email,password){
  if(encryptedAuth)await encryptedAuth.current();
  const reconnecting=reauthRequired;
  if(reconnecting&&(pendingSaves>0||checkPromise||refreshPromise))throw Error('同期処理が終了してから再ログインしてください。');
  const data=await responseJson(await fetchImpl(`${SUPABASE_URL}/auth/v1/token?grant_type=password`,{
   method:'POST',headers:{...authHeaders(),'Content-Type':'application/json'},body:JSON.stringify({email,password})
  }));
  try{
   if(!await verifyAdminMembership(data))throw Error('このアカウントは管理者として登録されていません。');
   if(reconnecting&&session?.user?.id&&session.user.id!==data?.user?.id)throw Error('この端末は別の管理者アカウントに紐づいています。元のアカウントで再ログインしてください。');
   verifyOwnerBinding(data?.user?.id);
  }catch(error){await rejectForeignSession(data);throw error;}
  const previousUserId=session?.user?.id;
  let nextSession={...data,expires_at:data.expires_at||Math.floor(Date.now()/1000)+(data.expires_in||3600)};
  if(encryptedAuth){
   try{nextSession=await encryptedAuth.save(data);}catch{sessionStorageWriteFailed=true;await rejectForeignSession(data);throw Error(SESSION_STORE_ERROR);}
  }else if(!writeStoredSession(storage,nextSession)){
   sessionStorageWriteFailed=true;
   writeStoredSession(storage,null);
   await rejectForeignSession(data);
   throw Error(SESSION_STORE_ERROR);
  }
  try{bindOrVerifyOwner(data?.user?.id);}
  catch(error){
   if(encryptedAuth){try{await encryptedAuth.clear(data?.user?.id);}catch{sessionStorageWriteFailed=true;}}else sessionStorageWriteFailed=!writeStoredSession(storage,null);
   await rejectForeignSession(data);
   throw error;
  }
  sessionStorageWriteFailed=false;
  session=nextSession;reauthRequired=false;
  if(previousUserId!==session.user?.id){
   const meta=readStoredSyncMeta(storage);
   if(meta?.userId===session.user?.id){
    revision=Number.isFinite(Number(meta.revision))?Number(meta.revision):null;
    unsynced=Boolean(meta.unsynced);
   }else{
    revision=null;unsynced=false;
   }
   conflicted=false;enabled=revision!==null;
  }
  if(migrationReadOnly){enabled=false;revision=null;unsynced=false;conflicted=false;if(encryptedAuth&&secureFixtureController){resumeRequested=true;}await inspectMigration();return true;}
  if(reconnecting&&(conflicted||(unsynced&&revision===null))){
   setConflict();return true;
  }
  if(unsynced&&revision!==null){
   try{await resumePendingSync();return true;}
   catch(error){enabled=!reauthRequired;status(reauthRequired?REAUTH_SYNC_STATUS:`${UNSYNCED_STATUS}（${error.message}）`);return true;}
  }
  await bootstrap();
  return true;
 }
 // Only the authenticated, device-bound administrator can change their own
 // password. Supabase enforces its current password/reauthentication policy.
 // Do not create an account, sign out, bootstrap, or write shift data here.
 let passwordChangePending=false;
 async function changePassword(password){
  if(migrationReadOnly&&!productionMode)throw Error('移行検証中はパスワード変更できません。');
  const secureReady=()=>!migrationReadOnly||(secureFixtureController?.getStatus().active&&secureFixtureController.getStatus().journal==='clean'&&!secureFixtureController.getStatus().busy);
  if(!secureReady())throw Error('同期が完了してからパスワードを変更してください。');
  if(typeof password!=='string'||password.length<8)throw Error('新しいパスワードは8文字以上にしてください。');
  if(passwordChangePending)throw Error('パスワード変更中です。');
  if(reauthRequired)throw Error(REAUTH_STATUS);
  if(!session?.access_token||!session.user?.id)throw Error('ログイン済みの端末で操作してください。');
  if(unsynced||pendingSaves>0||conflicted)throw Error('同期が完了してからパスワードを変更してください。');
  if(checkPromise)throw Error('同期確認中です。少し待ってから再度お試しください。');
  passwordChangePending=true;
  try{
   let current;
   try{current=await ensureSession();}catch{throw Error('ログインを確認できません。現在の端末はログアウトしないでください。');}
   const userId=current?.user?.id;
   if(!current?.access_token||!userId)throw Error('ログインの有効期限が切れています。');
   verifyOwnerBinding(userId);
   let admin;
   try{admin=await verifyAdminMembership(current);}catch{throw Error('管理者の確認ができません。通信状態を確認してください。');}
   if(!admin)throw Error('管理者アカウントとして登録されていません。');
   if(session!==current||unsynced||pendingSaves>0||conflicted||!secureReady())throw Error('ログイン状態または同期状態が変わりました。もう一度確認してください。');
   const response=await fetchImpl(`${SUPABASE_URL}/auth/v1/user`,{
    method:'PUT',headers:{...authHeaders(current.access_token),'Content-Type':'application/json'},
    body:JSON.stringify({password}),cache:'no-store'
   }).catch(()=>null);
   if(!response)throw Error('通信が途切れ、変更結果を確認できません。新しいパスワードで別端末からログインを試してください。この端末はログアウトしないでください。');
   let data=null;
   try{data=JSON.parse(await response.text());}catch{}
   if(!response.ok){
    const code=data?.error_code||data?.code;
    if(code==='reauthentication_needed'||code==='reauthentication_not_valid'||code==='current_password_required'||code==='current_password_mismatch')throw Error('追加の本人確認が必要な設定です。現在の端末はログアウトしないでください。');
    if(code==='same_password')throw Error('現在とは異なるパスワードを入力してください。');
    if(code==='weak_password')throw Error('より安全なパスワードを入力してください。');
    if(response.status===401||response.status===403)throw Error('ログインを確認できません。現在の端末はログアウトしないでください。');
    if(response.status===429)throw Error('時間をおいてから再度お試しください。');
    throw Error('パスワードを変更できませんでした。端末の保存データは変更していません。');
   }
   if(data?.id!==userId)throw Error('変更結果を確認できません。新しいパスワードで別端末からログインを試してください。この端末はログアウトしないでください。');
   return true;
  }finally{passwordChangePending=false;}
 }
 async function signOut(){
  if(encryptedAuth&&(refreshPromise||checkPromise||secureFixtureController?.getStatus().busy))throw Error('同期処理が終了してからログアウトしてください。');
  secureFixtureController?.deactivate();resumeRequested=false;
  if(encryptedAuth){try{await encryptedAuth.clear(session?.user?.id||ownerUserId);}catch{sessionStorageWriteFailed=true;throw Error(SESSION_CLEAR_ERROR);}}
  try{if(session?.access_token)await fetchImpl(`${SUPABASE_URL}/auth/v1/logout?scope=local`,{method:'POST',headers:authHeaders(session.access_token)});}catch{}
  const cleared=encryptedAuth?true:writeStoredSession(storage,null);
  session=null;enabled=false;revision=null;conflicted=false;unsynced=false;reauthRequired=false;
  if(migrationReadOnly)migrationResult='未照合';
  sessionStorageWriteFailed=!cleared;
  status('複数端末共有：未接続');
  if(!cleared)throw Error(SESSION_CLEAR_ERROR);
  return true;
 }
 async function reloadFromCloud(){
  if(migrationReadOnly)throw Error('移行検証中はクラウドからの上書きを停止しています。');
  await ensureSession();
  const row=await readCloud();
  if(!row)throw Error('クラウドに共有データがありません。');
  await loadRemote(row);
  return true;
 }

 async function checkForRemoteUpdate({force=false}={}){
  if(migrationReadOnly){
   if(!secureFixtureController||!session?.access_token||reauthRequired||!canAutoApply())return {checked:false,updated:false};
   const now=Date.now();if(!force&&now-lastRemoteCheckAt<5000)return {checked:false,updated:false};
   if(checkPromise)return checkPromise;
   lastRemoteCheckAt=now;
   const task=resumeRequested?(()=>{resumeRequested=false;return secureFixtureController.resume();})():secureFixtureController.poll();
   checkPromise=task.then(result=>({checked:result.ok,updated:result.status==='受信済み'})).finally(()=>{checkPromise=null;});
   return checkPromise;
  }
  if(passwordChangePending||reauthRequired||!session?.access_token||conflicted)return {checked:false,updated:false};
  if(pendingSaves>0){
   deferredRemoteCheck=true;
   return {checked:false,updated:false,deferred:true};
  }
  const now=Date.now();
  if(!force&&now-lastRemoteCheckAt<5000)return {checked:false,updated:false};
  if(checkPromise)return checkPromise;

  checkPromise=(async()=>{
   lastRemoteCheckAt=Date.now();
   try{
    if(unsynced){
     const result=await resumePendingSync();
     return {...result,updated:false};
    }
    if(!enabled||revision===null)return {checked:false,updated:false};
    const remoteRevision=await readCloudRevision();
    if(!Number.isFinite(remoteRevision)||remoteRevision<=revision)return {checked:true,updated:false};
    if(pendingSaves===0&&canAutoApply()){
     const row=await readCloud();
     if(!row){setConflict();return {checked:true,updated:true,autoApplied:false,conflicted:true};}
     await loadRemote(row);
     status(`複数端末共有：別端末の更新を反映しました（rev.${revision}）`);
     return {checked:true,updated:true,autoApplied:true};
    }
    setConflict();
    return {checked:true,updated:true,autoApplied:false,conflicted:true};
   }catch(error){
    if(reauthRequired)status(REAUTH_SYNC_STATUS);
    else if(unsynced)status(`${UNSYNCED_STATUS}（${error.message}）`);
    else status(`複数端末共有：更新確認に失敗しました（${error.message}）`);
    return {checked:false,updated:false,error:error.message};
   }finally{
    checkPromise=null;
   }
  })();
  return checkPromise;
 }

 async function initialize(){
  if(ownerMismatchDetected){
   status('複数端末共有：この端末は別の管理者アカウントに紐づいているため、保存済みセッションを解除しました。');
   return false;
  }
  if(!session?.access_token){status(reauthRequired?REAUTH_SYNC_STATUS:'複数端末共有：未接続');return false;}
  try{
   await ensureSession();
   if(!await verifyAdminMembership(session)){
    await rejectForeignSession(session);
    if(encryptedAuth){try{await encryptedAuth.clear(session?.user?.id);}catch{sessionStorageWriteFailed=true;throw Error(SESSION_CLEAR_ERROR);}}else sessionStorageWriteFailed=!writeStoredSession(storage,null);
    session=null;enabled=false;revision=null;conflicted=false;unsynced=false;
    status('複数端末共有：このアカウントは管理者として登録されていないため、保存済みセッションを解除しました。');
    return false;
   }
   bindOrVerifyOwner(session.user?.id);
   if(migrationReadOnly){if(encryptedAuth&&secureFixtureController){const resumed=await secureFixtureController.resume();if(resumed.ok)return true;}await inspectMigration();return false;}
   if(unsynced&&revision!==null){enabled=true;await resumePendingSync();return true;}
   return await bootstrap();
  }catch(error){
   enabled=!reauthRequired&&revision!==null;
   if(reauthRequired)status(REAUTH_SYNC_STATUS);
   else if(unsynced)status(`${UNSYNCED_STATUS}（${error.message}）`);
   else if(revision!==null)status(`複数端末共有：接続できません（${error.message}）。端末で編集した変更は未同期として保持します。`);
   else status(`複数端末共有：接続できませんでした（${error.message}）`);
   return false;
  }
 }

 return {
  initialize,signIn,signOut,changePassword,reloadFromCloud,queueSave,checkForRemoteUpdate,getAcceptedScheduleForPublication,inspectMigration,inspectDifferences:()=>secureFixtureController?.inspectDifferences(),activateFixtureSync:()=>secureFixtureController?.activate(),flushFixtureSync:()=>secureFixtureController?.flush(),deactivateFixtureSync:()=>{resumeRequested=false;secureFixtureController?.deactivate();},pullFixtureSync:()=>secureFixtureController?.pull(),
  getStatus:()=>({
   signedIn:Boolean(session?.access_token),email:session?.user?.email||'',
   enabled,revision,conflicted,pendingSaves,unsynced,reauthRequired,...(migrationReadOnly?{migrationReadOnly,migrationResult:isVerifiedMigrationBackup()||secureFixtureController?.getStatus().journal==='clean'?migrationResult:'復元未確認',fixtureSync:secureFixtureController?.getStatus()}:{}),ownerBound:Boolean(ownerUserId),syncMetaWriteFailed,sessionStorageWriteFailed
  })
 };
}
