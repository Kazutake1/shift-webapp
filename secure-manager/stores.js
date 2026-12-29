import {addDays,monday,emptyWeek,initialState} from './model.js';
export const storageKey='shift-ipad-stores-v2';
export const MAX_BACKUP_PLAIN_BYTES=10000000;
export const STORAGE_WARNING_BYTES=4000000;
export const utf8Bytes=value=>new TextEncoder().encode(value).byteLength;
const check=(ok)=>{if(!ok)throw Error('データの形式を確認できません。対応するバックアップを選んでください。');};
const str=(v,max=100)=>typeof v==='string'&&v.length<=max;
const date=v=>str(v,10)&&/^\d{4}-\d{2}-\d{2}$/.test(v)&&addDays(v,0)===v;
const person=v=>v&&str(v.employeeId)&&str(v.name,20)&&v.name.trim();
const validShift=shift=>shift===null||person(shift)&&Number.isInteger(shift.start)&&Number.isInteger(shift.end)&&shift.start>=360&&shift.end<=1800&&shift.end>shift.start;
const validExtra=e=>e===null||e?.type==='training'&&person(e)&&((e.start===undefined&&e.end===undefined)||(Number.isInteger(e.start)&&Number.isInteger(e.end)&&e.start>=360&&e.end<=1800&&e.end>e.start))||e?.type==='task'&&str(e.text,40)&&((e.start===undefined&&e.end===undefined)||(Number.isInteger(e.start)&&Number.isInteger(e.end)&&e.start>=360&&e.end<=1800&&e.end>e.start));
function validateWeekConfirmation(confirmation){
 check(confirmation&&str(confirmation.confirmedAt,40)&&!Number.isNaN(Date.parse(confirmation.confirmedAt)));
 check(confirmation.snapshot&&Array.isArray(confirmation.snapshot.days)&&confirmation.snapshot.days.length===7);
 for(const day of confirmation.snapshot.days){
  check(day&&str(day.notes,180)&&Array.isArray(day.shifts)&&day.shifts.length===3&&Array.isArray(day.extras)&&day.extras.length===5);
  for(const row of day.shifts)check(Array.isArray(row)&&row.length===5&&row.every(validShift));
  check(day.extras.every(validExtra));
 }
 // Legacy backups may contain an audit trail; accept it without generating new entries.
 check(confirmation.changes===undefined||Array.isArray(confirmation.changes));
 for(const item of confirmation.changes||[]){
  check(item&&str(item.at,40)&&!Number.isNaN(Date.parse(item.at))&&Number.isInteger(item.day)&&item.day>=0&&item.day<7);
  if(item.kind==='shift')check(Number.isInteger(item.row)&&item.row>=0&&item.row<3&&Number.isInteger(item.band)&&item.band>=0&&item.band<5&&validShift(item.before)&&validShift(item.after));
  else if(item.kind==='extra')check(Number.isInteger(item.band)&&item.band>=0&&item.band<5&&validExtra(item.before)&&validExtra(item.after));
  else if(item.kind==='notes')check(str(item.before,180)&&str(item.after,180));
  else check(false);
 }
}
function validateHighlightAcknowledgement(week){
 const value=week.highlightAcknowledgement;
 check(value&&week.confirmation&&value.confirmedAt===week.confirmation.confirmedAt&&Array.isArray(value.cells)&&value.cells.length>0&&value.cells.length<=140);
 const keys=new Set();
 for(const cell of value.cells){
  check(cell&&Number.isInteger(cell.day)&&cell.day>=0&&cell.day<7&&Number.isInteger(cell.band)&&cell.band>=0&&cell.band<5);
  if(cell.kind==='shift')check(Number.isInteger(cell.row)&&cell.row>=0&&cell.row<3&&validShift(cell.value));
  else check(cell.kind==='extra'&&cell.row===undefined&&validExtra(cell.value));
  const key=JSON.stringify([cell.day,cell.kind,cell.row??null,cell.band]);
  check(!keys.has(key));keys.add(key);
 }
}
export function validateRoot(root){
 check(root?.version===2&&Array.isArray(root.stores)&&root.stores.length>0);
 check(root.birthdayAcknowledgements===undefined||Array.isArray(root.birthdayAcknowledgements)&&root.birthdayAcknowledgements.every(k=>str(k,500)));
 check(root.birthdayGiftDelivered===undefined||Array.isArray(root.birthdayGiftDelivered)&&root.birthdayGiftDelivered.every(k=>str(k,500)));
 check(root.birthdayGiftDeliveryStores===undefined||root.birthdayGiftDeliveryStores&&typeof root.birthdayGiftDeliveryStores==='object'&&!Array.isArray(root.birthdayGiftDeliveryStores)&&Object.entries(root.birthdayGiftDeliveryStores).every(([key,value])=>str(key,500)&&value&&str(value.storeId)&&value.storeId&&str(value.storeName,40)));
 const ids=new Set();
 for(const s of root.stores){
  check(s&&str(s.id)&&s.id&&!ids.has(s.id));ids.add(s.id);
  check(str(s.store,40)&&Array.isArray(s.employees)&&Array.isArray(s.fixed)&&s.fixed.length===5);
  const employeeIds=new Set(),sharedIds=new Set();
  for(const e of s.employees){check(e&&str(e.id)&&e.id&&!employeeIds.has(e.id)&&str(e.name,20)&&e.name.trim()&&typeof e.hidden==='boolean');check(e.sharedId===undefined||str(e.sharedId)&&e.sharedId&&!sharedIds.has(e.sharedId));check(e.shiftName===undefined||str(e.shiftName,20)&&e.shiftName.trim());check(e.employeeNumber===undefined||str(e.employeeNumber,40));for(const key of ['hireDate','birthDate','retirementDate'])check(e[key]===undefined||e[key]===''||date(e[key]));employeeIds.add(e.id);if(e.sharedId)sharedIds.add(e.sharedId);}
  for(const f of s.fixed)check(typeof f==='string'?str(f,40):f&&str(f.text,40)&&Array.isArray(f.days)&&f.days.every(d=>Number.isInteger(d)&&d>=0&&d<=6)&&((f.start===undefined&&f.end===undefined)||(Number.isInteger(f.start)&&Number.isInteger(f.end)&&f.start>=360&&f.end<=1800&&f.end>f.start)));
  check(date(s.current)&&monday(s.current)===s.current&&s.weeks&&typeof s.weeks==='object'&&!Array.isArray(s.weeks)&&Object.hasOwn(s.weeks,s.current));
  for(const [key,w] of Object.entries(s.weeks)){
   check(date(key)&&monday(key)===key&&w?.start===key&&Array.isArray(w.days)&&w.days.length===7);
   if(w.confirmation!==undefined)validateWeekConfirmation(w.confirmation);
   if(w.highlightAcknowledgement!==undefined)validateHighlightAcknowledgement(w);
   w.days.forEach((d,i)=>{
    check(d?.date===addDays(key,i)&&str(d.notes,180)&&Array.isArray(d.shifts)&&d.shifts.length===3&&Array.isArray(d.extras)&&d.extras.length===5);
    for(const row of d.shifts){check(Array.isArray(row)&&row.length===5);for(const shift of row)check(shift===null||person(shift)&&Number.isInteger(shift.start)&&Number.isInteger(shift.end)&&shift.start>=360&&shift.end<=1800&&shift.end>shift.start);}
    for(const e of d.extras)check(e===null||e?.type==='training'&&person(e)&&((e.start===undefined&&e.end===undefined)||(Number.isInteger(e.start)&&Number.isInteger(e.end)&&e.start>=360&&e.end<=1800&&e.end>e.start))||e?.type==='task'&&str(e.text,40)&&((e.start===undefined&&e.end===undefined)||(Number.isInteger(e.start)&&Number.isInteger(e.end)&&e.start>=360&&e.end<=1800&&e.end>e.start)));
   });
  }
 }
 check(ids.has(root.activeStoreId));return root;
}
export function migrate(old=initialState()){
 check(old?.version===1);
 const store={...structuredClone(old),id:'first-store'};
 return validateRoot({version:2,activeStoreId:store.id,stores:[store]});
}
export function newStore(name,current,id){
 const title=name.trim();check(title&&str(title,40)&&date(current)&&monday(current)===current&&str(id)&&id);
 return {id,version:1,store:title,employees:[],fixed:Array(5).fill(''),current,weeks:{[current]:emptyWeek(current)}};
}
function backupKeyBelongsToStore(key,storeId){
 try{
  const parsed=JSON.parse(key);
  return Array.isArray(parsed)&&parsed[0]===storeId;
 }catch{return false;}
}
function backupKeyForEmployee(key,store){
 try{
  const parts=JSON.parse(key);
  return Array.isArray(parts)&&parts[0]==='person'&&store.employees.some(e=>e.sharedId===parts[1]);
 }catch{return false;}
}
function remapBackupKey(key,sourceStoreId,targetStoreId){
 try{
  const parsed=JSON.parse(key);
  if(!Array.isArray(parsed)||parsed[0]!==sourceStoreId)return null;
  parsed[0]=targetStoreId;
  return JSON.stringify(parsed);
 }catch{return null;}
}
export function storeBackupRoot(root,storeId=root.activeStoreId){
 validateRoot(root);
 const store=root.stores.find(item=>item.id===storeId);
 check(store);
 return validateRoot({
  version:2,
  activeStoreId:store.id,
  stores:[structuredClone(store)],
  birthdayAcknowledgements:(root.birthdayAcknowledgements||[]).filter(key=>backupKeyBelongsToStore(key,store.id)||backupKeyForEmployee(key,store)),
  birthdayGiftDelivered:(root.birthdayGiftDelivered||[]).filter(key=>backupKeyBelongsToStore(key,store.id)||backupKeyForEmployee(key,store)),
  birthdayGiftDeliveryStores:Object.fromEntries(Object.entries(root.birthdayGiftDeliveryStores||{}).filter(([key])=>(root.birthdayGiftDelivered||[]).includes(key)&&(backupKeyBelongsToStore(key,store.id)||backupKeyForEmployee(key,store))))
 });
}
export function backupText(root,{scope='all',storeId=root.activeStoreId,exportedAt=new Date().toISOString()}={}){
 const validated=validateRoot(root);
 check(scope==='all'||scope==='store');
 const data=scope==='store'?storeBackupRoot(validated,storeId):validated;
 const store=data.stores.find(item=>item.id===data.activeStoreId);
 const text=JSON.stringify({
  format:'shift-ipad-backup',
  version:2,
  scope,
  storeId:scope==='store'?store.id:null,
  storeName:scope==='store'?store.store:null,
  exportedAt,
  data
 },null,2);
 if(utf8Bytes(text)>MAX_BACKUP_PLAIN_BYTES)throw Error('バックアップデータが10MBを超えています。古い週の整理を検討してください。');
 return text;
}
export function parseBackupInfo(text){
 if(typeof text!=='string'||utf8Bytes(text)>MAX_BACKUP_PLAIN_BYTES)throw Error('10MB以下のバックアップデータを選んでください。');
 let backup;try{backup=JSON.parse(text);}catch{check(false);}
 check(backup?.format==='shift-ipad-backup');
 if(backup.version===1){
  return {scope:'all',exportedAt:backup.exportedAt||'',data:validateRoot(backup.data),legacy:true};
 }
 check(backup.version===2&&(backup.scope==='all'||backup.scope==='store'));
 const data=validateRoot(backup.data);
 if(backup.scope==='store'){
  check(data.stores.length===1&&data.activeStoreId===data.stores[0].id);
  check(backup.storeId===data.stores[0].id&&backup.storeName===data.stores[0].store);
 }
 return {
  scope:backup.scope,
  exportedAt:backup.exportedAt||'',
  storeId:backup.scope==='store'?backup.storeId:null,
  storeName:backup.scope==='store'?backup.storeName:null,
  data,
  legacy:false
 };
}
export function parseBackup(text){return parseBackupInfo(text).data;}
export function mergeStoreBackup(currentRoot,storeBackup){
 const current=structuredClone(validateRoot(currentRoot));
 const source=validateRoot(storeBackup);
 check(source.stores.length===1);
 const sourceStore=structuredClone(source.stores[0]);
 const sourceStoreId=sourceStore.id;
 const targetStoreId=current.activeStoreId;
 const index=current.stores.findIndex(item=>item.id===targetStoreId);
 check(index>=0);
 const oldStore=current.stores[index];
 const externalIds=new Set(current.stores.filter(s=>s.id!==targetStoreId).flatMap(s=>s.employees.map(e=>e.sharedId).filter(Boolean)));
 const idMap=new Map();
 for(const employee of sourceStore.employees){
  if(!employee.sharedId)continue;
  const previous=oldStore.employees.find(e=>e.id===employee.id);
  if(externalIds.has(employee.sharedId)&&previous?.sharedId!==employee.sharedId){
   if(!idMap.has(employee.sharedId))idMap.set(employee.sharedId,crypto.randomUUID());
   employee.sharedId=idMap.get(employee.sharedId);
  }
 }
 sourceStore.id=targetStoreId;
 current.stores[index]=sourceStore;

 const keepCurrentKey=key=>{
   if(backupKeyBelongsToStore(key,targetStoreId))return false;
   if(!backupKeyForEmployee(key,oldStore))return true;
   return current.stores.some(s=>s.id!==targetStoreId&&backupKeyForEmployee(key,s));
 };
 const mapSourceKey=key=>{
   try{
    const parsed=JSON.parse(key);
    if(parsed[0]==='person'&&sourceStore.employees.some(e=>e.sharedId===parsed[1]||idMap.has(parsed[1]))){
     parsed[1]=idMap.get(parsed[1])||parsed[1];return JSON.stringify(parsed);
    }
   }catch{}
   return remapBackupKey(key,sourceStoreId,targetStoreId);
 };
 const mergeKeys=(currentKeys=[],sourceKeys=[])=>[
  ...currentKeys.filter(keepCurrentKey),
  ...sourceKeys.map(mapSourceKey).filter(Boolean)
 ];
 current.birthdayAcknowledgements=mergeKeys(current.birthdayAcknowledgements,source.birthdayAcknowledgements);
 current.birthdayGiftDelivered=mergeKeys(current.birthdayGiftDelivered,source.birthdayGiftDelivered);
 const delivered=new Set(current.birthdayGiftDelivered);
 current.birthdayGiftDeliveryStores=Object.fromEntries([
  ...Object.entries(current.birthdayGiftDeliveryStores||{}).filter(([key])=>keepCurrentKey(key)&&delivered.has(key)),
  ...Object.entries(source.birthdayGiftDeliveryStores||{}).map(([key,record])=>{
   const mapped=mapSourceKey(key);
   return [mapped,{...record,storeId:record.storeId===sourceStoreId?targetStoreId:record.storeId,storeName:record.storeId===sourceStoreId?sourceStore.store:record.storeName}];
  }).filter(([key])=>key&&delivered.has(key))
 ]);
 return validateRoot(current);
}
