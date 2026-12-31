import {projectScheduleRoot} from './schedule-sync.js';
import {canonical,sharedCanonical} from './sync-journal.js';
import {addDays,bands,employeeShiftName,timeLabel} from './model.js';

const same=(a,b)=>canonical(a)===canonical(b);
const time=n=>Number.isInteger(n)?(n>=1440?'翌':'')+timeLabel(n):'';
const span=(start,end)=>Number.isInteger(start)&&Number.isInteger(end)?time(start)+'〜'+time(end):'';
const bandLabel=i=>span(bands[i].start,bands[i].end);
const weekdays=['日','月','火','水','木','金','土'];
const shown=(v)=>v===null||v===undefined?'なし':String(v);
const cell=(v,employees)=>{
 if(!v)return '空欄';
 // Resolve anonymized shared names solely against this unlocked device's roster.
 // No employee details enter a request, journal or exported diagnostic.
 const employee=employees.get(v.employeeId);
 const name=v.name==='従業員'&&employee?employeeShiftName(employee)+'（共有名なし）':v.name;
 const title=v.type==='task'?v.text:(v.type==='training'?'研修：':'')+name;
 return [title,span(v.start,v.end)].filter(Boolean).join(' ');
};
const fixed=v=>typeof v==='string'?(v||'空欄'):[v.text||'空欄',v.days.map(d=>weekdays[d]).join('・')||'曜日なし',span(v.start,v.end)].filter(Boolean).join(' ');
const dateTime=v=>v?new Date(v).toLocaleString('ja-JP'):'未確定';

// Only the existing shared projection is compared. The unlocked local roster
// supplies on-screen names for anonymized shifts. Nothing is sent or saved.
export function compareSharedSchedules(localRoot,remoteRoot){
 const local=projectScheduleRoot(localRoot),remote=projectScheduleRoot(remoteRoot);
 const rows=[];
 const add=(store,date,field,a,b,show=shown)=>{
  if(same(a,b))return;
  const left=show(a),right=show(b);
  rows.push({store,date,field:left===right?field+'（内部の値が異なる）':field,local:left,cloud:right});
 };
 const aStores=new Map(local.stores.map(s=>[s.id,s])),bStores=new Map(remote.stores.map(s=>[s.id,s]));
 const localRosters=new Map(localRoot.stores.map(s=>[s.id,new Map(s.employees.map(e=>[e.id,e]))]));
 const aOrder=local.stores.map(s=>s.id),bOrder=remote.stores.map(s=>s.id);
 if(aOrder.length===bOrder.length&&aOrder.every(id=>bStores.has(id)))add('全店舗','—','店舗の並び順',aOrder,bOrder,ids=>ids.map(id=>aStores.get(id).store).join(' → '));
 for(const id of new Set([...aOrder,...bOrder])){
  const a=aStores.get(id),b=bStores.get(id),store=a?.store??b.store;
  const employees=localRosters.get(id)??new Map(),renderCell=v=>cell(v,employees);
  if(!a||!b){
   add(store,'—','店舗の有無',Boolean(a),Boolean(b),v=>v?'登録あり':'登録なし');
  }else{
   add(store,'—','店舗名',a.store,b.store);
   add(store,'—','データ形式の版',a.version,b.version);
  }
  for(let i=0;i<5;i++)add(store,'—','固定作業 '+bandLabel(i),a?.fixed[i]??null,b?.fixed[i]??null,v=>v===null?'なし':fixed(v));
  const keys=[...new Set([...Object.keys(a?.weeks??{}),...Object.keys(b?.weeks??{})])].sort();
  for(const key of keys){
   const aw=a?.weeks[key],bw=b?.weeks[key];
   add(store,key+' の週','週の作成状況',Boolean(aw),Boolean(bw),v=>v?'作成済み':'未作成');
   for(let d=0;d<7;d++){
    const date=addDays(key,d),ad=aw?.days[d],bd=bw?.days[d];
    for(let i=0;i<5;i++){
     for(let j=0;j<3;j++)add(store,date,['従業員①','従業員②','予備'][j]+' '+bandLabel(i),ad?.shifts[j][i]??null,bd?.shifts[j][i]??null,renderCell);
     add(store,date,'臨時・研修 '+bandLabel(i),ad?.extras[i]??null,bd?.extras[i]??null,renderCell);
    }
   }
   const ac=aw?.confirmation,bc=bw?.confirmation;
   add(store,key+' の週','週の確定日時',ac?.confirmedAt??null,bc?.confirmedAt??null,dateTime);
   if(ac&&bc){
    for(let d=0;d<7;d++){
     const date=addDays(key,d),ad=ac.snapshot.days[d],bd=bc.snapshot.days[d];
     for(let i=0;i<5;i++){
      for(let j=0;j<3;j++)add(store,date,'確定時 '+['従業員①','従業員②','予備'][j]+' '+bandLabel(i),ad.shifts[j][i],bd.shifts[j][i],renderCell);
      add(store,date,'確定時 臨時・研修 '+bandLabel(i),ad.extras[i],bd.extras[i],renderCell);
     }
    }
   }
  }
 }
 const identical=sharedCanonical(localRoot)===sharedCanonical(remoteRoot);
 if(!identical&&!rows.length)rows.push({store:'全店舗',date:'—',field:'共有データの内部形式',local:'異なる',cloud:'異なる'});
 return {identical,rows};
}
