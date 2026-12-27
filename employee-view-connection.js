// Only a connection check. No shift data, store labels/IDs, refresh tokens,
// Supabase credentials or Firestore writes are handled by this module.
export const pilotCode='pilot-01';
const project='shift-viewer-jp-8ee046';
const apiKey='AIzaSyDLvbSTVXdRjpFiy84rwOtkb_zR6GLSpss'; // Public Firebase Web configuration.
export const pilotPublisherId=pilotCode+'.799999@shift.example.invalid';
const authUrl='https://identitytoolkit.googleapis.com/v1/accounts:signInWithPassword?key='+apiKey;
const documentBase='https://firestore.googleapis.com/v1/projects/'+project+'/databases/(default)/documents';
const errorText='接続できません。公開担当のパスワードと店舗権限を確認してください。';
export async function verifyPilotPublisher({password,signal,fetchImpl=globalThis.fetch}={}){
 if(typeof password!=='string'||password.length<8||password.length>4096||signal?.aborted)throw Error(errorText);
 const request=(url,options)=>fetchImpl(url,{...options,signal,cache:'no-store',credentials:'omit',redirect:'error',referrerPolicy:'no-referrer'});
 try{
  const auth=await request(authUrl,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({email:pilotPublisherId,password,returnSecureToken:true})});
  if(!auth.ok)throw Error();
  const {idToken,localId}=await auth.json();
  if(typeof idToken!=='string'||!idToken||typeof localId!=='string'||!/^[-_A-Za-z0-9]{1,128}$/.test(localId)||signal?.aborted)throw Error();
  const path='stores/'+pilotCode+'/members/'+localId;
  const response=await request(documentBase+'/'+path,{method:'GET',headers:{Authorization:'Bearer '+idToken}});
  if(!response.ok)throw Error();
  const member=await response.json(),fields=member.fields;
  if(member.name!=='projects/'+project+'/databases/(default)/documents/'+path||
    fields?.active?.booleanValue!==true||fields?.role?.stringValue!=='publisher'||
    typeof fields?.validAfter?.integerValue!=='string'||!/^\d+$/.test(fields.validAfter.integerValue)||signal?.aborted)throw Error();
  // Nothing secret is returned; the token is discarded immediately.
  return true;
 }catch{throw Error(errorText);}
}
