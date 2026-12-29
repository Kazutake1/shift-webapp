// Only encrypted storage owns persistent credentials. No password, raw auth response,
// provider token, or plaintext browser storage is retained.
export const authRecordKey='shift-encrypted-auth-v1';
const string=(v,max)=>typeof v==='string'&&v.length>0&&v.length<=max;
const exact=(v,keys)=>v&&typeof v==='object'&&!Array.isArray(v)&&Object.keys(v).sort().join('|')===keys.sort().join('|');
export function normalizeSession(data){
 const session={user:{id:data?.user?.id,email:data?.user?.email||''},access_token:data?.access_token,refresh_token:data?.refresh_token,expires_at:data?.expires_at||Math.floor(Date.now()/1000)+(data?.expires_in||3600)};
 if(!exact(session,['user','access_token','refresh_token','expires_at'])||!string(session.user.id,100)||typeof session.user.email!=='string'||session.user.email.length>320||!string(session.access_token,16000)||!string(session.refresh_token,16000)||!Number.isSafeInteger(session.expires_at)||session.expires_at<=0)throw Error('AUTH_RESPONSE_INVALID');
 return session;
}
export function validateAuthRecord(record){
 if(!record||!string(record.owner,100))throw Error('AUTH_RECORD_INVALID');
 if(record.phase==='signed-in'){
  if(!exact(record,['owner','phase','session'])||!exact(record.session,['user','access_token','refresh_token','expires_at'])||!exact(record.session.user,['id','email'])||!Number.isSafeInteger(record.session.expires_at)||record.session.expires_at<=0||record.session.user.id!==record.owner)throw Error('AUTH_RECORD_INVALID');
  normalizeSession(record.session);
 }else if(!['refresh-pending','signed-out'].includes(record.phase)||!exact(record,['owner','phase']))throw Error('AUTH_RECORD_INVALID');
 return record;
}
export const parseAuthRecord=text=>text==null?null:validateAuthRecord(JSON.parse(text));
export function createEncryptedAuth(storage){
 const read=()=>parseAuthRecord(storage.getItem(authRecordKey));
 async function current(){if(!await storage.assertCurrent())throw Error('AUTH_STORAGE_CHANGED');return read();}
 async function replace(record){validateAuthRecord(record);storage.setItem(authRecordKey,JSON.stringify(record));if(!await storage.whenIdle())throw Error('AUTH_STORAGE_FAILED');if(!await storage.assertCurrent())throw Error('AUTH_STORAGE_CHANGED');return record;}
 async function save(data){const session=normalizeSession(data);const prior=await current();if(prior&&prior.owner!==session.user.id)throw Error('AUTH_OWNER_CHANGED');await replace({owner:session.user.id,phase:'signed-in',session});return session;}
 async function reserve(previous){const prior=await current();if(prior?.phase!=='signed-in'||prior.owner!==previous.user.id||prior.session.refresh_token!==previous.refresh_token)throw Error('AUTH_REFRESH_CHANGED');await replace({owner:prior.owner,phase:'refresh-pending'});}
 async function complete(data,owner){const next=normalizeSession(data),prior=await current();if(prior?.phase!=='refresh-pending'||prior.owner!==owner||next.user.id!==owner)throw Error('AUTH_REFRESH_CHANGED');await replace({owner,phase:'signed-in',session:next});return next;}
 async function clear(owner){const prior=await current();if(!owner&&!prior)return;if(prior&&owner&&prior.owner!==owner)throw Error('AUTH_OWNER_CHANGED');await replace({owner:prior?.owner||owner,phase:'signed-out'});}
 return {read,current,save,reserve,complete,clear};
}
