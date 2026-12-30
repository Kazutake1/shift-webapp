import {bands} from './model.js';

const DAY=1440;
const BUSINESS_START=360;

// Treat the entered values as local calendar time, independent of the device timezone.
// Shift dates identify the business day (06:00 to the following 06:00).
function dayMinute(date){
 if(!/^\d{4}-\d{2}-\d{2}$/.test(date||''))throw Error('日付を確認してください。');
 const ms=Date.parse(date+'T00:00:00Z');
 if(!Number.isFinite(ms)||new Date(ms).toISOString().slice(0,10)!==date)throw Error('日付を確認してください。');
 return ms/60000;
}
function dateTime(value){
 const m=/^(\d{4}-\d{2}-\d{2})T(\d{2}):(\d{2})$/.exec(value||'');
 if(!m||Number(m[2])>23||Number(m[3])>59)throw Error('開始日時と終了日時を入力してください。');
 return dayMinute(m[1])+Number(m[2])*60+Number(m[3]);
}
export function formatShiftMinutes(minutes){
 return Math.floor(minutes/60)+'時間'+(minutes%60?minutes%60+'分':'');
}
function breakDuration(minutes){
 return minutes>480?60:minutes>=360?45:0;
}
function summarizeIntervals(intervals,start,end,deductBreak){
 intervals.sort((a,b)=>a[0]-b[0]||a[1]-b[1]);
 let raw=0,grossMinutes=0,breakMinutes=0,blockStart=null,blockEnd=null;
 const block=()=>{
  const left=Math.max(start,blockStart),right=Math.min(end,blockEnd);
  if(left>=right)return;
  const duration=right-left;
  grossMinutes+=duration;
  // Determine the break from the original continuous assignment, not the reporting slice.
  // Apply the full amount without proration; planned hours cannot go below zero.
  if(deductBreak)breakMinutes+=Math.min(duration,breakDuration(blockEnd-blockStart));
 };
 for(const [left,right] of intervals){
  raw+=Math.max(0,Math.min(right,end)-Math.max(left,start));
  if(blockStart===null){blockStart=left;blockEnd=right;}
  else if(left<=blockEnd){blockEnd=Math.max(blockEnd,right);}
  else{block();blockStart=left;blockEnd=right;}
 }
 if(blockStart!==null)block();
 return {grossMinutes,breakMinutes,minutes:grossMinutes-breakMinutes,overlapMinutes:raw-grossMinutes};
}

// Read-only. Never create missing weeks or change the selected store.
export function aggregateShiftHours(root,{from,to,scope='selected',deductBreak=false}={}){
 const start=dateTime(from),end=dateTime(to);
 if(end<=start)throw Error('終了日時は開始日時より後にしてください。');
 if(scope!=='selected'&&scope!=='all')throw Error('店舗の範囲を確認してください。');
 const stores=scope==='all'?root.stores:root.stores.filter(s=>s.id===root.activeStoreId);
 if(!stores.length)throw Error('対象店舗を確認してください。');
 const firstDay=Math.floor((start-BUSINESS_START)/DAY);
 const lastDay=Math.floor((end-1-BUSINESS_START)/DAY);
 const expectedDays=lastDay-firstDay+1;
 const result=new Map(),coverage=[];
 let unidentified=0;
 for(const store of stores){
  const people=new Map(store.employees.map(e=>[e.id,e]));
  const present=new Set();
  function take(entry,base,band=null){
   if(!entry)return;
   const s=entry.start??band?.start,e=entry.end??band?.end;
   if(!Number.isInteger(s)||!Number.isInteger(e)||s<BUSINESS_START||e>DAY+BUSINESS_START||e<=s)throw Error('シフトの勤務時間を確認できません。');
   const left=base+s,right=base+e;
   const intersects=left<end&&right>start;
   if(!entry.employeeId){if(intersects)unidentified++;return;}
   if(!deductBreak&&!intersects)return;
   const employee=people.get(entry.employeeId);
   const id=JSON.stringify(scope==='all'&&employee?.sharedId?['person',employee.sharedId]:['store',store.id,entry.employeeId]);
   let group=result.get(id);
   if(!group){group={id,name:employee?.name||entry.name,stores:new Map(),intervals:[],rosterMissing:!employee};result.set(id,group);}
   if(intersects)group.stores.set(store.id,store.store||'名称未設定');
   group.intervals.push([left,right]);
  }
  for(const week of Object.values(store.weeks)){
   for(const day of week.days){
    const base=dayMinute(day.date),index=base/DAY;
    const inRange=index>=firstDay&&index<=lastDay;
    if(!inRange&&!deductBreak)continue;
    if(inRange){
     if(present.has(index))throw Error('同じ日付のシフトが重複しています。');
     present.add(index);
    }
    for(const row of day.shifts)for(const entry of row)take(entry,base);
    day.extras.forEach((entry,i)=>{if(entry?.type==='training')take(entry,base,bands[i]);});
   }
  }
  coverage.push({store:store.store||'名称未設定',savedDays:present.size,missingDays:expectedDays-present.size});
 }
 const rows=[...result.values()].map(group=>{
  const merged=summarizeIntervals(group.intervals,start,end,deductBreak);
  return {id:group.id,name:group.name,stores:[...group.stores.values()],rosterMissing:group.rosterMissing,...merged};
 }).filter(row=>row.grossMinutes>0).sort((a,b)=>b.minutes-a.minutes||a.name.localeCompare(b.name,'ja')||a.id.localeCompare(b.id));
 // Separate unlinked people with identical visible labels.
 const counts=new Map(),seen=new Map();
 for(const row of rows){
  const label=JSON.stringify([row.name,row.stores]);counts.set(label,(counts.get(label)||0)+1);
 }
 for(const row of rows){
  const label=JSON.stringify([row.name,row.stores]);const n=(seen.get(label)||0)+1;seen.set(label,n);
  row.displayName=counts.get(label)>1?row.name+'（同名'+n+'）':row.name;
 }
 return {rows,totalMinutes:rows.reduce((n,r)=>n+r.minutes,0),grossMinutes:rows.reduce((n,r)=>n+r.grossMinutes,0),breakMinutes:rows.reduce((n,r)=>n+r.breakMinutes,0),overlapMinutes:rows.reduce((n,r)=>n+r.overlapMinutes,0),missingDays:coverage.reduce((n,c)=>n+c.missingDays,0),savedDays:coverage.reduce((n,c)=>n+c.savedDays,0),coverage,unidentified};
}
