import {emptyWeek,addDays} from '../model.js';
const week='2026-12-28';
export function fixture(){
 const mk=(id,alias)=>{const w=emptyWeek(week),emp={id:'private-id',name:'架空 姓名',shiftName:alias,employeeNumber:'0001',birthDate:'2000-01-01',hidden:false};
 w.days[0].shifts[0][0]={employeeId:emp.id,name:emp.name,start:360,end:540};
 w.days[0].shifts[2][4]={employeeId:emp.id,name:emp.name,start:1320,end:1800};
 w.days[1].extras[0]={type:'training',employeeId:emp.id,name:emp.name};
 w.days[2].extras[1]={type:'task',text:'非公開業務メモ'};
 w.days[0].notes='非公開金額';
 w.confirmation={confirmedAt:'2026-12-21T00:00:00Z',snapshot:{days:w.days.map(d=>({shifts:structuredClone(d.shifts),extras:structuredClone(d.extras),notes:d.notes}))}};
 return {version:1,id,store:id,employees:[emp],fixed:['秘密','','','',''],current:week,weeks:{[week]:w,[addDays(week,7)]:emptyWeek(addDays(week,7))}};
 };
 return {version:2,activeStoreId:'src-a',stores:[mk('src-a','サンプルA'),mk('src-b','サンプルB')]};
}
export {week};
