import {addDays} from './model.js';

export const confirmationDate=weekStart=>addDays(weekStart,-7);
export function localToday(now=new Date()){
 return `${now.getFullYear()}-${String(now.getMonth()+1).padStart(2,'0')}-${String(now.getDate()).padStart(2,'0')}`;
}
const copy=value=>structuredClone(value);
const snapshot=week=>({days:week.days.map(day=>({shifts:copy(day.shifts),extras:copy(day.extras),notes:day.notes}))});
const same=(a,b)=>JSON.stringify(a)===JSON.stringify(b);

export function diffWeekDays(before,after){
 const changes=[];
 if(!before||!after)return changes;
 for(let day=0;day<7;day++){
  for(let row=0;row<3;row++)for(let band=0;band<5;band++){
   const old=before.days[day].shifts[row][band],next=after.days[day].shifts[row][band];
   if(!same(old,next))changes.push({day,kind:'shift',row,band});
  }
  for(let band=0;band<5;band++){
   const old=before.days[day].extras[band],next=after.days[day].extras[band];
   if(!same(old,next))changes.push({day,kind:'extra',band});
  }
 }
 return changes;
}
export function changedSinceConfirmation(week){
 return week.confirmation?diffWeekDays(week.confirmation.snapshot,week):[];
}
// The acknowledgement is a display-only baseline for the changed cells. Keep
// the original confirmation snapshot and timestamp immutable.
const cellKey=({day,kind,row,band})=>`${day}:${kind}:${row??''}:${band}`;
const cellValue=(source,{day,kind,row,band})=>kind==='shift'
 ?source.days[day].shifts[row][band]:source.days[day].extras[band];

export function highlightedWeekChanges(week){
 if(!week.confirmation)return [];
 const original=week.confirmation.snapshot;
 const cleared=week.highlightAcknowledgement?.confirmedAt===week.confirmation.confirmedAt
  ?week.highlightAcknowledgement.cells:[];
 if(!cleared.length)return changedSinceConfirmation(week);
 const changes=new Map(diffWeekDays(original,week).map(cell=>[cellKey(cell),cell]));
 for(const cell of cleared){
  const key=cellKey(cell);
  if(same(cell.value,cellValue(week,cell)))changes.delete(key);
  else if(!changes.has(key)){
   const {day,kind,row,band}=cell;
   const location=kind==='shift'?{day,kind,row,band}:{day,kind,band};
   changes.set(key,location);
  }
 }
 return [...changes.values()];
}

export function clearCellHighlight(week,location){
 if(!location)return false;
 // Select exactly one currently highlighted cell. Prior acknowledgements
 // for other cells remain unchanged, including deleted/empty entries.
 const key=cellKey(location);
 const cell=highlightedWeekChanges(week).find(item=>cellKey(item)===key);
 if(!cell)return false;
 const previous=week.highlightAcknowledgement?.confirmedAt===week.confirmation.confirmedAt
  ?week.highlightAcknowledgement.cells:[];
 const cells=previous.filter(item=>cellKey(item)!==key);
 const value=cellValue(week,cell);
 // If the cell returned to its original confirmed value, no override is needed.
 if(!same(value,cellValue(week.confirmation.snapshot,cell)))cells.push({...cell,value:copy(value)});
 if(cells.length)week.highlightAcknowledgement={confirmedAt:week.confirmation.confirmedAt,cells};
 else delete week.highlightAcknowledgement;
 return true;
}
export function hasDueUnconfirmedWeeks(root,today=localToday()){
 return root.stores.some(store=>Object.values(store.weeks).some(week=>!week.confirmation&&today>=confirmationDate(week.start)));
}
export function prepareWeekFinalizations(root,previous,{today=localToday(),at=new Date().toISOString()}={}){
 let confirmationUpdated=false;
 for(const store of root.stores){
  const oldStore=previous.stores.find(old=>old.id===store.id);
  for(const [key,week] of Object.entries(store.weeks)){
   const oldWeek=oldStore?.weeks[key];
   const oldConfirmation=oldWeek?.confirmation;
   if(oldConfirmation){
    // Undo cannot overwrite the saved confirmation baseline.
    week.confirmation=copy(oldConfirmation);
   }else if(!week.confirmation&&today>=confirmationDate(key)){
    // When the deadline passed while offline, preserve what was saved before this edit.
    week.confirmation={confirmedAt:at,snapshot:snapshot(oldWeek||week)};
   }
   if(!week.confirmation)continue;
   if(!same(week.confirmation,oldConfirmation))confirmationUpdated=true;
  }
 }
 return {sync:confirmationUpdated};
}
