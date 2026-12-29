import {APP_MODE} from './supabase-config.js';
const production=APP_MODE==='production';
import {openVault,readRecord,createDurableStorage,memoryStorage} from './encrypted-vault.js';
import {createEncryptedAuth} from './encrypted-auth.js';
import {setSecureSession} from './secure-session.js';
import {migrate,storageKey} from './stores.js';
const el=(tag,text)=>{const e=document.createElement(tag);if(text)e.textContent=text;return e;};
const gate=el('dialog');gate.id='vault-gate';gate.className='vault-gate';gate.addEventListener('cancel',e=>e.preventDefault());
const header=el('h2','端末データの暗号化');const message=el('p',production?'この端末のデータを暗号化して保護します。':'架空データ専用の検証版です。');message.setAttribute('role','status');const field=el('input');field.type='password';field.autocomplete='off';field.minLength=12;field.placeholder=production?'12文字以上のパスフレーズ':'12文字以上の試験用パスフレーズ';field.setAttribute('aria-label',production?'端末暗号化パスフレーズ':'試験用パスフレーズ');const unlock=el('button','解除');unlock.type='button';unlock.className='primary';const reload=el('button','再読み込み');reload.hidden=true;reload.onclick=()=>location.reload();gate.append(header,message,field,unlock,reload);document.body.append(gate);document.body.classList.add('vault-locked');gate.showModal();let storage=null,authStorage=null,ready=false,statusCallback=null;
const inertBefore=new Map();let pendingNotice=null,priorFocus=null;
// Block interaction immediately until the encrypted write is durable; give fast writes
// a short grace period before displaying a disruptive modal.
const blockInteraction=()=>{if(!inertBefore.size&&ready)priorFocus=document.activeElement;for(const child of document.body.children)if(child!==gate&&!inertBefore.has(child)){inertBefore.set(child,child.inert);child.inert=true;}};
const show=()=>{blockInteraction();if(!gate.open)gate.showModal();};
const cancelNotice=()=>{if(pendingNotice!==null){clearTimeout(pendingNotice);pendingNotice=null;}};
const release=()=>{for(const [child,prior] of inertBefore)child.inert=prior;inertBefore.clear();const focus=priorFocus;priorFocus=null;if(focus?.isConnected&&focus!==gate&&focus.getClientRects().length&&document.activeElement===document.body)focus.focus({preventScroll:true});};
show();
const fail=()=>{cancelNotice();ready=false;storage?.close();authStorage?.clear();document.body.classList.add('vault-locked');header.textContent='保存を停止しました';message.textContent='暗号化保存を確認できません。直前に確定したデータを再読み込みしてください。';field.hidden=true;unlock.hidden=true;reload.hidden=false;show();};
const pending=()=>{document.body.classList.add('vault-pending');header.textContent='暗号化して保存中';message.textContent='';field.hidden=true;unlock.hidden=true;reload.hidden=true;blockInteraction();if(!ready||gate.open){show();return;}if(pendingNotice===null)pendingNotice=setTimeout(()=>{pendingNotice=null;if(ready&&storage?.isPending()&&!storage.isFailed())show();},600);};
const committed=()=>{if(ready&&!storage.isFailed()){cancelNotice();if(statusCallback){const callback=statusCallback;statusCallback=null;callback();}if(gate.open)gate.close();release();document.body.classList.remove('vault-locked','vault-pending');}};
const existed=await readRecord().catch(()=>undefined);if(existed===undefined){fail();}else{unlock.textContent=existed?'暗号データを解除':production?'暗号化を開始':'架空データを初期化';}
unlock.onclick=async()=>{if(unlock.disabled||existed===undefined)return;unlock.disabled=true;let vault;
 try{const password=field.value;field.value='';vault=await openVault(password,{createValues:existed?undefined:{[storageKey]:JSON.stringify(migrate())}});storage=createDurableStorage(vault,{onPending:pending,onCommitted:committed,onFailure:fail});authStorage=memoryStorage();setSecureSession({storage,authStorage,encryptedAuth:createEncryptedAuth(storage),deliverStatus(callback){if(storage.isFailed())return;if(storage.isPending())statusCallback=callback;else callback();},lock(){if(storage.isPending()||storage.isFailed())return;document.body.classList.add('vault-locked');storage.close();authStorage.clear();location.reload();}});pending();await import('./app.js');ready=true;if(await storage.whenIdle())committed();else fail();}
 catch{if(storage){fail();return;}vault?.close();message.textContent='解除できません。パスフレーズまたは保存状態を確認してください。';field.hidden=false;unlock.hidden=false;field.focus();}finally{unlock.disabled=false;}};
field.addEventListener('keydown',e=>{if(e.key==='Enter'){e.preventDefault();unlock.click();}});
window.addEventListener('beforeunload',e=>{if(storage?.isPending()){e.preventDefault();e.returnValue='';}});
window.addEventListener('pagehide',()=>{if(storage){document.body.classList.add('vault-locked');}});
window.addEventListener('pageshow',e=>{if(e.persisted)location.reload();});
