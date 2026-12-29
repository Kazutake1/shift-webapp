import {APP_MODE} from './supabase-config.js';
const production=APP_MODE==='production';
import {openVault,readRecord,readBiometricRecord,createDurableStorage,memoryStorage} from './encrypted-vault.js';
import {biometricAvailable,unlockWithBiometric} from './biometric-prf.js';
import {createEncryptedAuth} from './encrypted-auth.js';
import {setSecureSession} from './secure-session.js';
import {migrate,storageKey} from './stores.js';
const el=(tag,text)=>{const e=document.createElement(tag);if(text)e.textContent=text;return e;};
const gate=el('dialog');gate.id='vault-gate';gate.className='vault-gate';gate.addEventListener('cancel',e=>e.preventDefault());
const header=el('h2','端末データの暗号化');const message=el('p',production?'この端末のデータを暗号化して保護します。':'架空データ専用の検証版です。');message.setAttribute('role','status');const field=el('input');field.type='password';field.autocomplete='off';field.minLength=12;field.placeholder=production?'12文字以上のパスフレーズ':'12文字以上の試験用パスフレーズ';field.setAttribute('aria-label',production?'端末暗号化パスフレーズ':'試験用パスフレーズ');const unlock=el('button','解除');unlock.type='button';unlock.className='primary';const biometric=el('button','端末の本人確認で解除');biometric.type='button';biometric.id='vault-biometric-unlock';biometric.hidden=true;const reload=el('button','再読み込み');reload.hidden=true;reload.onclick=()=>location.reload();gate.append(header,message,field,unlock,biometric,reload);document.body.append(gate);document.body.classList.add('vault-locked');gate.showModal();let storage=null,authStorage=null,ready=false,statusCallback=null,unlocking=false,bioRecord=null,bioReady=false,bioController=null,pageLeft=false;
const inertBefore=new Map();let pendingNotice=null,priorFocus=null;
// Block interaction immediately until the encrypted write is durable; give fast writes
// a short grace period before displaying a disruptive modal.
const blockInteraction=()=>{if(!inertBefore.size&&ready)priorFocus=document.activeElement;for(const child of document.body.children)if(child!==gate&&!inertBefore.has(child)){inertBefore.set(child,child.inert);child.inert=true;}};
const show=()=>{blockInteraction();if(!gate.open)gate.showModal();};
const cancelNotice=()=>{if(pendingNotice!==null){clearTimeout(pendingNotice);pendingNotice=null;}};
const release=()=>{for(const [child,prior] of inertBefore)child.inert=prior;inertBefore.clear();const focus=priorFocus;priorFocus=null;if(focus?.isConnected&&focus!==gate&&focus.getClientRects().length&&document.activeElement===document.body)focus.focus({preventScroll:true});};
show();
const stopDeviceOperations=()=>{bioController?.abort();document.dispatchEvent(new Event('vault-session-end'));};
const fail=()=>{stopDeviceOperations();cancelNotice();ready=false;storage?.close();authStorage?.clear();document.body.classList.add('vault-locked');header.textContent='保存を停止しました';message.textContent='暗号化保存を確認できません。直前に確定したデータを再読み込みしてください。';field.hidden=true;unlock.hidden=true;biometric.hidden=true;reload.hidden=false;show();};
const pending=()=>{document.body.classList.add('vault-pending');header.textContent='暗号化して保存中';message.textContent='';field.hidden=true;unlock.hidden=true;biometric.hidden=true;reload.hidden=true;blockInteraction();if(!ready||gate.open){show();return;}if(pendingNotice===null)pendingNotice=setTimeout(()=>{pendingNotice=null;if(ready&&storage?.isPending()&&!storage.isFailed())show();},600);};
const committed=()=>{if(ready&&!storage.isFailed()){cancelNotice();if(statusCallback){const callback=statusCallback;statusCallback=null;callback();}if(gate.open)gate.close();release();document.body.classList.remove('vault-locked','vault-pending');}};
const existed=await readRecord().catch(()=>undefined);if(existed===undefined){fail();}else{unlock.textContent=existed?'暗号データを解除':production?'暗号化を開始':'架空データを初期化';}
// Capability probing is optional and must never delay ordinary passphrase unlock.
async function refreshBiometric(){
 if(!existed||pageLeft||storage)return;
 try{
  const record=await readBiometricRecord(),available=record!==null&&await biometricAvailable(record);
  if(pageLeft||storage)return;
  bioRecord=available?record:null;bioReady=Boolean(available);
 }catch{bioRecord=null;bioReady=false;}
 if(!unlocking&&!storage&&!pageLeft)biometric.hidden=!bioReady;
}
void refreshBiometric();
async function enterVault(vault){
 if(pageLeft)throw Error('PAGE_LEFT');
 storage=createDurableStorage(vault,{onPending:pending,onCommitted:committed,onFailure:fail});
 authStorage=memoryStorage();
 setSecureSession({storage,authStorage,encryptedAuth:createEncryptedAuth(storage),deliverStatus(callback){if(storage.isFailed())return;if(storage.isPending())statusCallback=callback;else callback();},lock(){
  if(storage.isPending()||storage.isFailed())return;
  stopDeviceOperations();document.body.classList.add('vault-locked');storage.close();authStorage.clear();location.reload();
 }});
 pending();await import('./app.js');ready=true;if(await storage.whenIdle())committed();else fail();
}
async function runUnlock(kind,start){
 if(unlocking||existed===undefined||pageLeft||storage)return;
 unlocking=true;unlock.disabled=biometric.disabled=true;field.value='';let vault;
 try{vault=await start();await enterVault(vault);}
 catch{
  if(storage){fail();return;}
  vault?.close();if(pageLeft)return;
  message.textContent=kind==='biometric'?'本人確認で解除できません。パスフレーズで解除できます。':'解除できません。パスフレーズまたは保存状態を確認してください。';
  field.hidden=false;unlock.hidden=false;biometric.hidden=!bioReady;field.focus();
  if(kind==='biometric'){bioReady=false;bioRecord=null;biometric.hidden=true;void refreshBiometric();}
 }finally{unlocking=false;unlock.disabled=biometric.disabled=false;if(!storage&&!pageLeft)biometric.hidden=!bioReady;}
}
unlock.onclick=()=>{const password=field.value;void runUnlock('password',()=>openVault(password,{createValues:existed?undefined:{[storageKey]:JSON.stringify(migrate())}}));};
// Keep the WebAuthn call within the explicit button click's user gesture.
biometric.onclick=()=>{
 if(!bioReady||!bioRecord||unlocking||storage||pageLeft)return;
 const record=bioRecord;bioController=new AbortController();
 void runUnlock('biometric',()=>unlockWithBiometric(record,undefined,bioController.signal)).finally(()=>{bioController=null;});
};
field.addEventListener('keydown',e=>{if(e.key==='Enter'){e.preventDefault();unlock.click();}});
window.addEventListener('beforeunload',e=>{if(storage?.isPending()){e.preventDefault();e.returnValue='';}});
window.addEventListener('pagehide',()=>{pageLeft=true;stopDeviceOperations();field.value='';if(storage){document.body.classList.add('vault-locked');}});
window.addEventListener('pageshow',e=>{if(e.persisted)location.reload();});
