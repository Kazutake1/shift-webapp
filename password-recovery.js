import {SUPABASE_URL,SUPABASE_PUBLISHABLE_KEY} from './supabase-config.js';

const REDIRECT_URL='https://kazutake1.github.io/shift-webapp/';
const LINK_ERROR='再設定リンクが無効か期限切れです。再設定メールを送り直してください。';
const CONNECTION_ERROR='通信できません。接続を確認して、もう一度お試しください。';
const headers=token=>({apikey:SUPABASE_PUBLISHABLE_KEY,...(token?{Authorization:'Bearer '+token}:{})});

export async function requestPasswordReset(email,fetchImpl=globalThis.fetch){
 const response=await fetchImpl(SUPABASE_URL+'/auth/v1/recover?redirect_to='+encodeURIComponent(REDIRECT_URL),{
  method:'POST',headers:{...headers(),'Content-Type':'application/json'},body:JSON.stringify({email})
 }).catch(()=>null);
 if(!response)throw Error(CONNECTION_ERROR);
 if(response.status===429)throw Error('送信回数の上限に達しました。時間をおいてから再度お試しください。');
 if(!response.ok)throw Error('再設定メールを送信できませんでした。時間をおいて再度お試しください。');
 return true;
}

// Authentication URL fragments, including malformed ones, must never boot the normal app.
const AUTH_URL_KEYS=['type','access_token','refresh_token','token_type','expires_at','expires_in','error','error_code','error_description','provider_token','provider_refresh_token','code'];
const hasAuthParams=params=>AUTH_URL_KEYS.some(key=>params.has(key));
export function recoveryFromHash(hash){
 const params=new URLSearchParams(hash.replace(/^#/,''));
 if(!hasAuthParams(params))return null;
 const token=params.get('access_token');
 return {token:params.getAll('type').length===1&&params.get('type')==='recovery'&&params.getAll('access_token').length===1&&!params.has('error')&&!params.has('error_code')&&!params.has('error_description')&&token?token:null};
}
export function recoveryFromLocation(hash,search=''){
 // This app uses only the implicit flow. Reject authentication query parameters,
 // including a PKCE code or an accidentally disclosed URL query token.
 if(hasAuthParams(new URLSearchParams(search)))return {token:null};
 return recoveryFromHash(hash);
}

export async function verifyRecovery(token,fetchImpl=globalThis.fetch){
 if(!token)throw Error(LINK_ERROR);
 const response=await fetchImpl(SUPABASE_URL+'/auth/v1/user',{headers:headers(token),cache:'no-store'}).catch(()=>null);
 if(!response)throw Error(CONNECTION_ERROR);
 if(!response.ok)throw Error(response.status===401||response.status===403?LINK_ERROR:CONNECTION_ERROR);
 const user=await response.json().catch(()=>null);
 if(!user?.id)throw Error(LINK_ERROR);
 const membership=await fetchImpl(SUPABASE_URL+'/rest/v1/shift_app_admins?select=user_id&user_id=eq.'+encodeURIComponent(user.id)+'&limit=1',{
  headers:headers(token),cache:'no-store'
 }).catch(()=>null);
 if(!membership||!membership.ok)throw Error('管理者アカウントを確認できません。通信状況を確認してください。');
 const rows=await membership.json().catch(()=>null);
 if(!Array.isArray(rows)||!rows.some(row=>row?.user_id===user.id))throw Error('このアカウントはシフト表の管理者ではありません。');
 return user;
}

export async function updateRecoveryPassword(token,password,fetchImpl=globalThis.fetch){
 if(!token)throw Error(LINK_ERROR);
 if(password.length<8)throw Error('パスワードは8文字以上にしてください。');
 const response=await fetchImpl(SUPABASE_URL+'/auth/v1/user',{
  method:'PUT',headers:{...headers(token),'Content-Type':'application/json'},body:JSON.stringify({password}),cache:'no-store'
 }).catch(()=>null);
 if(!response)throw Error(CONNECTION_ERROR);
 if(response.status===401||response.status===403)throw Error(LINK_ERROR);
 if(response.status===429)throw Error('時間をおいて再度お試しください。');
 if(!response.ok){
  const data=await response.json().catch(()=>null);
  if(data?.error_code==='same_password'||data?.code==='same_password')throw Error('以前とは異なるパスワードを設定してください。');
  if(data?.error_code==='weak_password'||data?.code==='weak_password')throw Error('より安全なパスワードに変更してください。');
  throw Error('パスワードを再設定できませんでした。新しいメールで再度お試しください。');
 }
 return true;
}

export async function showPasswordRecovery(recovery){
 const dialog=document.createElement('dialog');
 dialog.setAttribute('aria-labelledby','recovery-title');
 document.body.replaceChildren(dialog);
 const node=(tag,text='')=>{const e=document.createElement(tag);e.textContent=text;return e;};
 const title=node('h2','パスワード再設定');title.id='recovery-title';
 const status=node('p','確認中…');status.setAttribute('role','status');
 const actions=node('div');actions.className='actions';
 const back=node('button','シフト表に戻る');back.type='button';
 back.onclick=()=>{history.replaceState(null,'',location.pathname+'#settings');location.reload();};
 actions.append(back);
 dialog.append(title,status,actions);dialog.addEventListener('cancel',event=>{event.preventDefault();});
 dialog.showModal();
 let token=recovery.token;
 recovery.token=null;
 if(window.top!==window.self){token=null;status.textContent='別の画面からは再設定できません。メールのリンクをSafariなどで開いてください。';return;}
 window.addEventListener('pagehide',()=>{token=null;for(const input of dialog.querySelectorAll('input[type=password]'))input.value='';},{once:true});
 window.addEventListener('pageshow',event=>{if(event.persisted)location.reload();});
 let user;
 try{user=await verifyRecovery(token);}catch(error){token=null;status.textContent=error.message;return;}
 status.textContent=user.email?'対象：'+user.email:'管理者アカウント';
 const form=node('form');
 const field=label=>{
  const wrapper=node('label',label);wrapper.className='field';
  const input=node('input');input.type='password';input.required=true;input.minLength=8;input.autocomplete='new-password';
  wrapper.append(input);form.append(wrapper);return input;
 };
 const password=field('新しいパスワード（8文字以上）'),confirmation=field('新しいパスワード（確認）');
 const error=node('p');error.className='error';error.setAttribute('role','alert');form.append(error);
 const submit=node('button','再設定する');submit.type='submit';submit.className='primary';
 actions.prepend(submit);submit.setAttribute('form','recovery-form');form.id='recovery-form';dialog.insertBefore(form,actions);
 form.onsubmit=async event=>{
  event.preventDefault();
  if(submit.disabled)return;
  if(password.value!==confirmation.value){error.textContent='パスワードが一致していません。';return;}
  const next=password.value;password.value='';confirmation.value='';
  submit.disabled=true;back.disabled=true;error.textContent='';status.textContent='再設定中…';
  try{
   await updateRecoveryPassword(token,next);
   token=null;form.remove();submit.remove();
   status.textContent='パスワードを再設定しました。新しいパスワードでログインしてください。';
  }catch(e){error.textContent=e.message;status.textContent=user.email?'対象：'+user.email:'管理者アカウント';submit.disabled=false;}
  finally{back.disabled=false;}
 };
}
