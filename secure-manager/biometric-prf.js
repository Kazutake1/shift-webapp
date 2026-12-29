// Local optional passkey-PRF unlock. No network or cloud authorization changes.
import {prepareVaultKey,openVaultWithRawKey,readBiometricRecord,commitBiometricRecord} from './encrypted-vault.js';
const te=new TextEncoder(),td=new TextDecoder(),random=n=>crypto.getRandomValues(new Uint8Array(n));
const bytes=v=>v instanceof ArrayBuffer?new Uint8Array(v):ArrayBuffer.isView(v)?new Uint8Array(v.buffer,v.byteOffset,v.byteLength):(()=>{throw Error('INVALID_BYTES')})();
const eq=(a,b)=>a.length===b.length&&a.every((v,i)=>v===b[i]);
const b64=v=>btoa(String.fromCharCode(...bytes(v))).replace(/\+/g,'-').replace(/\//g,'_').replace(/=+$/,'');
const unb64=(s,min=1,max=2048)=>{if(typeof s!=='string'||!/^[A-Za-z0-9_-]+$/.test(s)||s.length>max*2)throw Error('INVALID_META');const r=Uint8Array.from(atob(s.replace(/-/g,'+').replace(/_/g,'/')),c=>c.charCodeAt(0));if(r.length<min||r.length>max||b64(r)!==s)throw Error('INVALID_META');return r;};
const join=(a,b)=>{const r=new Uint8Array(a.length+b.length);r.set(a);r.set(b,a.length);return r;};
const digest=async b=>new Uint8Array(await crypto.subtle.digest('SHA-256',b));
const FIELDS=['version','rpId','origin','id','spki','vaultSalt','prfInput','iv','wrappedKey'];
const clone=v=>structuredClone(v);
const domain='shift-manager-local-unlock-prf-v1';
function validateRecord(r,env){
 if(!r||Object.keys(r).length!==FIELDS.length||FIELDS.some(k=>!Object.hasOwn(r,k))||r.version!==1||r.rpId!==env.rpId||r.origin!==env.origin)throw Error('INVALID_META');
 unb64(r.id,1,1024);unb64(r.spki,64,256);unb64(r.vaultSalt,16,16);unb64(r.prfInput,32,32);unb64(r.iv,12,12);unb64(r.wrappedKey,48,48);
 return r;
}
function aad(r){return te.encode(JSON.stringify([domain,r.version,r.origin,r.rpId,r.id,r.spki,r.vaultSalt,r.prfInput]));}
async function wrapKey(prf,r){
 const input=await crypto.subtle.importKey('raw',prf,'HKDF',false,['deriveKey']);
 return crypto.subtle.deriveKey({name:'HKDF',hash:'SHA-256',salt:unb64(r.vaultSalt,16,16),info:aad(r)},input,{name:'AES-GCM',length:256},false,['encrypt','decrypt']);
}
function defaultEnv(){if(!globalThis.isSecureContext||!globalThis.PublicKeyCredential||!navigator.credentials?.create||!navigator.credentials?.get)throw Error('UNSUPPORTED');return {credentials:navigator.credentials,origin:location.origin,rpId:location.hostname};}
function validateEnv(e){if(!e||typeof e.origin!=='string'||typeof e.rpId!=='string'||new URL(e.origin).hostname!==e.rpId||!e.credentials?.create||!e.credentials?.get)throw Error('UNSUPPORTED');return e;}
async function clientData(c,challenge,type,env){
 const client=bytes(c.response.clientDataJSON);
 if(!client.length||client.length>4096)throw Error('INVALID_ASSERTION');
 const value=JSON.parse(td.decode(client));
 if(value.type!==type||value.challenge!==b64(challenge)||value.origin!==env.origin||value.crossOrigin===true)throw Error('INVALID_ASSERTION');
 return client;
}
async function authData(raw,env){
 const a=bytes(raw);
 if(a.length<37||!eq(a.subarray(0,32),await digest(te.encode(env.rpId)))||(a[32]&0x05)!==0x05)throw Error('INVALID_ASSERTION'); // UP & UV required
 return a;
}
// Convert strict P-256 DER ECDSA assertion signature to WebCrypto's raw format.
function derToRaw(raw){
 const a=bytes(raw);let i=0;if(a.length<8||a.length>72||a[i++]!==0x30||a[i++]!==a.length-2)throw Error('INVALID_SIGNATURE');
 const out=new Uint8Array(64);
 for(let part=0;part<2;part++){
  if(a[i++]!==2)throw Error('INVALID_SIGNATURE');let len=a[i++];
  if(!len||len>33||i+len>a.length||(a[i]&0x80)||(len>1&&a[i]===0&&!(a[i+1]&0x80)))throw Error('INVALID_SIGNATURE');
  let v=a.subarray(i,i+len);i+=len;if(v[0]===0)v=v.subarray(1);if(!v.length||v.length>32)throw Error('INVALID_SIGNATURE');out.set(v,part*32+32-v.length);
 }
 if(i!==a.length)throw Error('INVALID_SIGNATURE');return out;
}
async function registerCredential(c,challenge,env){
 if(!c||c.type!=='public-key'||(c.authenticatorAttachment&&c.authenticatorAttachment!=='platform')||c.id!==b64(c.rawId))throw Error('INVALID_CREDENTIAL');
 await clientData(c,challenge,'webauthn.create',env);
 await authData(c.response.getAuthenticatorData(),env);
 if(c.response.getPublicKeyAlgorithm()!==-7||c.getClientExtensionResults()?.prf?.enabled!==true)throw Error('UNSUPPORTED_PRF');
 const id=c.id,spki=b64(c.response.getPublicKey());unb64(id,1,1024);unb64(spki,64,256);
 await crypto.subtle.importKey('spki',unb64(spki,64,256),{name:'ECDSA',namedCurve:'P-256'},false,['verify']);
 return {id,spki};
}
// No assertions or PRF result leave this application. The local proof additionally
// verifies the stored public key, exact origin/RP, challenge, UP and UV flag.
async function assertion(c,challenge,record,env){
 let prf;
 try{
  if(!c||c.type!=='public-key'||c.id!==record.id||b64(c.rawId)!==record.id)throw Error('INVALID_ASSERTION');
  const client=await clientData(c,challenge,'webauthn.get',env);
  const auth=await authData(c.response.authenticatorData,env);
  const key=await crypto.subtle.importKey('spki',unb64(record.spki,64,256),{name:'ECDSA',namedCurve:'P-256'},false,['verify']);
  if(!await crypto.subtle.verify({name:'ECDSA',hash:'SHA-256'},key,derToRaw(c.response.signature),join(auth,await digest(client))))throw Error('INVALID_SIGNATURE');
  const returned=c.getClientExtensionResults()?.prf?.results?.first;if(!returned)throw Error('UNSUPPORTED_PRF');
  const view=bytes(returned);if(view.length!==32)throw Error('UNSUPPORTED_PRF');prf=new Uint8Array(view);view.fill(0);
  return prf;
 }catch(err){prf?.fill(0);throw err;}
}
function assertionRequest(record,env,signal){
 const challenge=random(32);
 // Invoked directly in the click handler, with no prior asynchronous work.
 const pending=env.credentials.get({publicKey:{challenge,rpId:env.rpId,allowCredentials:[{type:'public-key',id:unb64(record.id,1,1024)}],userVerification:'required',timeout:60000,extensions:{prf:{eval:{first:unb64(record.prfInput,32,32)}}}},signal});
 return {challenge,pending};
}
export async function biometricAvailable(record=null){
 try{
  const env=validateEnv(defaultEnv());
  if(record!==null)validateRecord(clone(record),env);
  if(typeof PublicKeyCredential.isUserVerifyingPlatformAuthenticatorAvailable!=='function')return false;
  return await PublicKeyCredential.isUserVerifyingPlatformAuthenticatorAvailable()===true;
 }catch{return false;}
}
export async function prepareRegistration(password,env=defaultEnv(),{ttl=120000,signal}={}){
 validateEnv(env);if(signal?.aborted)throw Error('CANCELLED');const prepared=await prepareVaultKey(password);let previous;
 try{previous=await readBiometricRecord();if(signal?.aborted)throw Error('CANCELLED');}catch(err){prepared.raw.fill(0);throw err;}
 // Never replace an existing valid or damaged registration implicitly.
 if(previous!==null){prepared.raw.fill(0);throw Error('ALREADY_REGISTERED');}
 let state='prepared',credential=null,raw=prepared.raw;
 const ctl=new AbortController(),deadline=Date.now()+ttl;
 const cancel=()=>{state='closed';clearTimeout(timer);signal?.removeEventListener('abort',cancel);ctl.abort();raw?.fill(0);raw=null;};
 const timer=setTimeout(cancel,ttl);
 signal?.addEventListener('abort',cancel,{once:true});if(signal?.aborted){cancel();throw Error('CANCELLED');}
 const requireState=s=>{if(state!==s||!raw||ctl.signal.aborted||Date.now()>=deadline){cancel();throw Error('REGISTRATION_EXPIRED');}};
 return Object.freeze({
  cancel,
  async create(){
   requireState('prepared');state='creating';const challenge=random(32);
   try{
    const c=await env.credentials.create({publicKey:{challenge,rp:{id:env.rpId,name:'シフト表'},user:{id:random(32),name:'device-unlock',displayName:'端末データ解除'},pubKeyCredParams:[{type:'public-key',alg:-7}],authenticatorSelection:{authenticatorAttachment:'platform',residentKey:'required',userVerification:'required'},attestation:'none',timeout:60000,extensions:{prf:{}}},signal:ctl.signal});
    requireState('creating');credential=await registerCredential(c,challenge,env);requireState('creating');state='created';
   }catch(err){cancel();throw err;}
  },
  async confirm({abort=false}={}){
   requireState('created');state='confirming';let prf,check;
   try{
    const r={version:1,rpId:env.rpId,origin:env.origin,...credential,vaultSalt:b64(prepared.active.salt),prfInput:b64(random(32)),iv:b64(random(12))};
    const req=assertionRequest(r,env,ctl.signal);const c=await req.pending;requireState('confirming');prf=await assertion(c,req.challenge,r,env);requireState('confirming');
    const key=await wrapKey(prf,r),iv=unb64(r.iv,12,12);
    r.wrappedKey=b64(await crypto.subtle.encrypt({name:'AES-GCM',iv,additionalData:aad(r)},key,raw));
    validateRecord(r,env);
    check=new Uint8Array(await crypto.subtle.decrypt({name:'AES-GCM',iv,additionalData:aad(r)},key,unb64(r.wrappedKey,48,48)));
    if(!eq(check,raw))throw Error('WRAP_CHECK_FAILED');requireState('confirming');
    await commitBiometricRecord(r,prepared.active,previous,{abort,signal:ctl.signal});
    return true;
   }finally{check?.fill(0);prf?.fill(0);cancel();}
  }
 });
}
export async function unlockWithBiometric(record,env=defaultEnv(),signal){
 validateEnv(env);const r=validateRecord(clone(record),env);let prf,raw,vault;
 const current=async()=>JSON.stringify(await readBiometricRecord())===JSON.stringify(r);
 try{
  const req=assertionRequest(r,env,signal),c=await req.pending;if(signal?.aborted)throw Error('CANCELLED');
  prf=await assertion(c,req.challenge,r,env);if(signal?.aborted||!await current())throw Error('REGISTRATION_CHANGED');
  const key=await wrapKey(prf,r);raw=new Uint8Array(await crypto.subtle.decrypt({name:'AES-GCM',iv:unb64(r.iv,12,12),additionalData:aad(r)},key,unb64(r.wrappedKey,48,48)));
  if(signal?.aborted||!await current())throw Error('REGISTRATION_CHANGED');
  vault=await openVaultWithRawKey(raw,unb64(r.vaultSalt,16,16));
  if(signal?.aborted||!await current()||!await vault.assertCurrent()||!await current()||signal?.aborted)throw Error('REGISTRATION_CHANGED');
  return vault;
 }catch(err){vault?.close();throw err;}finally{raw?.fill(0);prf?.fill(0);}
}
export async function removeRegistration(password,{abort=false,signal}={}){
 if(signal?.aborted)throw Error('CANCELLED');const prepared=await prepareVaultKey(password);
 try{
  const previous=await readBiometricRecord();
  if(signal?.aborted)throw Error('CANCELLED');if(previous===null)return false;
  await commitBiometricRecord(null,prepared.active,previous,{abort,signal});return true;
 }finally{prepared.raw.fill(0);}
}
