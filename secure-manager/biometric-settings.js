import {readBiometricRecord} from './encrypted-vault.js';
import {biometricAvailable,prepareRegistration,removeRegistration} from './biometric-prf.js';

// Uses the existing settings modal; password and prepared key exist only while
// this particular UI is active. Any modal close/session-end cancels pending work.
export function createBiometricSettings({openDialog,el,button,field,storage,editor}){
 let current=null;
 const cancel=()=>{
  const flow=current;current=null;
  if(flow){flow.controller.abort();flow.prepared?.cancel();if(flow.password)flow.password.value='';}
 };
 editor.addEventListener('close',()=>{if(!editor.open)cancel();});
 editor.addEventListener('cancel',cancel);
 window.addEventListener('pagehide',cancel);
 document.addEventListener('vault-session-end',cancel);
 const stable=()=>!storage.isPending()&&!storage.isFailed();
 const alive=flow=>current===flow&&!flow.controller.signal.aborted&&editor.open&&flow.host.isConnected&&stable();
 async function load(flow,result=''){
  if(!alive(flow))return;
  const host=flow.host;host.replaceChildren(el('p',{class:'hint',role:'status'},'確認中'));
  let record,available;
  try{record=await readBiometricRecord();available=await biometricAvailable(record);}catch{
   if(alive(flow))host.replaceChildren(el('p',{role:'alert',class:'error'},'解除登録を確認できません。'));return;
  }
  if(!alive(flow))return;
  host.replaceChildren();
  const registered=record!==null;
  const status=el('p',{role:'status',class:'device-unlock-status'},result||(registered?(available?'登録済み':'登録情報あり'):'未登録'));host.append(status);
  const showError=text=>{if(alive(flow)){status.textContent=text;status.classList.add('error');}};
  if(!available)host.append(el('p',{class:'hint'},'この端末では本人確認による解除を利用できません。パスフレーズで解除してください。'));
  // Even unsupported browsers must allow a passphrase-authorized local deletion.
  if(!registered&&!available)return;
  const password=el('input',{type:'password',autocomplete:'off',minlength:'12','aria-label':'端末暗号化パスフレーズ'});
  flow.password=password;
  const passField=field('端末暗号化パスフレーズ',password);
  let busy=false;
  const actions=el('div',{class:'actions device-unlock-actions'});
  const run=async(control,task,error)=>{
   if(busy||!alive(flow))return;
   busy=true;control.disabled=true;
   try{await task();}catch{if(alive(flow))showError(error);}finally{busy=false;if(control.isConnected)control.disabled=false;}
  };
  if(registered){
   const remove=button('解除登録を削除',()=>run(remove,async()=>{
    const phrase=password.value;password.value='';
    if(!await storage.assertCurrent()||!alive(flow))return;
    await removeRegistration(phrase,{signal:flow.controller.signal});
    if(alive(flow))await load(flow,'この端末の解除登録を削除しました。');
   },'削除できません。パスフレーズまたは保存状態を確認してください。'));
   actions.append(remove);
   host.append(passField,actions,el('p',{class:'hint'},'端末側のパスキー自体は削除されません。'));
  }else{
   const error='登録できません。パスフレーズでの解除は維持されます。';
   const reset=()=>{
    flow.prepared?.cancel();flow.prepared=null;password.value='';passField.hidden=false;
    prepare.hidden=false;create.hidden=confirm.hidden=stop.hidden=true;password.focus();
   };
   const prepare=button('登録準備',()=>run(prepare,async()=>{
    const phrase=password.value;password.value='';
    if(!await storage.assertCurrent()||!alive(flow))return;
    const prepared=await prepareRegistration(phrase,undefined,{signal:flow.controller.signal});
    if(!alive(flow)){prepared.cancel();return;}
    flow.prepared=prepared;passField.hidden=true;prepare.hidden=true;create.hidden=stop.hidden=false;
    status.classList.remove('error');status.textContent='登録準備完了';create.focus();
   },error),'primary');
   const create=button('パスキーを登録',()=>run(create,async()=>{
    try{
     await flow.prepared.create();
     if(!alive(flow)){flow.prepared?.cancel();return;}
     create.hidden=true;confirm.hidden=false;status.textContent='本人確認して登録を完了してください。';confirm.focus();
    }catch(err){if(alive(flow))reset();throw err;}
   },error),'primary');
   const confirm=button('本人確認して登録完了',()=>run(confirm,async()=>{
    try{
     await flow.prepared.confirm();
     if(alive(flow)){flow.prepared=null;await load(flow,'解除登録済み');}
    }catch(err){if(alive(flow))reset();throw err;}
   },error),'primary');
   const stop=button('中止',()=>{
    if(!alive(flow))return;
    // Cancel immediately, including while an OS request is outstanding.
    // The old async flow cannot proceed or update UI after AbortSignal.
    cancel();void open('登録を中止しました。');
   });
   create.hidden=confirm.hidden=stop.hidden=true;
   actions.append(prepare,create,confirm,stop);host.append(passField,actions);
  }
  password.addEventListener('keydown',event=>{
   if(event.key==='Enter'){event.preventDefault();actions.querySelector('button:not([hidden])')?.click();}
  });
 }
 async function open(result=''){
  cancel();
  if(!stable())return;
  const body=openDialog('端末の本人確認');
  const host=el('div',{class:'device-unlock-panel'});
  body.append(host);const flow={host,controller:new AbortController(),prepared:null,password:null};
  current=flow;await load(flow,result);
 }
 return Object.freeze({open,cancel});
}
