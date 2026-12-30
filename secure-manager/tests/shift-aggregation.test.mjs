import test from 'node:test';
import assert from 'node:assert/strict';
import {aggregateShiftHours,formatShiftMinutes} from '../shift-aggregation.js';
import {emptyWeek} from '../model.js';
const WEEK='2026-12-28';
function store(id,name,employees){
 return {id,store:name,employees,current:WEEK,weeks:{[WEEK]:emptyWeek(WEEK)}};
}
function employee(id,name,sharedId){return {id,name,hidden:false,...(sharedId?{sharedId}:{})};}
function shift(employeeId,name,start,end){return {employeeId,name,start,end};}
function root(){
 const a=store('one','架空店', [employee('a','従業員A','common'),employee('b','同名')]);
 const b=store('two','別架空店', [employee('a2','従業員A','common'),employee('b','同名')]);
 a.weeks[WEEK].days[0].shifts[0][4]=shift('a','従業員A',1320,1800);
 a.weeks[WEEK].days[0].extras[4]={type:'training',...shift('a','従業員A',1350,1500)};
 a.weeks[WEEK].days[0].shifts[1][4]=shift('b','同名',1440,1560);
 b.weeks[WEEK].days[0].shifts[2][4]=shift('b','同名',1740,1800);
 b.weeks[WEEK].days[1].shifts[0][0]=shift('a2','従業員A',360,540);
 b.weeks[WEEK].days[0].extras[3]={type:'task',text:'作業',start:1020,end:1320};
 return {activeStoreId:'one',stores:[a,b]};
}
const period={from:'2026-12-28T23:00',to:'2026-12-29T07:00'};
test('selected store clips overnight and counts training union, not duplicate',()=>{
 const r=root(),before=JSON.stringify(r),value=aggregateShiftHours(r,period);
 assert.equal(value.totalMinutes,540);assert.equal(value.overlapMinutes,120);
 assert.deepEqual(value.rows.map(x=>[x.name,x.minutes]),[['従業員A',420],['同名',120]]);
 assert.equal(value.missingDays,0);assert.equal(value.savedDays,2);
 assert.equal(JSON.stringify(r),before);
});
test('all stores groups only shared IDs, retains unlinked duplicate names',()=>{
 const r=root(),value=aggregateShiftHours(r,{...period,scope:'all'});
 assert.equal(value.totalMinutes,660); // 8h + 2h + 1h
 assert.equal(value.rows.length,3);
 assert.deepEqual(value.rows[0].stores,['架空店','別架空店']);assert.equal(value.rows[0].minutes,480);
 assert.equal(value.rows.filter(x=>x.name==='同名').length,2);assert.equal(value.overlapMinutes,120);
 assert.equal(value.savedDays,4);assert.equal(value.missingDays,0);
});
test('all-stores simultaneous shifts count once and identify overlap',()=>{
 const r=root();r.stores[1].weeks[WEEK].days[0].shifts[0][4]=shift('a2','従業員A',1500,1620);
 const x=aggregateShiftHours(r,{...period,scope:'all'});
 assert.equal(x.totalMinutes,660);assert.equal(x.overlapMinutes,240);
});
test('business opening boundary 06:00 end exclusive, previous weekday overnight',()=>{
 const r=root(),v=aggregateShiftHours(r,{from:'2026-12-29T05:00',to:'2026-12-29T06:00',scope:'all'});
 assert.equal(v.totalMinutes,120);assert.equal(v.savedDays,2);assert.equal(v.rows[0].minutes,60);
});
test('missing days do not create a week; empty recorded period differs',()=>{
 const r=root(),before=JSON.stringify(r);
 const x=aggregateShiftHours(r,{from:'2026-12-27T05:00',to:'2026-12-28T07:00',scope:'all'});
 assert.equal(x.missingDays,4);assert.equal(x.savedDays,2);assert.equal(x.totalMinutes,0);
 const y=aggregateShiftHours(r,{from:'2027-01-06T10:00',to:'2027-01-06T11:00'});
 assert.equal(y.savedDays,0);assert.equal(y.missingDays,1);assert.equal(JSON.stringify(r),before);
});
test('retired and missing roster entries still retain historical shift',()=>{
 const r=root();r.stores[0].employees[1].retirementDate='2026-12-28';
 r.stores[0].employees=r.stores[0].employees.filter(e=>e.id!=='a');
 const x=aggregateShiftHours(r,period);
 assert.equal(x.rows[0].name,'従業員A');assert.equal(x.rows[0].rosterMissing,true);assert.equal(x.totalMinutes,540);
});
test('legacy training times use corresponding band and non-person tasks excluded',()=>{
 const r=root(),day=r.stores[0].weeks[WEEK].days[2];
 day.extras[0]={type:'training',employeeId:'a',name:'従業員A'};
 day.extras[1]={type:'task',text:'作業'};
 const x=aggregateShiftHours(r,{from:'2026-12-30T06:00',to:'2026-12-30T10:00'});
 assert.equal(x.totalMinutes,180);
});
test('nonempty unlinked ID only, unknown ID not silently merged',()=>{
 const r=root();r.stores[0].weeks[WEEK].days[0].shifts[2][4]=shift('','不明',1380,1440);
 const x=aggregateShiftHours(r,period);assert.equal(x.unidentified,1);assert.equal(x.totalMinutes,540);
});
test('minute precision and adjacent bins',()=>{
 const r=root();r.stores[0].weeks[WEEK].days[1].shifts[0][0]=shift('a','従業員A',360,540);
 const x=aggregateShiftHours(r,{from:'2026-12-29T05:59',to:'2026-12-29T06:01'});
 assert.equal(x.totalMinutes,2);assert.equal(formatShiftMinutes(x.totalMinutes),'0時間2分');
});
test('invalid or reversed range rejected, exact minute and calendar check',()=>{
 for(const v of [
  {from:'2026-02-30T00:00',to:'2026-03-01T00:00'},
  {from:'2026-12-28T24:00',to:'2026-12-29T00:00'},
  {from:'',to:'2026-12-28T10:00'}, {from:period.to,to:period.from},
  {from:period.to,to:period.to}, {...period,scope:'unknown'}
 ])assert.throws(()=>aggregateShiftHours(root(),v));
});
test('format uses integer minutes and never decimal rounding',()=>{
 assert.equal(formatShiftMinutes(0),'0時間');assert.equal(formatShiftMinutes(61),'1時間1分');assert.equal(formatShiftMinutes(1500),'25時間');
});


test('month and week boundary counts previous business day and next week',()=>{
 const week='2027-01-25',next='2027-02-01';
 const a={id:'one',store:'架空店舗',employees:[employee('a','甲')],weeks:{[week]:emptyWeek(week),[next]:emptyWeek(next)}};
 a.weeks[week].days[6].shifts[0][4]=shift('a','甲',1320,1800);
 a.weeks[next].days[0].shifts[0][0]=shift('a','甲',360,540);
 const x=aggregateShiftHours({activeStoreId:'one',stores:[a]},{from:'2027-01-31T23:45',to:'2027-02-01T06:15'});
 assert.equal(x.totalMinutes,390);assert.equal(x.savedDays,2);assert.equal(x.missingDays,0);
});
test('same visible name in same store with distinct employee IDs remains separate',()=>{
 const r=root(),a=r.stores[0];a.employees.push(employee('c','同名'));
 a.weeks[WEEK].days[0].shifts[2][4]=shift('c','同名',1440,1500);
 const v=aggregateShiftHours(r,period);
 const same=v.rows.filter(x=>x.name==='同名');assert.equal(same.length,2);
 assert.equal(new Set(same.map(x=>x.displayName)).size,2);
});


test('break threshold: 5:59 none, 6:00-8:00 45, 8:01 60',()=>{
 const w='2026-12-28';
 for(const [mins,expected] of [[359,0],[360,45],[479,45],[480,45],[481,60],[720,60]]){
  const a=store('one','架空店',[employee('a','甲')]);a.weeks[w].days[0].shifts[0][0]=shift('a','甲',360,360+mins);
  const x=aggregateShiftHours({activeStoreId:a.id,stores:[a]},{from:w+'T06:00',to:w+'T20:00',deductBreak:true});
  assert.equal(x.grossMinutes,mins);assert.equal(x.breakMinutes,expected);assert.equal(x.totalMinutes,mins-expected);
 }
});
test('8-hour original shift clipped to 4 hours keeps the full 45-minute break, no proration',()=>{
 const a=store('one','架空店',[employee('a','甲')]);a.weeks[WEEK].days[0].shifts[0][4]=shift('a','甲',1320,1800);
 const r={activeStoreId:a.id,stores:[a]},q={from:'2026-12-29T00:00',to:'2026-12-29T04:00'};
 const before=JSON.stringify(r),x=aggregateShiftHours(r,{...q,deductBreak:true});
 assert.equal(x.grossMinutes,240);assert.equal(x.breakMinutes,45);assert.equal(x.totalMinutes,195);assert.equal(x.rows[0].breakMinutes,45);
 assert.equal(aggregateShiftHours(r,{...q,deductBreak:false}).totalMinutes,240);assert.equal(JSON.stringify(r),before);
 const small=aggregateShiftHours(r,{from:'2026-12-29T00:00',to:'2026-12-29T00:15',deductBreak:true});
 assert.equal(small.grossMinutes,15);assert.equal(small.breakMinutes,15);assert.equal(small.totalMinutes,0);
});
test('consecutive slots combine across reporting start and stores before break deduction',()=>{
 const r=root(),x=aggregateShiftHours(r,{from:'2026-12-29T06:00',to:'2026-12-29T07:00',scope:'all',deductBreak:true});
 assert.equal(x.grossMinutes,60);assert.equal(x.rows[0].name,'従業員A');
 assert.equal(x.breakMinutes,60);assert.equal(x.totalMinutes,0);
 assert.deepEqual(x.rows[0].stores,['別架空店']);
});
test('separate work blocks get separate break deductions; gaps are not counted as work',()=>{
 const a=store('one','架空店',[employee('a','甲')]);
 a.weeks[WEEK].days[0].shifts[0][0]=shift('a','甲',360,720);
 a.weeks[WEEK].days[0].shifts[0][3]=shift('a','甲',780,1260);
 const r={activeStoreId:a.id,stores:[a]},x=aggregateShiftHours(r,{from:WEEK+'T06:00',to:WEEK+'T22:00',deductBreak:true});
 assert.equal(x.grossMinutes,840);assert.equal(x.breakMinutes,90);assert.equal(x.totalMinutes,750);
});
test('overlapping training and split band records count break once',()=>{
 const a=store('one','架空店',[employee('a','甲')]),d=a.weeks[WEEK].days[0];
 d.shifts[0][0]=shift('a','甲',360,540);d.shifts[0][1]=shift('a','甲',540,840);
 d.extras[1]={type:'training',...shift('a','甲',600,660)};
 const x=aggregateShiftHours({activeStoreId:a.id,stores:[a]},{from:WEEK+'T06:00',to:WEEK+'T14:00',deductBreak:true});
 assert.equal(x.grossMinutes,480);assert.equal(x.overlapMinutes,60);assert.equal(x.breakMinutes,45);assert.equal(x.totalMinutes,435);
});
