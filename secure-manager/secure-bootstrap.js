import {APP_MODE} from './supabase-config.js';
const production=APP_MODE==='production';
import {openVault,readRecord,readBiometricRecord,createDurableStorage,memoryStorage} from './encrypted-vault.js';
import {biometricAvailable,unlockWithBiometric} from './biometric-prf.js';
import {createEncryptedAuth} from './encrypted-auth.js';
import {setSecureSession} from './secure-session.js';
import {migrate,storageKey} from './stores.js';
const el=(tag,text)=>{const e=document.createElement(tag);if(text)e.textContent=text;return e;};
const gate=el('dialog');gate.id='vault-gate';gate.className='vault-gate';gate.setAttribute('aria-labelledby','vault-gate-title');gate.setAttribute('aria-describedby','vault-gate-message');gate.addEventListener('cancel',e=>e.preventDefault());
const icon=el('div');icon.className='vault-icon';icon.setAttribute('aria-hidden','true');
function symbol(paths){
 const svg=document.createElementNS('http://www.w3.org/2000/svg','svg');
 svg.setAttribute('viewBox','0 0 24 24');svg.setAttribute('aria-hidden','true');
 for(const path of paths){const node=document.createElementNS('http://www.w3.org/2000/svg','path');node.setAttribute('d',path);svg.append(node);}
 return svg;
}
icon.append(symbol(['M5 10h14v11H5z','M8 10V7a4 4 0 0 1 8 0v3','M12 14v3']));
const facePaths=['M8 3H5a2 2 0 0 0-2 2v3m13-5h3a2 2 0 0 1 2 2v3M3 16v3a2 2 0 0 0 2 2h3m8 0h3a2 2 0 0 0 2-2v-3','M8 10v1m8-1v1m-4 0v2m-3 3c2 2 4 2 6 0'];
const header=el('h2','端末データの暗号化');header.id='vault-gate-title';
const message=el('p','読み込み中');message.id='vault-gate-message';message.setAttribute('role','status');
const passwordPanel=el('div');passwordPanel.id='vault-password-panel';passwordPanel.hidden=true;
const label=el('label','パスフレーズ');label.htmlFor='vault-passphrase';
const fieldRow=el('div');fieldRow.className='vault-field-row';
const field=el('input');field.id='vault-passphrase';field.type='password';field.autocomplete='off';field.minLength=12;
field.placeholder=production?'12文字以上のパスフレーズ':'12文字以上の試験用パスフレーズ';
field.setAttribute('aria-label',production?'端末暗号化パスフレーズ':'試験用パスフレーズ');
const reveal=el('button','表示');reveal.type='button';reveal.id='vault-passphrase-reveal';reveal.setAttribute('aria-pressed','false');
const unlock=el('button','解除');unlock.type='button';unlock.id='vault-passphrase-unlock';unlock.className='vault-action vault-primary';
fieldRow.append(field,reveal);passwordPanel.append(label,fieldRow,unlock);
const biometric=el('button');biometric.type='button';biometric.id='vault-biometric-unlock';biometric.className='vault-action';biometric.hidden=true;
const bioLabel=el('span');biometric.append(symbol(facePaths),bioLabel);
const alternative=el('div');alternative.className='vault-alternative';alternative.hidden=true;
const divider=el('p','または');divider.className='vault-divider';divider.setAttribute('aria-hidden','true');
const choosePassword=el('button','パスフレーズで解除');choosePassword.type='button';choosePassword.id='vault-passphrase-option';choosePassword.className='vault-action vault-secondary';alternative.append(divider,choosePassword);
const reload=el('button','再読み込み');reload.type='button';reload.className='vault-action vault-primary';reload.hidden=true;reload.onclick=()=>location.reload();
gate.append(icon,header,message,passwordPanel,biometric,alternative,reload);document.body.append(gate);document.body.classList.add('vault-locked');gate.showModal();
let storage=null,authStorage=null,ready=false,statusCallback=null,unlocking=false,bioRecord=null,bioReady=false,bioController=null,pageLeft=false,mode='loading',passwordChosen=false,bioFailed=false;
const ipad=/iPad/i.test(navigator.userAgent)||(navigator.platform==='MacIntel'&&navigator.maxTouchPoints>1);
const deviceLabel=ipad?'Face ID':'本人確認';
function setMessage(text,warning=false){
 message.textContent=text;message.classList.toggle('vault-alert',warning);message.hidden=!text;
}
function maskPassword(){field.type='password';reveal.textContent='表示';reveal.setAttribute('aria-pressed','false');}
function resetPassword(){field.value='';maskPassword();}
reveal.onclick=()=>{if(unlocking||passwordPanel.hidden)return;const visible=field.type==='password';field.type=visible?'text':'password';reveal.textContent=visible?'非表示':'表示';reveal.setAttribute('aria-pressed',String(visible));};
field.addEventListener('input',()=>{passwordChosen=true;});
field.addEventListener('pointerdown',()=>{passwordChosen=true;});
passwordPanel.addEventListener('focusout',e=>{if(!passwordPanel.contains(e.relatedTarget))maskPassword();});
document.addEventListener('visibilitychange',()=>{if(document.hidden)maskPassword();});
function renderUnlock(){
 const bioPrimary=mode==='biometric'&&bioReady;
 gate.dataset.mode=mode;icon.hidden=!bioPrimary;passwordPanel.hidden=bioPrimary||mode==='loading';
 alternative.hidden=!bioPrimary;biometric.hidden=!bioReady||mode==='setup'||mode==='loading';
 biometric.classList.toggle('vault-primary',bioPrimary);biometric.classList.toggle('vault-secondary',!bioPrimary);
 bioLabel.textContent=deviceLabel+(bioFailed?'で再試行':'で解除');
}
choosePassword.onclick=()=>{
 if(unlocking||storage||pageLeft)return;
 passwordChosen=true;mode='password';setMessage('');renderUnlock();field.focus();
};
function hideUnlockControls(){resetPassword();icon.hidden=true;passwordPanel.hidden=true;biometric.hidden=true;alternative.hidden=true;}
const inertBefore=new Map();let pendingNotice=null,priorFocus=null;
// Block interaction immediately until the encrypted write is durable; give fast writes
// a short grace period before displaying a disruptive modal.
const blockInteraction=()=>{if(!inertBefore.size&&ready)priorFocus=document.activeElement;for(const child of document.body.children)if(child!==gate&&!inertBefore.has(child)){inertBefore.set(child,child.inert);child.inert=true;}};
const show=()=>{blockInteraction();if(!gate.open)gate.showModal();};
const cancelNotice=()=>{if(pendingNotice!==null){clearTimeout(pendingNotice);pendingNotice=null;}};
const release=()=>{for(const [child,prior] of inertBefore)child.inert=prior;inertBefore.clear();const focus=priorFocus;priorFocus=null;if(focus?.isConnected&&focus!==gate&&focus.getClientRects().length&&document.activeElement===document.body)focus.focus({preventScroll:true});};
show();
const stopDeviceOperations=()=>{bioController?.abort();document.dispatchEvent(new Event('vault-session-end'));};
const fail=()=>{stopDeviceOperations();cancelNotice();ready=false;storage?.close();authStorage?.clear();document.body.classList.add('vault-locked');gate.dataset.mode='fatal';header.textContent='保存を停止しました';setMessage('暗号化保存を確認できません。直前に確定したデータを再読み込みしてください。',true);hideUnlockControls();reload.hidden=false;show();};
const pending=()=>{document.body.classList.add('vault-pending');gate.dataset.mode='pending';header.textContent='暗号化して保存中';setMessage('');hideUnlockControls();reload.hidden=true;blockInteraction();if(!ready||gate.open){show();return;}if(pendingNotice===null)pendingNotice=setTimeout(()=>{pendingNotice=null;if(ready&&storage?.isPending()&&!storage.isFailed())show();},600);};
const committed=()=>{if(ready&&!storage.isFailed()){cancelNotice();if(statusCallback){const callback=statusCallback;statusCallback=null;callback();}if(gate.open)gate.close();release();document.body.classList.remove('vault-locked','vault-pending');}};
const existed=await readRecord().catch(()=>undefined);
if(existed===undefined){fail();}else{
 mode=existed?'password':'setup';
 header.textContent=existed?'シフト表のロック解除':'端末データの暗号化';
 unlock.textContent=existed?'パスフレーズで解除':production?'暗号化を開始':'架空データを初期化';
 if(existed)field.placeholder=production?'登録済みのパスフレーズを入力':'登録済みの試験用パスフレーズを入力';
 setMessage(existed?'登録済みのパスフレーズで解除できます。':production?'この端末のデータを暗号化して保護します。':'架空データ専用の検証版です。');
 renderUnlock();
}
// Capability probing is optional and must never delay ordinary passphrase unlock.
async function refreshBiometric(){
 if(!existed||pageLeft||storage){gate.dataset.biometricCheck='done';return;}
 gate.dataset.biometricCheck='pending';
 try{
  const record=await readBiometricRecord(),available=record!==null&&await biometricAvailable(record);
  if(pageLeft||storage)return;
  bioRecord=available?record:null;bioReady=Boolean(available);
 }catch{bioRecord=null;bioReady=false;}
 gate.dataset.biometricCheck='done';
 if(!unlocking&&!storage&&!pageLeft){
  if(bioReady&&mode==='password'&&!passwordChosen&&!bioFailed&&!field.value){mode='biometric';setMessage('本人確認でシフト表を開きます。');}
  else if(!bioReady&&mode==='biometric'){mode='password';setMessage('登録済みのパスフレーズで解除できます。');}
  renderUnlock();
 }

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
 unlocking=true;unlock.disabled=biometric.disabled=choosePassword.disabled=reveal.disabled=field.disabled=true;resetPassword();let vault;
 try{vault=await start();await enterVault(vault);}
 catch{
  if(storage){fail();return;}
  vault?.close();if(pageLeft)return;
  passwordChosen=true;mode=existed?'password':'setup';
  if(kind==='biometric'){
   bioFailed=true;bioReady=false;bioRecord=null;
   setMessage(deviceLabel+'で解除できませんでした。登録済みのパスフレーズで解除できます。',true);
   void refreshBiometric();
  }else setMessage('解除できません。パスフレーズまたは保存状態を確認してください。',true);
  renderUnlock();
 }finally{
  unlocking=false;unlock.disabled=biometric.disabled=choosePassword.disabled=reveal.disabled=field.disabled=false;
  if(!storage&&!pageLeft){renderUnlock();if(!passwordPanel.hidden)field.focus();}
 }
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
window.addEventListener('pagehide',()=>{pageLeft=true;stopDeviceOperations();resetPassword();if(storage){document.body.classList.add('vault-locked');}});
window.addEventListener('pageshow',e=>{if(e.persisted)location.reload();});
