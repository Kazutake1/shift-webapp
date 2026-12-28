// Only a connection check. No shift data, store labels/IDs, refresh tokens,
// Supabase credentials or Firestore writes are handled by this module.
export const pilotCode='pilot-01';
const project='shift-viewer-jp-8ee046';
const configUrl='https://shift-viewer-jp-8ee046.web.app/client-config.json';
export const pilotPublisherId=pilotCode+'.799999@shift.example.invalid';
const authBase='https://identitytoolkit.googleapis.com/v1/accounts:signInWithPassword?key=';
const documentBase='https://firestore.googleapis.com/v1/projects/'+project+'/databases/(default)/documents';
const messages=Object.freeze({
  input:'公開担当のパスワードを入力してください。',
  config:'接続できません。閲覧用サイトの接続設定を確認する必要があります。',
  network:'接続できません。通信状態を確認してください。',
  auth:'接続できません。認証サービスを確認する必要があります。',
  credentials:'接続できません。公開担当のパスワードを確認してください。',
  membership:'接続できません。公開担当の店舗権限を確認する必要があります。',
  cancelled:'接続確認が中断されました。'
});
class PilotConnectionError extends Error{
 constructor(code){super(messages[code]);this.name='PilotConnectionError';this.code=code;}
}
export function pilotConnectionMessage(error){
 return error instanceof PilotConnectionError?messages[error.code]||messages.network:messages.network;
}
const fail=code=>{throw new PilotConnectionError(code);};
async function authFailure(response){
 // Never propagate a raw response, URL, credential, or identifier to the caller.
 if(response.status>=500)return 'network';
 let error;try{error=(await response.json())?.error;}catch{return 'auth';}
 const reason=error?.details?.some?.(d=>d?.reason==='API_KEY_HTTP_REFERRER_BLOCKED'||d?.reason==='API_KEY_SERVICE_BLOCKED'||d?.reason==='API_KEY_INVALID');
 if(reason||error?.message==='API_KEY_INVALID')return 'config';
 if(['INVALID_LOGIN_CREDENTIALS','INVALID_PASSWORD','EMAIL_NOT_FOUND'].includes(error?.message))return 'credentials';
 if(['USER_DISABLED','OPERATION_NOT_ALLOWED'].includes(error?.message))return 'auth';
 return 'auth';
}
export async function verifyPilotPublisher({password,signal,fetchImpl=globalThis.fetch}={}){
 if(signal?.aborted)fail('cancelled');
 if(typeof password!=='string'||password.length<8||password.length>4096)fail('input');
 // Only the authentication call needs the origin for the restricted API key.
 const request=async(url,options,referrerPolicy='no-referrer')=>{try{return await fetchImpl(url,{...options,signal,cache:'no-store',credentials:'omit',redirect:'error',referrerPolicy});}catch{fail(signal?.aborted?'cancelled':'network');}};
 try{
  // Request the public Web configuration from the dedicated Firebase host.
  // Do not store it in source control, and never accept a different project.
  const configResponse=await request(configUrl,{method:'GET'});
  if(!configResponse.ok)fail('config');
  let config;try{config=await configResponse.json();}catch{fail('config');}
  if(config?.projectId!==project||typeof config.apiKey!=='string'||!/^[A-Za-z0-9_-]{20,100}$/.test(config.apiKey)||signal?.aborted)fail(signal?.aborted?'cancelled':'config');
  const auth=await request(authBase+encodeURIComponent(config.apiKey),{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({email:pilotPublisherId,password,returnSecureToken:true})},'strict-origin');
  if(!auth.ok)fail(await authFailure(auth));
  let signedIn;try{signedIn=await auth.json();}catch{fail('auth');}
  const {idToken,localId}=signedIn||{};
  if(typeof idToken!=='string'||!idToken||typeof localId!=='string'||!/^[-_A-Za-z0-9]{1,128}$/.test(localId)||signal?.aborted)fail(signal?.aborted?'cancelled':'auth');
  const path='stores/'+pilotCode+'/members/'+localId;
  const response=await request(documentBase+'/'+path,{method:'GET',headers:{Authorization:'Bearer '+idToken}});
  if(!response.ok)fail(response.status>=500?'network':'membership');
  let member;try{member=await response.json();}catch{fail('membership');}
  const fields=member?.fields;
  if(member?.name!=='projects/'+project+'/databases/(default)/documents/'+path||
    fields?.active?.booleanValue!==true||fields?.role?.stringValue!=='publisher'||
    typeof fields?.validAfter?.integerValue!=='string'||!/^\d+$/.test(fields.validAfter.integerValue)||signal?.aborted)fail(signal?.aborted?'cancelled':'membership');
  // Nothing secret is returned; the token is discarded immediately.
  return true;
 }catch(error){if(error instanceof PilotConnectionError)throw error;fail(signal?.aborted?'cancelled':'network');}
}
