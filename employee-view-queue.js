import {publicationPlan} from './employee-view-projection.js';
const key='shift-viewer-publication-lab-v2';
export function createViewerCoordinator({storage,owner,mappings,readAccepted,publish,report=()=>{},now=()=>new Date(),plan=publicationPlan,storageKey=key}){
 if(!owner)throw Error('管理者の確認が必要です');
 let busy=null,pending=0;
 try{
  const raw=storage.getItem(storageKey);
  if(raw){const saved=JSON.parse(raw);if(saved.owner!==owner||!Number.isSafeInteger(saved.pending)||saved.pending<0)throw Error('別の店舗管理者の待機データ');pending=saved.pending;}
 }catch{throw Error('公開状態を復元できません。設定を確認してください。');}
 function persist(next){
  const value=JSON.stringify({owner,pending:next});
  storage.setItem(storageKey,value);
  if(storage.getItem(storageKey)!==value)throw Error('公開状態の保存に失敗');
  pending=next;
 }
 function accepted(event){
  if(event.owner!==owner||!Number.isSafeInteger(event.revision)||event.revision<1)return false;
  try{persist(Math.max(event.revision,pending));return true;}catch{report('pending-storage-error');return false;}
 }
 function retry(){
  if(busy)return busy;
  busy=(async()=>{
   // Always re-read authoritative source; never persist or retry sensitive snapshot data.
   try{
    const current=await readAccepted();
    if(!current||current.owner!==owner||current.revision<pending){report('pending');return 'pending';}
    // Store the fact a publication is pending BEFORE touching Firebase.
    persist(current.revision);
    const jobs=plan(current,mappings,now());
    for(const job of jobs)await publish(job);
    // A later accepted event may have superseded while publishing.
    if(pending!==current.revision){report('pending');return 'pending';}
    persist(0);report('published',current.revision);return 'published';
   }catch{report('pending');return 'pending';}
  })().finally(()=>busy=null);
  return busy;
 }
 return {accepted,retry,status:()=>({pending,busy:!!busy})};
}
