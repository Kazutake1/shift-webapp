import test from 'node:test';
import assert from 'node:assert/strict';
import {fixture,week} from './employee-view-fixture.mjs';
import {projectScheduleRoot} from '../schedule-sync.js';
import {projectAcceptedWeek,publicationPlan} from '../employee-view-projection.js';
import {makeParts,reconstructDays} from './employee-view-grid-schema.fixture.mjs';
import {employeeViewConfig} from '../employee-view-config.js';
import {addDays} from '../model.js';
const event=(root=fixture())=>({owner:'test-owner-only',revision:17,payload:projectScheduleRoot(root)});
const src='src-a',now=new Date('2026-12-28T00:00:00Z');
test('新しい横長形式で28部品を作成して表示側で逆変換できる',()=>{
 const job=projectAcceptedWeek(event(),src,week);
 assert.equal(job.schema,'row-grid-v1');assert.equal(job.days.length,7);
 const parts=makeParts(job);assert.equal(parts.length,28);
 assert.deepEqual(reconstructDays(parts,job.revision).map(d=>({...d,rows:d.rows.map(r=>({...r}))})),job.days);
});
test('2従業員・予備・研修の行を区別する',()=>{
 const f=fixture();let d=f.stores[0].weeks[week].days[0];d.shifts[1][0]={...d.shifts[0][0]};
 const j=projectAcceptedWeek(event(f),src,week);
 assert.deepEqual(j.days[0].rows.map(x=>[x.row,x.kind]),[[1,'勤務'],[2,'勤務'],[3,'予備']]);
 assert.equal(j.days[1].rows[0].row,4);assert.equal(j.days[1].rows[0].kind,'研修');
});
test('曜日・時刻を設定した固定作業は該当日のみに表示',()=>{
 const f=fixture();f.stores[0].fixed=['架空清掃',{text:'架空日報',days:[1],start:600,end:720},'','',''];
 const j=projectAcceptedWeek(event(f),src,week);
 assert.equal(j.days[0].fixedSlots[0],'架空清掃');
 assert.equal(j.days[0].fixedSlots[1],'架空日報（10:00〜12:00）');
 assert.equal(j.days[1].fixedSlots[1],'');
});
test('深夜勤務は翌6時まで維持',()=>{
 const j=projectAcceptedWeek(event(),src,week);assert.ok(j.days[0].rows.some(x=>x.start===1320&&x.end===1800));
});
test('従業員識別子・フルネーム・備考・業務メモ・他店舗情報を含めない',()=>{
 const f=fixture();f.stores[0].fixed=['架空固定作業','','','',''];
 const j=projectAcceptedWeek(event(f),src,week);const s=JSON.stringify(j);
 for(const forbidden of ['private-id','employeeId','0001','架空 姓名','2000-01-01','非公開業務メモ','非公開金額','サンプルB','src-a','src-b','highlightAcknowledgement'])assert.ok(!s.includes(forbidden),forbidden);
 assert.ok(s.includes('サンプルA'));assert.ok(s.includes('架空固定作業'));
 assert.ok(j.days.every(d=>Object.keys(d).sort().join(',')==='day,fixedSlots,rows'));
});
test('未確定の翌週は表示しない',()=>{
 const next=addDays(week,7);const j=projectAcceptedWeek(event(),src,next);
 assert.deepEqual(j,{week:next,revision:17,schema:'row-grid-v1',visible:false,days:[]});assert.deepEqual(makeParts(j),[]);
});
test('今週・翌週のみの計画、実店舗への出力先は拒否',()=>{
 const e=event(),m=[{owner:e.owner,sourceStore:src,viewerStore:'demo-a'}];
 const j=publicationPlan(e,m,now);assert.equal(j.length,2);assert.deepEqual(j.map(x=>x.week),[week,addDays(week,7)]);
 assert.throws(()=>publicationPlan(e,[{...m[0],viewerStore:'pilot-01'}],now));assert.equal(employeeViewConfig.enabled,false);
});
test('制御文字を含む固定作業を出力しない',()=>{
 const f=fixture();f.stores[0].fixed[0]='固定\n作業';assert.throws(()=>projectAcceptedWeek(event(f),src,week));
});
test('入力された行の保存データを変更しない',()=>{
 const e=event(),before=JSON.stringify(e);projectAcceptedWeek(e,src,week);assert.equal(JSON.stringify(e),before);
});
