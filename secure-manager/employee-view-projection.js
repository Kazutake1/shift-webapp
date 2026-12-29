import {allowedWeeks} from './employee-view-week.js';
import {validateRoot} from './stores.js';
import {bands,addDays,monday} from './model.js';
const isDate=x=>typeof x==='string'&&/^\d{4}-\d{2}-\d{2}$/.test(x)&&addDays(x,0)===x&&monday(x)===x;
// Projection operates on the server-accepted schedule-only snapshot, never on unsaved form state.
export function projectAcceptedWeek(event,sourceStore,week){
 const {owner,revision,payload}=event||{};
 if(!owner||!Number.isSafeInteger(revision)||revision<1||!isDate(week)||payload?.syncFormat!=='shift-sheet-v1')throw Error('承認済み同期版が不正です');
 const store=validateRoot(structuredClone(payload)).stores.find(s=>s.id===sourceStore);
 const w=store?.weeks[week];
 if(!w?.confirmation)return {week,revision,visible:false,days:[]};
 const days=w.days.map((day,index)=>{
  const rows=[];
  const add=(shift,slot,kind)=>{
   if(!shift)return;
   const name=shift.name?.trim();
   const start=shift.start??bands[slot].start,end=shift.end??bands[slot].end;
   if(!name||name.length>20||!Number.isInteger(start)||!Number.isInteger(end)||start<360||end>1800||start>=end)throw Error('勤務時間・表示名が不正です');
   rows.push({name,start,end,slot,kind});
  };
  day.shifts.forEach((row,k)=>row.forEach((shift,slot)=>add(shift,slot,k===2?'予備':'勤務')));
  day.extras.forEach((extra,slot)=>{if(extra?.type==='training')add(extra,slot,'研修')});
  if(rows.length>20)throw Error('行数が不正です');
  return {day:String(index),rows};
 });
 return {week,revision,visible:true,days};
}
// User-approved: current and following week only (Monday start, JST).
export function publicationPlan(event,mappings,now=new Date()){
 const current=allowedWeeks(now)[0];
 if(!Array.isArray(mappings)||!mappings.length||mappings.some(m=>m.owner!==event.owner||!m.sourceStore||!/^demo-[a-z0-9-]+$/.test(m.viewerStore)))throw Error('試験店舗の紐付けが不正です');
 if(new Set(mappings.map(m=>m.viewerStore)).size!==mappings.length)throw Error('店舗紐付けが重複しています');
 return mappings.flatMap(m=>[0,7].map(offset=>{
  const week=addDays(current,offset),p=projectAcceptedWeek(event,m.sourceStore,week);
  return {...p,viewerStore:m.viewerStore,visibleUntil:new Date(addDays(week,7)+'T00:00:00+09:00')};
 }));
}
