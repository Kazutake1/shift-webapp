import {addDays,monday} from './model.js';
export function allowedWeeks(now=new Date()){
 const jp=new Intl.DateTimeFormat('sv-SE',{timeZone:'Asia/Tokyo',year:'numeric',month:'2-digit',day:'2-digit'}).format(now);
 const current=monday(jp);
 return [current,addDays(current,7)];
}
export function clampWeek(week,now=new Date()){
 const weeks=allowedWeeks(now);
 return weeks.includes(week)?week:weeks[0];
}
export function weekEnds(week){
 return new Date(addDays(week,7)+'T00:00:00+09:00');
}
