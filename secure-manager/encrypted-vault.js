// Isolated candidate: no cloud data or production credentials. Native Web Crypto only.
import {storageKey,validateRoot} from './stores.js';
import {authRecordKey,parseAuthRecord} from './encrypted-auth.js';
import {journalKey,parseJournal,afterRootChange} from './sync-journal.js';
const DB='shift-manager-encrypted-candidate-v1',STORE='records';
const FORMAT='shift-manager-encrypted-candidate-v1',ITERATIONS=600000;
const enc=new TextEncoder(),dec=new TextDecoder('utf-8',{fatal:true});
const copy=v=>structuredClone(v);
const req=r=>new Promise((resolve,reject)=>{r.onsuccess=()=>resolve(r.result);r.onerror=()=>reject(r.error||Error('READ_FAILED'));});
const done=tx=>new Promise((resolve,reject)=>{tx.oncomplete=resolve;tx.onabort=()=>reject(tx.error||Error('TRANSACTION_ABORTED'));tx.onerror=()=>reject(tx.error||Error('TRANSACTION_FAILED'));});
const random=n=>crypto.getRandomValues(new Uint8Array(n));
function openDb(){return new Promise((resolve,reject)=>{const r=indexedDB.open(DB,1);r.onupgradeneeded=()=>r.result.createObjectStore(STORE);r.onerror=()=>reject(r.error);r.onblocked=()=>reject(Error('DATABASE_BLOCKED'));r.onsuccess=()=>resolve(r.result);});}
async function derive(password,salt){if(typeof password!=='string'||password.length<12)throw Error('パスフレーズは12文字以上です。');const material=await crypto.subtle.importKey('raw',enc.encode(password),'PBKDF2',false,['deriveKey']);return crypto.subtle.deriveKey({name:'PBKDF2',hash:'SHA-256',salt,iterations:ITERATIONS},material,{name:'AES-GCM',length:256},false,['encrypt','decrypt']);}
function checkRecord(row){if(row?.format!==FORMAT||!Number.isSafeInteger(row.revision)||row.revision<1||!(row.salt instanceof Uint8Array)||row.salt.length!==16||!(row.iv instanceof Uint8Array)||row.iv.length!==12||!(row.ciphertext instanceof ArrayBuffer)||row.ciphertext.byteLength<16)throw Error('INVALID_ENVELOPE');}
function validateValues(v){if(!v||typeof v!=='object'||Array.isArray(v)||Object.keys(v).some(k=>![storageKey,'shift-last-backup',journalKey,authRecordKey].includes(k))||typeof v[storageKey]!=='string')throw Error('INVALID_VALUES');validateRoot(JSON.parse(v[storageKey]));if(v['shift-last-backup']!==undefined&&(typeof v['shift-last-backup']!=='string'||Number.isNaN(Date.parse(v['shift-last-backup']))))throw Error('INVALID_BACKUP_DATE');if(v[journalKey]!==undefined)parseJournal(v[journalKey]);if(v[authRecordKey]!==undefined){const auth=parseAuthRecord(v[authRecordKey]);const j=parseJournal(v[journalKey]);if(j&&auth.owner!==j.owner)throw Error('AUTH_OWNER_MISMATCH');}return v;}
async function seal(values,key,salt,revision){validateValues(values);const iv=random(12),ciphertext=await crypto.subtle.encrypt({name:'AES-GCM',iv,additionalData:enc.encode(`${FORMAT}:${revision}`)},key,enc.encode(JSON.stringify(values)));return {format:FORMAT,revision,salt:copy(salt),iv,ciphertext};}
async function unseal(row,key){checkRecord(row);const clear=await crypto.subtle.decrypt({name:'AES-GCM',iv:row.iv,additionalData:enc.encode(`${FORMAT}:${row.revision}`)},key,row.ciphertext);return validateValues(JSON.parse(dec.decode(clear)));}
export async function readRecord(which='active'){const db=await openDb();try{return (await req(db.transaction(STORE,'readonly').objectStore(STORE).get(which)))??null;}finally{db.close();}}
const bytesEqual=(a,b)=>{const x=new Uint8Array(a),y=new Uint8Array(b);return x.length===y.length&&x.every((v,i)=>v===y[i]);};
const sameRecord=(a,b)=>!a&&!b||Boolean(a&&b&&a.format===b.format&&a.revision===b.revision&&bytesEqual(a.salt,b.salt)&&bytesEqual(a.iv,b.iv)&&bytesEqual(a.ciphertext,b.ciphertext));
async function commitRecord(record,expected,{abort=false,previousRecord=null}={}){const db=await openDb();try{const tx=db.transaction(STORE,'readwrite'),settled=done(tx),os=tx.objectStore(STORE);settled.catch(()=>{});const current=await req(os.get('active'));if(!sameRecord(current,expected)){tx.abort();await settled.catch(()=>{});throw Error('REVISION_CONFLICT');}if(current)os.put(previousRecord||current,'previous');os.put(record,'active');if(abort)tx.abort();await settled;return record.revision;}finally{db.close();}}
export async function openVault(password,{createValues}={}){
 const old=await readRecord();let salt,key,revision,values,baselineRecord=old;
 if(old){checkRecord(old);salt=old.salt;key=await derive(password,salt);values=await unseal(old,key);revision=old.revision;}
 else{if(!createValues)throw Error('NO_VAULT');salt=random(16);key=await derive(password,salt);values=validateValues(copy(createValues));const envelope=await seal(values,key,salt,1);revision=await commitRecord(envelope,null);baselineRecord=envelope;}
 return makeVaultHandle(key,salt,revision,values,baselineRecord);
}
function makeVaultHandle(key,salt,revision,values,baselineRecord){
 let alive=true;
 return {get values(){if(!alive)throw Error('LOCKED');return copy(values);},get revision(){return revision;},async save(next,options){if(!alive)throw Error('LOCKED');const snapshot=validateValues(copy(next));const expected=revision,record=await seal(snapshot,key,salt,expected+1);if(!alive)throw Error('LOCKED');const previousValues=copy(values);const auth=parseAuthRecord(previousValues[authRecordKey]);let previousRecord=null;if(auth){previousValues[authRecordKey]=JSON.stringify({owner:auth.owner,phase:'signed-out'});previousRecord=await seal(previousValues,key,salt,expected);}if(!alive)throw Error('LOCKED');const result=await commitRecord(record,baselineRecord,{...options,previousRecord});revision=result;baselineRecord=record;values=snapshot;return result;},async assertCurrent(){return alive&&sameRecord(await readRecord(),baselineRecord);},close(){alive=false;key=null;values=null;}};
}
// Compatibility bridge for synchronous UI state transitions. All persistent writes are
// queued to encrypted IndexedDB; user interaction stays blocked until a durable commit.
export function createDurableStorage(vault,{onPending=()=>{},onCommitted=()=>{},onFailure=()=>{}}={}){
 let values=vault.values,tail=Promise.resolve(),pending=0,failed=false,blockNextRoot=false;
 const stage=next=>{
  if(failed)throw Error('SAVE_STOPPED');validateValues(next);values=copy(next);const snapshot=copy(values);pending++;try{onPending();}catch{failed=true;pending--;try{onFailure();}catch{}throw Error('SAVE_STOPPED');}
  tail=tail.then(async()=>{if(failed)return;await vault.save(snapshot);}).catch(()=>{failed=true;try{onFailure();}catch{}}).finally(()=>{pending--;if(!failed&&pending===0){try{onCommitted();}catch{failed=true;try{onFailure();}catch{}}}});
 };
 return {getItem:k=>Object.hasOwn(values,k)?values[k]:null,setItem(k,v){if(![storageKey,'shift-last-backup',journalKey,authRecordKey].includes(k))throw Error('UNKNOWN_KEY');if(failed)throw Error('SAVE_STOPPED');v=String(v);if(values[k]===v&&!(k===storageKey&&blockNextRoot))return;const next={...values,[k]:v};if(k===storageKey){if(next[journalKey]!==undefined){const j=parseJournal(next[journalKey]);if(blockNextRoot){if(j.phase==='inflight')throw Error('SYNC_UNCERTAIN');next[journalKey]=JSON.stringify({owner:j.owner,revision:j.revision,baseDigest:j.baseDigest,phase:'blocked'});}else next[journalKey]=afterRootChange(values[storageKey],v,next[journalKey]);}blockNextRoot=false;}stage(next);},removeItem(){throw Error('NO_DELETE_IN_CANDIDATE');},blockBeforeRestore(){const j=parseJournal(values[journalKey]);if(failed||j?.phase==='inflight')return false;blockNextRoot=Boolean(j);return true;},cancelRestoreBlock(){blockNextRoot=false;},commitRemote(raw,journal){if(failed||pending||blockNextRoot)throw Error('STORE_BUSY');validateValues({...values,[storageKey]:raw,[journalKey]:JSON.stringify(journal)});stage({...values,[storageKey]:raw,[journalKey]:JSON.stringify(journal)});},isPending:()=>pending>0,isFailed:()=>failed,async whenIdle(){while(pending)await tail;return !failed;},async assertCurrent(){if(!await this.whenIdle())return false;try{if(await vault.assertCurrent())return true;}catch{}failed=true;try{onFailure();}catch{}return false;},close(){failed=true;values={};vault.close();}};
}
export function memoryStorage(){const values=new Map();return {getItem:k=>values.get(k)??null,setItem:(k,v)=>values.set(k,String(v)),removeItem:k=>values.delete(k),clear:()=>values.clear()};}
export const vaultDatabaseName=DB;

// Device unlock: additive PRF-wrapped credential metadata only. The existing password format, KDF parameters,
// encrypted active/previous envelopes and normal openVault path remain unchanged.
const BIO='device-unlock-prf-v1';
export async function prepareVaultKey(password){
 const old=await readRecord();checkRecord(old);
 if(typeof password!=='string'||password.length<12)throw Error('INVALID_PASSPHRASE');
 const p=enc.encode(password);let raw;
 try{
  const material=await crypto.subtle.importKey('raw',p,'PBKDF2',false,['deriveBits']);
  raw=new Uint8Array(await crypto.subtle.deriveBits({name:'PBKDF2',hash:'SHA-256',salt:old.salt,iterations:ITERATIONS},material,256));
  const key=await crypto.subtle.importKey('raw',raw,'AES-GCM',false,['decrypt']);
  await unseal(old,key);
  if(!sameRecord(await readRecord(),old))throw Error('REVISION_CONFLICT');
  return {raw,active:old};
 }catch(err){raw?.fill(0);throw err;}finally{p.fill(0);}
}
export async function openVaultWithRawKey(raw,salt){
 const old=await readRecord();checkRecord(old);
 if(!(raw instanceof Uint8Array)||raw.length!==32||!bytesEqual(old.salt,salt))throw Error('VAULT_MISMATCH');
 const key=await crypto.subtle.importKey('raw',raw,'AES-GCM',false,['encrypt','decrypt']);
 const values=await unseal(old,key);
 if(!sameRecord(await readRecord(),old))throw Error('REVISION_CONFLICT');
 return makeVaultHandle(key,old.salt,old.revision,values,old);
}
export const readBiometricRecord=()=>readRecord(BIO);
// For malformed metadata, a passphrase-confirmed deletion may remove only
// the malformed auxiliary record; it must never delete a valid replacement.
const bioFields=['version','rpId','origin','id','spki','vaultSalt','prfInput','iv','wrappedKey'];
function bioStamp(v){
 if(v===null)return 'null';
 if(!v||typeof v!=='object'||Array.isArray(v)||Object.keys(v).length!==bioFields.length||
   bioFields.some(k=>!Object.hasOwn(v,k))||v.version!==1||
   bioFields.slice(1).some(k=>typeof v[k]!=='string'||v[k].length>2048))return 'invalid';
 return JSON.stringify(bioFields.map(k=>v[k]));
}
export async function commitBiometricRecord(next,expectedActive,expectedBio,{abort=false,signal}={}){
 if(signal?.aborted)throw Error('CANCELLED');
 const db=await openDb();
 try{
  const tx=db.transaction(STORE,'readwrite'),settled=done(tx),os=tx.objectStore(STORE);
  settled.catch(()=>{});
  const cancel=()=>{try{tx.abort();}catch{}};
  signal?.addEventListener('abort',cancel,{once:true});
  settled.then(()=>signal?.removeEventListener('abort',cancel),()=>signal?.removeEventListener('abort',cancel));
  if(signal?.aborted)cancel();
  const active=await req(os.get('active')),previous=(await req(os.get(BIO)))??null;
  if(!sameRecord(active,expectedActive)||bioStamp(previous)!==bioStamp(expectedBio)){tx.abort();await settled.catch(()=>{});throw Error('REVISION_CONFLICT');}
  if(next===null)os.delete(BIO);else os.put(next,BIO);
  if(abort)tx.abort();
  await settled;
 }finally{db.close();}
}
