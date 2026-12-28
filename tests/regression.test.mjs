import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync,writeFileSync,readdirSync,copyFileSync,mkdirSync,mkdtempSync,rmSync} from 'node:fs';
import {execFileSync} from 'node:child_process';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {webcrypto} from 'node:crypto';

if(!globalThis.crypto)globalThis.crypto=webcrypto;
if(!globalThis.btoa)globalThis.btoa=value=>Buffer.from(value,'binary').toString('base64');
if(!globalThis.atob)globalThis.atob=value=>Buffer.from(value,'base64').toString('binary');

import {
  initialState,ensureWeek,addDays,monday,shiftLabel,workingTimes,dayInfo,makeShift,
  employeeShiftName,employeeShiftConflicts,employeeAvailableOn,employeeRetiredBy,copyPreviousWeekEmployeeShifts,fixedSetting,fixedTextAt,timedTextLabel,bands
} from '../model.js';
import {migrate,newStore,validateRoot,backupText,parseBackup,parseBackupInfo,mergeStoreBackup,MAX_BACKUP_PLAIN_BYTES,STORAGE_WARNING_BYTES,utf8Bytes} from '../stores.js';
import {confirmationDate,localToday,hasDueUnconfirmedWeeks,prepareWeekFinalizations,changedSinceConfirmation,highlightedWeekChanges,clearCellHighlight} from '../week-finalization.js';
import {createStateManager} from '../state-manager.js';
import {birthdayNotices,japanToday} from '../birthdays.js';
import {birthdayGiftChecklist} from '../birthdays.js';
import {linkEmployees,unlinkEmployee,syncEmployeeProfile,updateBirthdayKeys} from '../employee-identity.js';
import {employeesByRetirement} from '../employee-dialog.js';
import {
  encryptBackupText,decryptBackupText,encryptedBackupInfo,isEncryptedBackupText,MAX_ENCRYPTED_BACKUP_BYTES
} from '../crypto-backup.js';
import {holidays} from '../holidays.js';
import {generateHolidays,parseOfficialCsv,nextCacheVersion} from '../scripts/update-holidays.mjs';

test('勤務時間の差分表示を維持',()=>{
 const base={name:'従業員A',start:540,end:780};
 assert.equal(shiftLabel({...base,end:840},1),'従業員A（〜14:00）');
 assert.equal(shiftLabel({...base,start:600},1),'従業員A（10:00〜）');
 assert.equal(shiftLabel({...base,start:600,end:840},1),'従業員A（10:00〜14:00）');
 assert.equal(shiftLabel({...base,start:1320,end:1500},4),'従業員A（〜1:00）');
 assert.equal(shiftLabel(base,1),'従業員A');
});

test('深夜勤務と不正な時間入力を判定',()=>{
 assert.deepEqual(workingTimes('22:00','01:00'),{start:1320,end:1500});
 assert.deepEqual(workingTimes('22:00','06:00'),{start:1320,end:1800});
 assert.deepEqual(workingTimes('01:00','05:00'),{start:1500,end:1740});
 for(const pair of [['13:00','09:00'],['09:00','09:00'],['','13:00'],['25:00','06:00']])assert.throws(()=>workingTimes(...pair));
});

test('翌週作成では従業員3段だけ複製し、5段目と備考はコピーしない',()=>{
 const s=initialState(),d=s.weeks[s.current].days[0];
 d.shifts[2][1]=makeShift(s.employees[0],1,600,840);
 d.extras[0]={type:'training',employeeId:s.employees[0].id,name:'従業員A',start:360,end:540};
 d.extras[1]={type:'task',text:'棚卸し',start:540,end:780};
 d.notes='前週限定';
 const next=addDays(s.current,7);
 assert.equal(ensureWeek(s,next),true);
 assert.deepEqual(s.weeks[next].days[0].shifts,d.shifts);
 assert.deepEqual(s.weeks[next].days[0].extras,Array(5).fill(null));
 assert.equal(s.weeks[next].days[0].notes,'');
});

test('作成済み週は元週と独立し再訪でも上書きしない',()=>{
 const s=initialState(),next=addDays(s.current,7);
 ensureWeek(s,next);
 s.weeks[s.current].days[0].shifts[0][0].name='変更後';
 assert.equal(s.weeks[next].days[0].shifts[0][0].name,'従業員A');
 s.weeks[next].days[0].notes='残す';
 assert.equal(ensureWeek(s,next),false);
 assert.equal(s.weeks[next].days[0].notes,'残す');
});

test('登録済みシフトは従業員の改名・削除後も名前を保持',()=>{
 const s=initialState();
 s.employees[0].name='変更後';
 s.employees.splice(0,1);
 assert.equal(s.weeks[s.current].days[0].shifts[0][0].name,'従業員A');
});

test('同じ従業員の勤務時間重複だけを検出し、隣接時間と編集中セルは除外する',()=>{
 const s=initialState(),employee=s.employees[0];
 const day={shifts:Array.from({length:3},()=>Array(5).fill(null))};
 day.shifts[0][0]=makeShift(employee,0);
 const overlapping=makeShift(employee,0,480,600);
 assert.equal(employeeShiftConflicts(day,overlapping).length,1);
 const adjacent=makeShift(employee,0,540,600);
 assert.equal(employeeShiftConflicts(day,adjacent).length,0);
 const other=makeShift(s.employees[1],0,480,600);
 assert.equal(employeeShiftConflicts(day,other).length,0);
 const editing=makeShift(employee,0,360,540);
 assert.equal(employeeShiftConflicts(day,editing,{row:0,band:0}).length,0);
});

test('週・月・年境界とうるう年を正しく扱う',()=>{
 assert.equal(monday('2027-01-01'),'2026-12-28');
 assert.equal(addDays('2026-12-28',7),'2027-01-04');
 assert.equal(addDays('2028-02-28',1),'2028-02-29');
});

test('祝日・振替休日・土日・未収録年の色判定を維持',()=>{
 assert.equal(dayInfo('2026-09-21').color,'red');
 assert.equal(dayInfo('2026-09-22').holiday,'国民の休日');
 assert.equal(dayInfo('2026-05-06').holiday,'振替休日');
 assert.equal(dayInfo('2026-09-26').color,'blue');
 assert.equal(dayInfo('2026-09-27').color,'red');
 assert.equal(dayInfo('2028-01-01').supported,false);
});

test('公式CSVの新しい年を取り込み、未公表・欠損データでは更新を止める',()=>{
 const original=Object.entries(holidays).map(([date,name])=>`${date.replaceAll('-','/')},${['振替休日','国民の休日'].includes(name)?'休日':name}`);
 const nextYear=Object.entries(holidays).filter(([date])=>date.startsWith('2027-')).map(([date,name])=>`${date.replace('2027-','2028-').replaceAll('-','/')},${['振替休日','国民の休日'].includes(name)?'休日':name}`);
 const csv=['国民の祝日・休日月日,国民の祝日・休日名称',...original,...nextYear].join('\r\n');
 const {content,years}=generateHolidays(csv);
 assert.deepEqual(years,[2026,2027,2028]);
 assert.match(content,/"2028-01-01": "元日"/);
 assert.equal(parseOfficialCsv(csv).get(2028).size,nextYear.length);
 assert.throws(()=>generateHolidays(['国民の祝日・休日月日,国民の祝日・休日名称',...original,...nextYear.slice(0,3)].join('\n')),/未公表または不完全/);
 assert.throws(()=>generateHolidays(original.filter(row=>!row.startsWith('2026/05/06,')).join('\n')),/既存の祝日と公式データが異なります/);
});

test('祝日更新後はオフライン用キャッシュの版番号を進める',()=>{
 assert.equal(nextCacheVersion("const CACHE=CACHE_PREFIX+'v99';"),"const CACHE=CACHE_PREFIX+'v100';");
 assert.throws(()=>nextCacheVersion("const CACHE='unknown';"),/版が見つかりません/);
});

test('初期データは7日・5帯・従業員3段の構造を維持',()=>{
 const s=initialState();
 assert.equal(s.employees.length,10);
 assert.equal(s.weeks[s.current].days.length,7);
 assert.equal(s.weeks[s.current].days[0].shifts.length,3);
 assert.equal(s.weeks[s.current].days[0].shifts.every(row=>row.length===5),true);
});

test('フルネームとシフト表名を分離し旧データも互換',()=>{
 const e={id:'x',name:'山田 太郎',shiftName:'山田'};
 assert.equal(employeeShiftName(e),'山田');
 assert.equal(makeShift(e,1).name,'山田');
 delete e.shiftName;
 assert.equal(employeeShiftName(e),'山田 太郎');
 assert.equal(makeShift(e,1).name,'山田 太郎');
});

test('固定作業・不定期作業の時間差分表記を維持',()=>{
 assert.equal(timedTextLabel('掃除',bands[1].start,bands[1].end,1),'掃除');
 assert.equal(timedTextLabel('掃除',600,bands[1].end,1),'掃除（10:00〜）');
 assert.equal(timedTextLabel('掃除',600,720,1),'掃除（10:00〜12:00）');
 const fixed={text:'売上日報',days:[1,3],start:600,end:720};
 assert.equal(fixedTextAt(fixed,'2026-09-21',1),'売上日報（10:00〜12:00）');
 assert.equal(fixedTextAt(fixed,'2026-09-22',1),'');
});

test('旧形式の固定作業は時間帯全体として互換性を維持',()=>{
 assert.deepEqual(fixedSetting('売上日報',1),{text:'売上日報',days:[1,2,3,4,5,6,0],start:540,end:780});
 assert.equal(fixedTextAt('売上日報','2026-09-21',1),'売上日報');
});

test('固定作業・トレーニング・不定期作業の新旧時間形式を検証',()=>{
 const root=migrate(),s=root.stores[0],day=s.weeks[s.current].days[0];
 s.fixed[0]={text:'掃除',days:[1],start:390,end:480};
 day.extras[0]={type:'training',employeeId:s.employees[0].id,name:'従業員A',start:390,end:480};
 day.extras[1]={type:'task',text:'棚卸し',start:600,end:720};
 assert.equal(validateRoot(root),root);
 delete day.extras[0].start;delete day.extras[0].end;
 delete day.extras[1].start;delete day.extras[1].end;
 assert.equal(validateRoot(root),root);
});

test('不正な作業時刻を拒否',()=>{
 const root=migrate(),s=root.stores[0],day=s.weeks[s.current].days[0];
 s.fixed[0]={text:'掃除',days:[1],start:500,end:400};
 assert.throws(()=>validateRoot(root));
 s.fixed[0]='';
 day.extras[0]={type:'task',text:'棚卸し',start:700,end:600};
 assert.throws(()=>validateRoot(root));
});

test('複数店舗移行後も店舗ごとのデータは独立',()=>{
 const root=migrate(),first=root.stores[0],second=newStore('駅前店',first.current,'second');
 root.stores.push(second);
 second.employees.push({id:'x',name:'別店舗',hidden:false});
 second.fixed[0]={text:'掃除',days:[1],start:360,end:480};
 second.weeks[second.current].days[0].notes='別店舗備考';
 assert.equal(first.employees.length,10);
 assert.equal(first.fixed[0],'');
 assert.equal(first.weeks[first.current].days[0].notes,'');
 assert.equal(validateRoot(root),root);
});

test('バックアップで氏名・追加情報・作業時間・選択店舗を保持',()=>{
 const root=migrate(),s=root.stores[0],e=s.employees[0];
 Object.assign(e,{name:'山田 太郎',shiftName:'山田　太郎',employeeNumber:'0012',hireDate:'2026-09-01',birthDate:'1990-01-01'});
 s.fixed[0]={text:'掃除',days:[1,3],start:390,end:480};
 s.weeks[s.current].days[0].extras[0]={type:'training',employeeId:e.id,name:e.shiftName,start:390,end:480};
 s.weeks[s.current].days[0].extras[1]={type:'task',text:'棚卸し',start:600,end:720};
 root.stores.push(newStore('駅前店',s.current,'second'));root.activeStoreId='second';
 assert.deepEqual(parseBackup(backupText(root)),root);
});

test('破損・未対応・重複店舗・不正日付をバックアップ検証で拒否',()=>{
 const original=migrate();
 for(const mutate of [
  r=>r.version=99,
  r=>r.activeStoreId='missing',
  r=>r.stores.push(structuredClone(r.stores[0])),
  r=>r.stores[0].weeks[r.stores[0].current].days.pop(),
  r=>r.stores[0].current='2026-02-30'
 ]){
  const draft=structuredClone(original);mutate(draft);
  assert.throws(()=>parseBackup(JSON.stringify({format:'shift-ipad-backup',version:1,data:draft})));
 }
 assert.throws(()=>parseBackup('{'));
 assert.throws(()=>parseBackup(JSON.stringify(original)));
});

function birthdayRoot(){
 const r=migrate(),e=r.stores[0].employees[0];
 Object.assign(e,{birthDate:'1990-10-01',hireDate:'2025-09-24'});
 return r;
}

test('誕生日通知は入社1周年・7日前・当日の境界を守る',()=>{
 const r=birthdayRoot();
 assert.equal(birthdayNotices(r,'2026-09-23').length,0);
 assert.equal(birthdayNotices(r,'2026-09-24')[0].days,7);
 assert.equal(birthdayNotices(r,'2026-10-01')[0].days,0);
 assert.equal(birthdayNotices(r,'2026-10-02').length,0);
});

test('誕生日通知は年越し・うるう年・日本時間を扱う',()=>{
 const r=birthdayRoot(),e=r.stores[0].employees[0];
 e.birthDate='1990-01-02';
 assert.equal(birthdayNotices(r,'2026-12-26')[0].days,7);
 e.birthDate='1992-02-29';e.hireDate='2024-02-29';
 assert.equal(birthdayNotices(r,'2025-02-28')[0].days,0);
 assert.equal(japanToday(new Date('2026-09-23T15:00:00Z')),'2026-09-24');
});

test('暗号化バックアップは復号後に元データと一致',async()=>{
 const plain=backupText(migrate());
 const encrypted=await encryptBackupText(plain,'test-pass-123','2026-09-25T00:00:00.000Z');
 assert.equal(await decryptBackupText(encrypted,'test-pass-123'),plain);
 const info=encryptedBackupInfo(encrypted);
 assert.equal(info.algorithm,'AES-256-GCM');
 assert.equal(info.kdf,'PBKDF2-HMAC-SHA-256');
 assert.equal(info.iterations,600000);
 assert.equal(isEncryptedBackupText(encrypted),true);
});

test('暗号化ファイルに元データの従業員名を平文で残さない',async()=>{
 const root=migrate();root.stores[0].employees[0].name='機密テスト氏名';
 const encrypted=await encryptBackupText(backupText(root),'test-pass-123');
 assert.equal(encrypted.includes('機密テスト氏名'),false);
});

test('8文字未満のパスワードを拒否',async()=>{
 await assert.rejects(()=>encryptBackupText('test','1234567'));
});

test('誤ったパスワードと暗号文改ざんを拒否',async()=>{
 const encrypted=await encryptBackupText('secret-data','correct88');
 await assert.rejects(()=>decryptBackupText(encrypted,'wrong888'));
 const data=JSON.parse(encrypted);
 const chars=data.ciphertext.split('');
 chars[10]=chars[10]==='A'?'B':'A';
 data.ciphertext=chars.join('');
 await assert.rejects(()=>decryptBackupText(JSON.stringify(data),'correct88'));
});

test('Service Workerの更新安全策を維持',()=>{
 const sw=readFileSync(new URL('../sw.js',import.meta.url),'utf8');
 assert.match(sw,/skipWaiting\(\)/);
 assert.match(sw,/caches\.keys\(\)/);
 assert.match(sw,/CACHE_PREFIX/);
 assert.match(sw,/clients\.claim\(\)/);
});

test('保存失敗時のロールバック処理を維持',()=>{
 const manager=readFileSync(new URL('../state-manager.js',import.meta.url),'utf8');
 assert.match(manager,/function persistChange\(/);
 assert.match(manager,/const before=JSON\.stringify\(root\)/);
 assert.match(manager,/restoreSnapshot\(before,beforeBaseline,beforeUndo\)/);
 assert.match(manager,/if\(save\(edit,sync\)\)return true/);
});

test('HTML印刷後の画面復帰処理を維持',()=>{
 const app=readFileSync(new URL('../app.js',import.meta.url),'utf8');
 assert.match(app,/schedulePrintRecovery/);
 assert.match(app,/addEventListener\('afterprint',finishPrint\)/);
 assert.match(app,/addEventListener\('visibilitychange'/);
});

test('シフトデータを外部の実験的ブラウザー機能へ公開しない',()=>{
 const app=readFileSync(new URL('../app.js',import.meta.url),'utf8');
 assert.equal(app.includes('document.modelContext'),false);
 assert.equal(app.includes('read_visible_shift_week'),false);
});

test('シフトデータの書き込み経路をstate-managerへ共通化',()=>{
 const app=readFileSync(new URL('../app.js',import.meta.url),'utf8');
 const manager=readFileSync(new URL('../state-manager.js',import.meta.url),'utf8');
 const backup=readFileSync(new URL('../backup-dialog.js',import.meta.url),'utf8');
 const birthdayUi=readFileSync(new URL('../birthday-ui.js',import.meta.url),'utf8');
 assert.equal(app.includes('function writeRoot('),false);
 assert.equal(app.includes('function persistChange('),false);
 assert.match(manager,/function writeRoot\(/);
 assert.match(manager,/function replaceRoot\(/);
 assert.equal((manager.match(/storage\.setItem\(storageKey,/g)||[]).length,1);
 assert.match(manager,/function save\(edit=true,sync=edit,trackConfirmation=true\)/);
 assert.match(manager,/replaceRoot\(candidate,\{edit:false,sync:true,trackConfirmation:true,success:'直前の操作を取り消しました'\}\)/);
 assert.match(birthdayUi,/replaceRoot\(candidate,\{edit:false,sync:false,success:'誕生日の確認済みを保存しました'\}\)/);
 assert.match(backup,/replaceRoot\(candidate,\{edit:false,sync:true,allowStorageError:true,success:'全店舗を復元しました'\}\)/);
});

test('別タブ更新を検知したらstate-managerが保存を停止する',()=>{
 const app=readFileSync(new URL('../app.js',import.meta.url),'utf8');
 const manager=readFileSync(new URL('../state-manager.js',import.meta.url),'utf8');
 assert.match(app,/addEventListener\('storage'/);
 assert.match(app,/stateManager\.handleStorageEvent\(event\)/);
 assert.match(manager,/externalChangeDetected/);
 assert.match(manager,/安全のため保存を停止しています/);
});


test('従業員管理UIをapp.jsから分離し、トレーニング1か月判定を維持',async()=>{
 const app=readFileSync(new URL('../app.js',import.meta.url),'utf8');
 const employeeUi=readFileSync(new URL('../employee-dialog.js',import.meta.url),'utf8');
 assert.match(app,/import \{createEmployeeUi,withinFirstMonth\} from '\.\/employee-dialog\.js'/);
 assert.equal(app.includes('function openEmployees(){'),false);
 assert.equal(app.includes('function employeeForm('),false);
 assert.match(employeeUi,/export function createEmployeeUi\(/);
 assert.match(employeeUi,/名前・シフト表名・従業員番号/);

 const {withinFirstMonth}=await import('../employee-dialog.js');
 const employee={hireDate:'2026-09-10'};
 assert.equal(withinFirstMonth(employee,'2026-10-10'),true);
 assert.equal(withinFirstMonth(employee,'2026-10-11'),false);
 assert.equal(withinFirstMonth({},'2026-09-10'),false);
});


test('シフト表下の案内文と通常保存メッセージを表示しない',()=>{
 const html=readFileSync(new URL('../index.html',import.meta.url),'utf8');
 const manager=readFileSync(new URL('../state-manager.js',import.meta.url),'utf8');
 assert.equal(html.includes('空欄・名前をタップして編集'),false);
 assert.equal(html.includes('データはこのブラウザーに保存されます。初回表示はサンプルです。'),false);
 assert.equal(html.includes('この端末に保存</span>'),false);
 assert.match(html,/id="save-status"[^>]*hidden/);
 assert.match(manager,/function writeRoot\(candidate,\{edit=true,sync=edit,allowStorageError=false,allowCloudConflict=false,notifySaved=true,trackConfirmation=false,success=''\}=\{\}\)/);
 assert.equal(manager.includes("success='この端末に保存しました'"),false);
});


test('state-managerは保存・Undo・競合を一元管理',async()=>{
 const {createStateManager}=await import('../state-manager.js');
 const data=new Map();
 const storage={
  getItem:key=>data.has(key)?data.get(key):null,
  setItem:(key,value)=>data.set(key,value)
 };
 const statuses=[];
 let undoAvailable=false;
 let rollbackCount=0;
 const savedEvents=[];
 const manager=createStateManager({
  storage,
  onStatus:text=>statuses.push(text),
  onUndoChange:value=>{undoAvailable=value;},
  onRollback:()=>{rollbackCount++;},
  onSaved:(_root,meta)=>savedEvents.push(meta)
 });

 const state=manager.getState();
 const originalName=state.store;
 assert.equal(manager.persistChange(()=>{state.store='変更店';}),true);
 assert.equal(manager.getState().store,'変更店');
 assert.equal(undoAvailable,true);
 assert.deepEqual(savedEvents.at(-1),{edit:true,sync:true});

 assert.equal(manager.undoLast().ok,true);
 assert.deepEqual(savedEvents.at(-1),{edit:false,sync:true});
 assert.equal(manager.getState().store,originalName);
 assert.equal(undoAvailable,false);

 manager.handleStorageEvent({key:'shift-ipad-stores-v2'});
 assert.equal(manager.persistChange(()=>{manager.getState().store='競合変更';}),false);
 assert.equal(manager.getState().store,originalName);
 assert.equal(rollbackCount,1);
 assert.match(statuses.at(-1),/安全のため保存を停止/);

 const cloudData=new Map(data);
 const cloudStorage={
  getItem:key=>cloudData.has(key)?cloudData.get(key):null,
  setItem:(key,value)=>cloudData.set(key,value)
 };
 let cloudBlockedMessage='';
 const cloudManager=createStateManager({
  storage:cloudStorage,
  onCloudConflictBlocked:message=>{cloudBlockedMessage=message;}
 });
 const cloudOriginalName=cloudManager.getState().store;
 cloudManager.setCloudConflict();
 assert.equal(cloudManager.persistChange(()=>{cloudManager.getState().store='クラウド競合変更';}),false);
 assert.equal(cloudManager.getState().store,cloudOriginalName);
 assert.match(cloudBlockedMessage,/クラウドの最新データを読み込んでください/);
});

test('state-managerはlocalStorage書き込み失敗時に変更前へ戻す',async()=>{
 const {createStateManager}=await import('../state-manager.js');
 const data=new Map();
 let fail=false;
 const storage={
  getItem:key=>data.has(key)?data.get(key):null,
  setItem:(key,value)=>{if(fail)throw Error('quota');data.set(key,value);}
 };
 let rollbackCount=0;
 const manager=createStateManager({storage,onRollback:()=>{rollbackCount++;}});
 const before=manager.getState().store;
 fail=true;
 assert.equal(manager.persistChange(()=>{manager.getState().store='保存失敗';}),false);
 assert.equal(manager.getState().store,before);
 assert.equal(rollbackCount,1);
});


test('店舗管理UIと店舗切り替えをapp.jsから分離する',()=>{
 const app=readFileSync(new URL('../app.js',import.meta.url),'utf8');
 const storeUi=readFileSync(new URL('../store-dialog.js',import.meta.url),'utf8');
 assert.match(app,/import \{createStoreUi\} from '\.\/store-dialog\.js'/);
 assert.equal(app.includes('function openStores(){'),false);
 assert.match(app,/const \{openStores,selectStore\}=createStoreUi\(/);
 assert.match(app,/\$\('#store'\)\.onchange=e=>selectStore\(e\.target\.value\)/);
 assert.match(storeUi,/export function createStoreUi\(/);
 assert.match(storeUi,/function openStores\(\)/);
 assert.match(storeUi,/function selectStore\(id\)/);
 assert.match(storeUi,/同じ店名が登録されています/);
 assert.match(storeUi,/重複しない店名を入力してください/);
});


test('誕生日通知UIをapp.jsから分離する',()=>{
 const app=readFileSync(new URL('../app.js',import.meta.url),'utf8');
 const birthdayUi=readFileSync(new URL('../birthday-ui.js',import.meta.url),'utf8');
 assert.match(app,/import \{createBirthdayUi\} from '\.\/birthday-ui\.js'/);
 assert.equal(app.includes('function renderBirthdays(){'),false);
 assert.match(app,/const \{renderBirthdays,showStartupBirthdayPopup\}=createBirthdayUi\(/);
 assert.match(birthdayUi,/export function createBirthdayUi\(/);
 assert.match(birthdayUi,/誕生日のお知らせ/);
 assert.match(birthdayUi,/giftHost\.querySelector\('h2'\)\.textContent='従業員リスト'/);
});

test('従業員リストは生年月日未登録・非表示を含む全在籍者を並べ、入社1年以上だけプレゼント対象にする',async()=>{
 const {birthdayGiftChecklist}=await import('../birthdays.js');
 const root={
  birthdayGiftDelivered:[],
  stores:[{
   id:'s1',store:'店舗A',employees:[
    {id:'e1',name:'対象A',hidden:false,birthDate:'1990-12-01',hireDate:'2025-10-01'},
    {id:'e2',name:'一年未満B',hidden:false,birthDate:'1990-09-01',hireDate:'2025-10-01'},
    {id:'e3',name:'入社日なしC',hidden:false,birthDate:'1990-11-01',hireDate:''},
    {id:'e4',name:'非表示D',hidden:true,birthDate:'1990-08-01',hireDate:'2020-01-01'},
    {id:'e5',name:'生年月日なしE',hidden:false,birthDate:'',hireDate:'2020-01-01'}
   ]
  }]
 };
 const list=birthdayGiftChecklist(root,2026);
 assert.deepEqual(list.map(item=>item.name),['非表示D','一年未満B','入社日なしC','対象A','生年月日なしE']);
 assert.equal(list.find(item=>item.name==='対象A').eligible,true);
 assert.equal(list.find(item=>item.name==='一年未満B').eligible,false);
 assert.equal(list.find(item=>item.name==='入社日なしC').eligibilityReason,'hireDateMissing');
 assert.equal(list.find(item=>item.name==='非表示D').hidden,true);
 assert.equal(list.find(item=>item.name==='非表示D').eligible,true);
 assert.equal(list.find(item=>item.name==='生年月日なしE').eligibilityReason,'birthDateMissing');
 assert.equal(list.find(item=>item.name==='生年月日なしE').birthday,'');

 const target=list.find(item=>item.name==='対象A');
 root.birthdayGiftDelivered=[target.key];
 assert.equal(birthdayGiftChecklist(root,2026).find(item=>item.name==='対象A').delivered,true);
 assert.equal(birthdayGiftChecklist(root,2027).find(item=>item.name==='対象A').delivered,false);
});

test('誕生日プレゼント渡し済み情報を保存データとして検証する',()=>{
 const root=migrate(initialState());
 root.birthdayGiftDelivered=['["first-store","employee-1","2026-12-01"]'];
 root.birthdayGiftDeliveryStores={[root.birthdayGiftDelivered[0]]:{storeId:'first-store',storeName:'A店'}};
 assert.doesNotThrow(()=>validateRoot(root));
 root.birthdayGiftDeliveryStores={[root.birthdayGiftDelivered[0]]:{storeId:123,storeName:'A店'}};
 assert.throws(()=>validateRoot(root));
 root.birthdayGiftDeliveryStores={};
 root.birthdayGiftDelivered=[123];
 assert.throws(()=>validateRoot(root));
});


test('誕生日管理は設定画面へ直接表示せず従業員リストから専用ページを開く',()=>{
 const html=readFileSync(new URL('../index.html',import.meta.url),'utf8');
 const app=readFileSync(new URL('../app.js',import.meta.url),'utf8');
 assert.match(html,/<button id="birthday-list">従業員リスト<\/button>/);
 assert.match(html,/<section id="birthday-page"[^>]*hidden/);
 const settingsStart=html.indexOf('<section id="settings-page"');
 const birthdayPageStart=html.indexOf('<section id="birthday-page"');
 const settingsMarkup=html.slice(settingsStart,birthdayPageStart);
 assert.equal(settingsMarkup.includes('id="birthday-gifts"'),false);
 assert.match(app,/\$\('#birthday-list'\)\.onclick=\(\)=>\{location\.hash='birthdays';\}/);
 assert.match(app,/\$\('#birthday-back'\)\.onclick=\(\)=>\{location\.hash='settings';\}/);
});


test('iPad印刷の空白2ページ目を防ぐためA4横1ページ内に固定する',()=>{
 const css=readFileSync(new URL('../style.css',import.meta.url),'utf8');
 assert.match(css,/@page\{size:A4 landscape;margin:0\}/);
 assert.match(css,/html\{[\s\S]*width:297mm;height:206mm;overflow:hidden/);
 assert.match(css,/body\.print-layout\{[\s\S]*width:297mm;height:206mm[\s\S]*overflow:hidden[\s\S]*padding:8mm/);
 assert.match(css,/page-break-after:avoid/);
 assert.match(css,/page-break-inside:avoid/);
 // シフト表の印刷寸法は維持。
 assert.match(css,/body\.print-layout #schedule tbody tr,body\.print-layout #schedule td\.slot\{height:5\.0mm\}/);
 assert.match(css,/body\.print-layout #schedule td\.employee-slot button\{font-size:9\.5pt!important\}/);
 // 印刷時のセル文字は通常画面と同様に縦中央へ置き、長音・波ダッシュが上寄りにならない。
 assert.match(css,/body\.print-layout #schedule td\.slot button\{[^}]*display:flex[^}]*align-items:center[^}]*justify-content:center/);
 // 印刷プレビューでは用紙の左右に見た目上の余白を確保する。
 assert.match(css,/\.preview-stage\{[^}]*margin:18px 36px 24px/);
});


test('iPad印刷は自動URL・日時用のpage余白をなくしつつv54相当の印刷領域を維持する',()=>{
 const css=readFileSync(new URL('../style.css',import.meta.url),'utf8');
 assert.match(css,/@page\{size:A4 landscape;margin:0\}/);
 assert.match(css,/body\.print-layout\{[\s\S]*box-sizing:border-box[\s\S]*width:297mm;height:206mm[\s\S]*padding:8mm/);
 assert.doesNotMatch(css,/body\.print-layout\{[^}]*display:flex/);
 assert.match(css,/body\.print-layout main\{[^}]*width:281mm/);
 // シフト表本体の寸法は変更しない。
 assert.match(css,/body\.print-layout #schedule tbody tr,body\.print-layout #schedule td\.slot\{height:5\.0mm\}/);
 assert.match(css,/body\.print-layout #schedule td\.employee-slot button\{font-size:9\.5pt!important\}/);
});


test('印刷時の行高を5.0mmへ広げ、A4横1ページ用の印刷仕様を維持する',()=>{
 const css=readFileSync(new URL('../style.css',import.meta.url),'utf8');
 assert.match(css,/body\.print-layout #schedule tbody tr,body\.print-layout #schedule td\.slot\{height:5\.0mm\}/);
 assert.match(css,/tbody tr\{height:25px\}/);
});

test('シフト作成ページと設定ページに作業取り消しボタンを表示しない',()=>{
 const html=readFileSync(new URL('../index.html',import.meta.url),'utf8');
 assert.doesNotMatch(html,/data-undo/);
 assert.doesNotMatch(html,/直前の操作を取り消す/);
 assert.doesNotMatch(html,/取り消しは直前の1回です/);
});

test('印刷出力は左25mm・右15mmの綴じ代を取り、記号位置とヘッダー配置を維持する',()=>{
 const pdf=readFileSync(new URL('../print-pdf.js',import.meta.url),'utf8');
 const css=readFileSync(new URL('../style.css',import.meta.url),'utf8');
 const app=readFileSync(new URL('../app.js',import.meta.url),'utf8');
 assert.match(pdf,/const PRINT_MARGIN_LEFT_MM=25;/);
 assert.match(pdf,/const PRINT_MARGIN_RIGHT_MM=15;/);
 assert.match(pdf,/const PRINT_WIDTH_MM=PAGE_WIDTH_MM-PRINT_MARGIN_LEFT_MM-PRINT_MARGIN_RIGHT_MM;/);
 assert.match(pdf,/const left=PRINT_MARGIN_LEFT_MM\*canvas\.width\/PAGE_WIDTH_MM;/);
 assert.match(pdf,/const lineMetrics=ctx\.measureText\('国Ag'\)/);
 assert.doesNotMatch(pdf,/ctx\.measureText\(glyph\)/);
 assert.match(css,/@media print\{[\s\S]*body\.print-layout main\{[\s\S]*margin-left:17mm;[\s\S]*transform:scale\(\.9145907473\)/);
 assert.match(css,/body\.print-layout \.paper-header\{[^}]*align-items:flex-end/);
 assert.match(css,/body\.print-layout #store-name\{[^}]*font-size:22pt[^}]*font-weight:700/);
 assert.match(css,/body\.print-layout #paper-period\{[^}]*font-size:10pt/);
 assert.match(app,/margin-left:25mm!important;transform:scale\(\.9145907473\)/);
});


test('週操作と設定の戻る操作を店名右側の共通ヘッダーへ配置する',()=>{
 const html=readFileSync(new URL('../index.html',import.meta.url),'utf8');
 const app=readFileSync(new URL('../app.js',import.meta.url),'utf8');
 const header=html.slice(html.indexOf('<header class="appbar no-print">'),html.indexOf('</header>')+9);
 const shift=html.slice(html.indexOf('<main id="shift-page">'),html.indexOf('</main>')+7);
 const settings=html.slice(html.indexOf('<section id="settings-page"'),html.indexOf('<section id="birthday-page"'));
 assert.match(header,/<select id="store"[^>]*><\/select><\/div><div class="appbar-context">/);
 assert.match(header,/id="header-week-nav"/);
 assert.match(header,/id="prev"/);
 assert.match(header,/id="week-label"/);
 assert.match(header,/id="next"/);
 assert.match(header,/id="today"/);
 assert.match(header,/id="settings-back" hidden/);
 assert.doesNotMatch(shift,/class="controls no-print"/);
 assert.doesNotMatch(settings,/<button id="settings-back"/);
 assert.match(app,/\$\('#header-week-nav'\)\.hidden=subpage/);
 assert.match(app,/\$\('#settings-back'\)\.hidden=!settings/);
});


test('狭い画面でも設定の戻るボタンは店名右側の同じヘッダー行を維持する',()=>{
 const css=readFileSync(new URL('../style.css',import.meta.url),'utf8');
 const app=readFileSync(new URL('../app.js',import.meta.url),'utf8');
 assert.match(css,/\.appbar-context\.settings-context\{order:initial;width:auto;overflow:visible/);
 assert.match(app,/classList\.toggle\('settings-context',settings\)/);
});


test('設定ヘッダーの店舗名とシフト表に戻るボタンは同じ44px高で揃える',()=>{
 const css=readFileSync(new URL('../style.css',import.meta.url),'utf8');
 assert.match(css,/\.appbar \.brand #store\{height:44px;min-height:44px\}/);
 assert.match(css,/\.appbar-context\.settings-context\{height:44px;align-items:center\}/);
 assert.match(css,/\.appbar-context\.settings-context #settings-back\{[\s\S]*height:44px;min-height:44px[\s\S]*display:inline-flex[\s\S]*align-items:center/);
});


test('スマホ版だけ週の日付表示を非表示にする',()=>{
 const css=readFileSync(new URL('../style.css',import.meta.url),'utf8');
 assert.match(css,/@media\(max-width:700px\)\{[\s\S]*\.appbar-context #week-label\{display:none\}/);
 assert.match(css,/\.appbar-context #week-label\{white-space:nowrap;font-size:14px;color:var\(--ui-ink\)\}/);
});


test('印刷シフト表左上の店舗名を22ptで強調する',()=>{
 const css=readFileSync(new URL('../style.css',import.meta.url),'utf8');
 assert.match(css,/body\.print-layout #store-name\{[^}]*font-size:22pt[^}]*font-weight:700[^}]*line-height:1/);
 assert.match(css,/body\.print-layout #paper-period\{[^}]*font-size:10pt/);
 assert.match(css,/body\.print-layout \.paper-header\{[^}]*align-items:flex-end/);
});


test('印刷時の従業員名と時間は9.5ptを基準にする',()=>{
 const css=readFileSync(new URL('../style.css',import.meta.url),'utf8');
 assert.match(css,/body\.print-layout #schedule td\.employee-slot button\{font-size:9\.5pt!important\}/);
 assert.doesNotMatch(css,/\.employee-time\{font-size:/);
 assert.doesNotMatch(css,/body\.print-layout #schedule td\.employee-slot \.long\{font-size:7\.4pt!important\}/);
});

test('従業員リストは選択中の店舗の従業員だけを表示する',()=>{
 const birthdayUi=readFileSync(new URL('../birthday-ui.js',import.meta.url),'utf8');
 assert.match(birthdayUi,/birthdayGiftChecklist\(root,year\)\.filter\(entry=>entry\.storeId===root\.activeStoreId\)/);
});


test('iPadの従業員日付入力だけ独自カレンダーを使い、PC・iPhoneのtype=dateを維持する',()=>{
 const employee=readFileSync(new URL('../employee-dialog.js',import.meta.url),'utf8');
 const css=readFileSync(new URL('../style.css',import.meta.url),'utf8');
 assert.match(employee,/function isIPadDevice\(\)/);
 assert.match(employee,/\/iPad\/i\.test\(navigator\.userAgent/);
 assert.match(employee,/navigator\.platform\|\|''\)===\'MacIntel\'/);
 assert.match(employee,/const hired=el\('input',\{type:'date'/);
 assert.match(employee,/const birth=el\('input',\{type:'date'/);
 assert.match(employee,/const hiredControl=iPad\?ipadDateControl\(hired,'入社年月日'\):hired/);
 assert.match(employee,/const birthControl=iPad\?ipadDateControl\(birth,'生年月日'\):birth/);
 assert.match(css,/\.ipad-date-picker\{[\s\S]*grid-template-rows:auto minmax\(0,1fr\) auto/);
 assert.match(css,/\.ipad-date-picker-actions\{[\s\S]*border-top/);
});


test('店舗単位バックアップは選択店舗とその誕生日情報だけを含み、全店舗形式と旧形式を区別する',()=>{
 const root=migrate(),first=root.stores[0],second=newStore('駅前店',first.current,'second');
 root.stores.push(second);
 root.birthdayAcknowledgements=[
  JSON.stringify([first.id,first.employees[0].id,'2026-10-01']),
  JSON.stringify([second.id,'x','2026-11-01'])
 ];
 root.birthdayGiftDelivered=[
  JSON.stringify([first.id,first.employees[0].id,'2026-10-01']),
  JSON.stringify([second.id,'x','2026-11-01'])
 ];
 const one=parseBackupInfo(backupText(root,{scope:'store',storeId:first.id,exportedAt:'2026-09-27T00:00:00.000Z'}));
 assert.equal(one.scope,'store');
 assert.equal(one.data.stores.length,1);
 assert.equal(one.data.stores[0].id,first.id);
 assert.equal(one.data.birthdayAcknowledgements.length,1);
 assert.equal(one.data.birthdayGiftDelivered.length,1);
 const all=parseBackupInfo(backupText(root,{scope:'all',exportedAt:'2026-09-27T00:00:00.000Z'}));
 assert.equal(all.scope,'all');
 assert.equal(all.data.stores.length,2);
 const legacy=parseBackupInfo(JSON.stringify({format:'shift-ipad-backup',version:1,data:root}));
 assert.equal(legacy.scope,'all');
});

test('店舗単位復元は選択中店舗だけを置き換え他店舗と他店舗の誕生日情報を保持する',()=>{
 const root=migrate(),first=root.stores[0],second=newStore('駅前店',first.current,'second');
 root.stores.push(second);
 root.activeStoreId=first.id;
 second.weeks[second.current].days[0].notes='他店舗保持';
 root.birthdayAcknowledgements=[JSON.stringify([second.id,'x','2026-11-01'])];
 root.birthdayGiftDelivered=[JSON.stringify([second.id,'x','2026-11-01'])];

 const source=structuredClone(root);
 source.stores=[structuredClone(first)];
 source.activeStoreId=first.id;
 source.stores[0].store='復元店舗名';
 source.stores[0].weeks[source.stores[0].current].days[0].notes='店舗復元成功';
 source.birthdayAcknowledgements=[JSON.stringify([first.id,first.employees[0].id,'2026-10-01'])];
 source.birthdayGiftDelivered=[JSON.stringify([first.id,first.employees[0].id,'2026-10-01'])];

 const merged=mergeStoreBackup(root,source);
 assert.equal(merged.stores.find(s=>s.id===first.id).store,'復元店舗名');
 assert.equal(merged.stores.find(s=>s.id===first.id).weeks[first.current].days[0].notes,'店舗復元成功');
 assert.equal(merged.stores.find(s=>s.id===second.id).weeks[second.current].days[0].notes,'他店舗保持');
 assert.equal(merged.birthdayAcknowledgements.some(k=>JSON.parse(k)[0]===second.id),true);
 assert.equal(merged.birthdayGiftDelivered.some(k=>JSON.parse(k)[0]===second.id),true);
});

test('店舗バックアップのファイル名に店舗名を含め、全店舗ファイル名は従来表記を維持する',()=>{
 const backup=readFileSync(new URL('../backup-dialog.js',import.meta.url),'utf8');
 assert.match(backup,/シフト_\$\{safeFilenamePart\(currentStore\.store\)\}_\$\{stamp\}\.shiftbackup\.json/);
 assert.match(backup,/シフト全店舗_\$\{stamp\}\.shiftbackup\.json/);
 assert.match(backup,/この店舗をバックアップ/);
 assert.match(backup,/全店舗をバックアップ/);
 assert.match(backup,/この店舗に復元/);
 assert.match(backup,/確認したバックアップで全店舗を復元/);
});


test('復元用ファイル選択はiPadでshiftbackupを選べるようaccept制限を設けない',()=>{
 const backup=readFileSync(new URL('../backup-dialog.js',import.meta.url),'utf8');
 assert.match(backup,/const file=el\('input',\{type:'file'\}\);/);
 assert.doesNotMatch(backup,/accept:'\.shiftbackup/);
});


test('iPhoneで選択しやすいよう新規バックアップはjson拡張子で保存する',()=>{
 const backup=readFileSync(new URL('../backup-dialog.js',import.meta.url),'utf8');
 assert.match(backup,/\.shiftbackup\.json/);
 assert.doesNotMatch(backup,/\.shiftbackup`/);
});


test('iPadのトレーニング編集は従業員変更に余白を設け保存と削除を右下横並びにする',()=>{
 const app=readFileSync(new URL('../app.js',import.meta.url),'utf8');
 const css=readFileSync(new URL('../style.css',import.meta.url),'utf8');
 assert.match(app,/band=bands\[b\],ipad=isIpad\(\)/);
 assert.match(app,/if\(ipad\)change\.classList\.add\('training-employee-change'\)/);
 assert.match(app,/const actions=el\('div',\{class:'extra-ipad-actions'\}\)/);
 assert.match(app,/actions\.append\(save\)/);
 assert.match(app,/if\(existing\?\.type==='training'&&remove\)actions\.append\(remove\)/);
 assert.match(css,/\.training-employee-change\{margin-top:18px\}/);
 assert.match(css,/\.extra-ipad-actions\{[\s\S]*display:flex;[\s\S]*justify-content:flex-end;[\s\S]*gap:10px;[\s\S]*margin-top:24px/);
});

function sharedEmployeesFixture(){
 const root=migrate();
 const first=root.stores[0];
 first.employees[0].name='山田';
 first.employees[0].birthDate='1990-10-01';
 first.employees[0].hireDate='2020-01-01';
 const second=newStore('二号店',first.current,'second');
 second.employees=[{id:'local-2',name:'山田',birthDate:'1990-10-01',hireDate:'2020-01-01',hidden:false}];
 root.stores.push(second);
 return {root,first,second,employee:first.employees[0],other:second.employees[0]};
}

test('同名の別人は自動連携せず、明示的連携で誕生日とクオカードを共通化する',()=>{
 const {root,first,second,employee,other}=sharedEmployeesFixture();
 const before=birthdayNotices(root,'2026-09-27');
 assert.equal(before.filter(n=>n.name==='山田').length,2);
 const legacy=JSON.stringify([second.id,other.id,'2026-10-01']);
 root.birthdayGiftDelivered=[legacy];
 root.birthdayAcknowledgements=[legacy];
 linkEmployees(root,first.id,employee.id,second.id,other.id);
 validateRoot(root);
 assert.equal(employee.sharedId,other.sharedId);
 assert.equal(birthdayNotices(root,'2026-09-27').filter(n=>n.name==='山田').length,0);
 const gifts=birthdayGiftChecklist(root,2026).filter(n=>n.name==='山田');
 assert.equal(gifts.length,2);
 assert.equal(gifts[0].key,gifts[1].key);
 assert.equal(gifts.every(n=>n.delivered),true);
 assert.equal(first.weeks[first.current].days[0].shifts[0][0].name,'従業員A');
});

test('共通プロフィールの変更と連携解除は店舗固有の番号と過去のシフトを保つ',()=>{
 const {root,first,second,employee,other}=sharedEmployeesFixture();
 employee.employeeNumber='001';other.employeeNumber='002';
 employee.hireDate='2020-02-01';other.hireDate='2026-01-01';
 linkEmployees(root,first.id,employee.id,second.id,other.id);
 assert.equal(employee.hireDate,'2020-02-01');
 assert.equal(other.hireDate,'2026-01-01');
 assert.equal(birthdayGiftChecklist(root,2026).find(n=>n.employeeId===other.id).eligible,true);
 const oldKey=birthdayGiftChecklist(root,2026).find(n=>n.employeeId===employee.id).key;
 root.birthdayGiftDelivered=[oldKey];
 updateBirthdayKeys(root,employee,'1990-11-01');
 employee.birthDate='1990-11-01';employee.name='山田 改';employee.hireDate='2021-03-01';
 syncEmployeeProfile(root,employee);
 assert.equal(other.birthDate,'1990-11-01');
 assert.equal(other.name,'山田 改');
 assert.equal(other.employeeNumber,'002');
 assert.equal(employee.employeeNumber,'001');
 assert.equal(employee.hireDate,'2021-03-01');
 assert.equal(other.hireDate,'2026-01-01');
 assert.equal(birthdayGiftChecklist(root,2026).find(n=>n.employeeId===employee.id).delivered,true);
 assert.equal(birthdayGiftChecklist(root,2026).find(n=>n.employeeId===other.id).delivered,true);
 unlinkEmployee(root,first.id,employee.id);
 assert.equal(employee.sharedId,undefined);
 assert.equal(other.sharedId!==undefined,true);
 assert.equal(birthdayGiftChecklist(root,2026).find(n=>n.employeeId===employee.id).delivered,true);
 assert.equal(other.hireDate,'2026-01-01');
 assert.equal(birthdayGiftChecklist(root,2026).find(n=>n.employeeId===other.id).eligible,false);
 assert.equal(first.weeks[first.current].days[0].shifts[0][0].name,'従業員A');
});

test('連携先の一店舗が勤続1年以上なら各店舗でQUOカードをチェックできる',()=>{
 const {root,first,second,employee,other}=sharedEmployeesFixture();
 employee.hireDate='2020-01-01';other.hireDate='2026-01-01';
 linkEmployees(root,first.id,employee.id,second.id,other.id);
 let entries=birthdayGiftChecklist(root,2026).filter(n=>n.name==='山田');
 assert.equal(entries.length,2);
 assert.equal(entries.every(n=>n.eligible),true);
 assert.equal(entries[0].key,entries[1].key);
 root.birthdayGiftDelivered=[entries[0].key];
 entries=birthdayGiftChecklist(root,2026).filter(n=>n.name==='山田');
 assert.equal(entries.every(n=>n.delivered),true);
 other.hireDate='';
 assert.equal(birthdayGiftChecklist(root,2026).find(n=>n.employeeId===other.id).delivered,true);
 employee.hireDate='2026-01-01';
 assert.equal(birthdayGiftChecklist(root,2026).filter(n=>n.name==='山田').every(n=>!n.eligible&&!n.delivered),true);
});

test('店舗バックアップは連携情報を保ち、無関係な店舗への復元で誤連携しない',()=>{
 const {root,first,second,employee,other}=sharedEmployeesFixture();
 linkEmployees(root,first.id,employee.id,second.id,other.id);
 const key=birthdayGiftChecklist(root,2026).find(n=>n.employeeId===employee.id).key;
 root.birthdayGiftDelivered=[key];
 const backup=parseBackup(backupText(root,{scope:'store',storeId:first.id}));
 assert.deepEqual(backup.birthdayGiftDelivered,[key]);
 const restored=mergeStoreBackup(root,backup);
 assert.equal(restored.stores[0].employees[0].sharedId,other.sharedId);
 assert.equal(restored.birthdayGiftDelivered.includes(key),true);
 const different=structuredClone(root);
 different.stores[0].employees[0].id='unrelated-person';
 const safe=mergeStoreBackup(different,backup);
 assert.notEqual(safe.stores[0].employees[0].sharedId,other.sharedId);
 assert.equal(safe.birthdayGiftDelivered.some(k=>JSON.parse(k)[1]===safe.stores[0].employees[0].sharedId),true);
});

test('QUOカードを渡した店舗を保持し、連携・誕生日変更・解除・店舗復元でも追跡する',()=>{
 const {root,first,second,employee,other}=sharedEmployeesFixture();
 const legacy=JSON.stringify([first.id,employee.id,'2026-10-01']);
 root.birthdayGiftDelivered=[legacy];
 root.birthdayGiftDeliveryStores={[legacy]:{storeId:first.id,storeName:first.store}};
 linkEmployees(root,first.id,employee.id,second.id,other.id);
 let entries=birthdayGiftChecklist(root,2026).filter(n=>n.name==='山田');
 assert.equal(entries.every(n=>n.deliveredByStoreName===first.store),true);
 const backup=parseBackup(backupText(root,{scope:'store',storeId:first.id}));
 assert.equal(backup.birthdayGiftDeliveryStores[entries[0].key].storeId,first.id);
 const restored=mergeStoreBackup(root,backup);
 assert.equal(birthdayGiftChecklist(restored,2026).find(n=>n.storeId===second.id).deliveredByStoreName,first.store);
 updateBirthdayKeys(root,employee,'1990-11-01');
 employee.birthDate='1990-11-01';syncEmployeeProfile(root,employee);
 entries=birthdayGiftChecklist(root,2026).filter(n=>n.name==='山田');
 assert.equal(entries.every(n=>n.delivered&&n.deliveredByStoreId===first.id),true);
 unlinkEmployee(root,first.id,employee.id);
 assert.equal(birthdayGiftChecklist(root,2026).find(n=>n.storeId===first.id).deliveredByStoreName,first.store);
 assert.equal(birthdayGiftChecklist(root,2026).find(n=>n.storeId===second.id).deliveredByStoreName,first.store);
 const older=structuredClone(root);
 delete older.birthdayGiftDeliveryStores;
 assert.equal(birthdayGiftChecklist(older,2026).find(n=>n.storeId===first.id).deliveredByStoreName,'');
});


test('スマホ通常画面ではシフト内の薄い横罫線を1pxで明示表示する',()=>{
 const css=readFileSync(new URL('../style.css',import.meta.url),'utf8');
 assert.match(css,/@media screen and \(max-width:600px\), screen and \(orientation:landscape\) and \(max-height:500px\) and \(max-width:950px\) and \(pointer:coarse\)\{[\s\S]*#schedule tbody tr:nth-child\(5n\+2\)>td\.slot,[\s\S]*#schedule tbody tr:nth-child\(5n\+3\)>td\.slot,[\s\S]*#schedule tbody tr:nth-child\(5n\+4\)>td\.slot\{[\s\S]*border-top:1px solid #bbb/);
});


test('退職日は最終在籍日として扱い翌日から退職者になる',()=>{
 const employee={retirementDate:'2026-10-31'};
 assert.equal(employeeAvailableOn(employee,'2026-10-30'),true);
 assert.equal(employeeAvailableOn(employee,'2026-10-31'),true);
 assert.equal(employeeAvailableOn(employee,'2026-11-01'),false);
 assert.equal(employeeRetiredBy(employee,'2026-10-30'),false);
 assert.equal(employeeRetiredBy(employee,'2026-10-31'),false);
 assert.equal(employeeRetiredBy(employee,'2026-11-01'),true);
});

test('翌週コピーでは退職日を過ぎた従業員だけ除外し既存週は保持する',()=>{
 const root=migrate(),state=root.stores[0],employee=state.employees[0];
 const sourceKey=state.current;
 const source=state.weeks[sourceKey];
 source.days[0].shifts[0][0]=makeShift(employee,0);
 employee.retirementDate=addDays(source.days[0].date,7);
 const nextKey=addDays(sourceKey,7);
 ensureWeek(state,nextKey);
 assert.equal(state.weeks[nextKey].days[0].shifts[0][0]?.employeeId,employee.id);
 assert.equal(source.days[0].shifts[0][0]?.employeeId,employee.id);
 const laterKey=addDays(nextKey,7);
 ensureWeek(state,laterKey);
 assert.equal(state.weeks[laterKey].days[0].shifts[0][0],null);
 assert.equal(state.weeks[nextKey].days[0].shifts[0][0]?.employeeId,employee.id);
});

test('従業員編集は退職日を店舗固有情報として保存し従業員リストに在籍者と退職者タブを持つ',()=>{
 const employeeUi=readFileSync(new URL('../employee-dialog.js',import.meta.url),'utf8');
 const birthdayUi=readFileSync(new URL('../birthday-ui.js',import.meta.url),'utf8');
 const html=readFileSync(new URL('../index.html',import.meta.url),'utf8');
 assert.match(employeeUi,/const retirement=el\('input',\{type:'date',value:employee\?\.retirementDate\|\|''\}\)/);
 assert.match(employeeUi,/field\('退職日',retirementControl\)/);
 assert.match(employeeUi,/従業員番号・入社年月日・退職日は店舗ごとに管理します/);
 assert.match(employeeUi,/retirementDate:retirement\.value/);
 assert.match(birthdayUi,/employeeRetiredBy\(employee,today\)/);
 assert.match(birthdayUi,/entry\.retirementDate>=today/);
 assert.match(html,/id="employee-active-tab"[^>]*>在籍者<\/button>/);
 assert.match(html,/id="employee-retired-tab"[^>]*>退職者<\/button>/);
});


test('作成済み週へ前週の従業員3段だけを明示的に再コピーできる',()=>{
 const s=initialState(),source=s.current,next=addDays(source,7);
 ensureWeek(s,next);
 const target=s.weeks[next];
 target.days[0].shifts[0][0]=null;
 target.days[0].extras[0]={type:'task',text:'残す',start:360,end:540};
 target.days[0].notes='残す備考';
 s.weeks[source].days[0].shifts[0][0]=makeShift(s.employees[2],0);
 assert.equal(copyPreviousWeekEmployeeShifts(s,next),true);
 assert.equal(target.days[0].shifts[0][0].employeeId,s.employees[2].id);
 assert.equal(target.days[0].extras[0].text,'残す');
 assert.equal(target.days[0].notes,'残す備考');
});

test('明示的な前週コピーでも退職日を過ぎた従業員は除外する',()=>{
 const s=initialState(),employee=s.employees[0],next=addDays(s.current,7);
 ensureWeek(s,next);
 employee.retirementDate=addDays(s.current,6);
 assert.equal(copyPreviousWeekEmployeeShifts(s,next),true);
 assert.equal(s.weeks[next].days[0].shifts[0][0],null);
});

test('前週コピー用ボタンと上書き確認を備え、5段目と備考を変更しない説明を表示する',()=>{
 const html=readFileSync(new URL('../index.html',import.meta.url),'utf8');
 const app=readFileSync(new URL('../app.js',import.meta.url),'utf8');
 assert.match(html,/id="today"[\s\S]*id="copy-week"[^>]*aria-label="前週シフトをコピー"[\s\S]*前週シフトをコピー/);
 assert.match(app,/現在週の従業員①・②・予備従業員のシフトを、前週の内容で上書きします。不定期作業／トレーニングと備考は変更しません。コピーしますか？/);
 assert.match(app,/copyPreviousWeekEmployeeShifts\(state,state\.current\)/);
});


test('削除済み従業員は前週コピーで新しい週へ引き継がない',()=>{
 const s=initialState(),employee=s.employees[0],next=addDays(s.current,7);
 assert.equal(s.weeks[s.current].days[0].shifts[0][0]?.employeeId,employee.id);
 s.employees=s.employees.filter(item=>item.id!==employee.id);
 assert.equal(ensureWeek(s,next),true);
 assert.equal(s.weeks[next].days[0].shifts[0][0],null);
 assert.equal(s.weeks[s.current].days[0].shifts[0][0]?.employeeId,employee.id);
});


test('通常シフトの在籍判定は入社日から退職日までを対象にする',()=>{
 const employee={hireDate:'2026-10-10',retirementDate:'2026-10-31'};
 assert.equal(employeeAvailableOn(employee,'2026-10-09'),false);
 assert.equal(employeeAvailableOn(employee,'2026-10-10'),true);
 assert.equal(employeeAvailableOn(employee,'2026-10-31'),true);
 assert.equal(employeeAvailableOn(employee,'2026-11-01'),false);
 assert.equal(employeeAvailableOn({hireDate:'',retirementDate:''},'2026-10-01'),true);
});

test('前週コピーでは入社日前の従業員も新しい週から除外する',()=>{
 const s=initialState(),employee=s.employees[0],next=addDays(s.current,7);
 employee.hireDate=addDays(next,1);
 assert.equal(ensureWeek(s,next),true);
 assert.equal(s.weeks[next].days[0].shifts[0][0],null);
 assert.equal(s.weeks[next].days[1].shifts[0][0]?.employeeId,employee.id);
});


test('退職後または入社前の既存勤務は編集画面から再保存できない',()=>{
 const app=readFileSync(new URL('../app.js',import.meta.url),'utf8');
 const message='この従業員はこの日には在籍していないため保存できません。';
 assert.equal((app.match(new RegExp(message,'g'))||[]).length,2);
 assert.match(app,/employees\.find\(item=>item\.id===candidate\.employeeId\);if\(!employee\|\|!employeeAvailableOn\(employee,week\(\)\.days\[d\]\.date\)\)/);
 assert.match(app,/employees\.find\(item=>item\.id===draft\.employeeId\);if\(!employee\|\|!employeeAvailableOn\(employee,week\(\)\.days\[d\]\.date\)\)/);
});


test('在籍者UIは生年月日未登録と非表示状態を明示する',()=>{
 const ui=readFileSync(new URL('../birthday-ui.js',import.meta.url),'utf8');
 assert.match(ui,/entry\.birthday\?[^:]+:'—'/);
 assert.match(ui,/birthDateMissing'\?'生年月日未登録'/);
 assert.match(ui,/if\(entry\.hidden\)statusText\+='／非表示'/);
 assert.match(ui,/'在籍者はいません。'/);
});


test('退職予定者は誕生日当日に在籍する場合だけ通知する',()=>{
 const r=birthdayRoot(),e=r.stores[0].employees[0];
 e.retirementDate='2026-09-30';
 assert.equal(birthdayNotices(r,'2026-09-24').length,0);
 e.retirementDate='2026-10-01';
 assert.equal(birthdayNotices(r,'2026-09-24')[0].birthday,'2026-10-01');
});

test('QUOカード対象は誕生日当日の在籍状態も判定する',()=>{
 const r=birthdayRoot(),e=r.stores[0].employees[0];
 e.retirementDate='2026-09-30';
 let entry=birthdayGiftChecklist(r,2026,'2026-09-24').find(item=>item.employeeId===e.id);
 assert.equal(entry.eligible,false);
 assert.equal(entry.eligibilityReason,'notEmployedOnBirthday');
 e.retirementDate='2026-10-01';
 entry=birthdayGiftChecklist(r,2026,'2026-09-24').find(item=>item.employeeId===e.id);
 assert.equal(entry.eligible,true);
});

test('従業員リストは誕生日当日に在籍しない予定者を明示する',()=>{
 const ui=readFileSync(new URL('../birthday-ui.js',import.meta.url),'utf8');
 assert.match(ui,/notEmployedOnBirthday'\?'誕生日当日は在籍対象外'/);
});


test('バックアップの平文10MB・暗号化15MB制限を作成と復元で共通化する',()=>{
 assert.equal(MAX_BACKUP_PLAIN_BYTES,10000000);
 assert.equal(MAX_ENCRYPTED_BACKUP_BYTES,15000000);
 assert.throws(()=>parseBackupInfo('x'.repeat(MAX_BACKUP_PLAIN_BYTES+1)),/10MB以下/);
 const backupUi=readFileSync(new URL('../backup-dialog.js',import.meta.url),'utf8');
 assert.match(backupUi,/selected\.size>MAX_ENCRYPTED_BACKUP_BYTES/);
 const cryptoSource=readFileSync(new URL('../crypto-backup.js',import.meta.url),'utf8');
 assert.match(cryptoSource,/encoder\.encode\(text\)\.byteLength>MAX_ENCRYPTED_BACKUP_BYTES/);
});


test('長期保存容量は4MBから警告し過去週を自動削除しない',()=>{
 assert.equal(STORAGE_WARNING_BYTES,4000000);
 assert.equal(utf8Bytes('あ'),3);
 const manager=readFileSync(new URL('../state-manager.js',import.meta.url),'utf8');
 assert.match(manager,/utf8Bytes\(next\)>=STORAGE_WARNING_BYTES/);
 assert.match(manager,/過去週は自動削除しません/);
 const backupUi=readFileSync(new URL('../backup-dialog.js',import.meta.url),'utf8');
 assert.match(backupUi,/現在の保存データ：約/);
 assert.match(backupUi,/storageBytes>=STORAGE_WARNING_BYTES/);
});

test('CSPはスクリプトを同一オリジンに制限し既存の動的スタイルを許可する',()=>{
 const html=readFileSync(new URL('../index.html',import.meta.url),'utf8');
 assert.match(html,/http-equiv="Content-Security-Policy"/);
 assert.match(html,/script-src 'self'/);
 assert.match(html,/style-src 'self' 'unsafe-inline'/);
 assert.match(html,/object-src 'none'/);
 assert.match(html,/worker-src 'self'/);
 assert.match(html,/connect-src 'self' blob:/);
});

test('Cloudflare Pages用のセキュリティヘッダーを維持する',()=>{
 const headers=readFileSync(new URL('../_headers',import.meta.url),'utf8');
 assert.match(headers,/Content-Security-Policy: .*script-src 'self'/);
 assert.match(headers,/connect-src 'self' blob:/);
 assert.match(headers,/frame-ancestors 'none'/);
 assert.match(headers,/X-Frame-Options: DENY/);
 assert.match(headers,/X-Robots-Tag: noindex/);
});

test('Supabase共有設定はpublishable keyのみを公開する',()=>{
 const config=readFileSync(new URL('../supabase-config.js',import.meta.url),'utf8');
 const index=readFileSync(new URL('../index.html',import.meta.url),'utf8');
 const headers=readFileSync(new URL('../_headers',import.meta.url),'utf8');
 assert.match(config,/sb_publishable_/);
 assert.doesNotMatch(config,/service_role|sb_secret_/);
 assert.match(index,/connect-src[^"]*wpyhkewwzsdcstypcbmq\.supabase\.co/);
 assert.match(headers,/connect-src[^\n]*wpyhkewwzsdcstypcbmq\.supabase\.co/);
});


test('Undo対象外の共有データ変更と端末UI操作でクラウド同期対象を分離する',async()=>{
 const {createStateManager}=await import('../state-manager.js');
 const data=new Map();
 const events=[];
 const storage={
  getItem:key=>data.has(key)?data.get(key):null,
  setItem:(key,value)=>data.set(key,value)
 };
 const manager=createStateManager({storage,onSaved:(_root,meta)=>events.push(meta)});

 assert.equal(manager.persistChange(()=>{manager.getState().store='同期する変更';},false,true),true);
 assert.deepEqual(events.at(-1),{edit:false,sync:true});

 assert.equal(manager.persistChange(()=>{manager.getState().current=manager.getState().current;},false,false),true);
 assert.deepEqual(events.at(-1),{edit:false,sync:false});

 const app=readFileSync(new URL('../app.js',import.meta.url),'utf8');
 const backup=readFileSync(new URL('../backup-dialog.js',import.meta.url),'utf8');
 const birthdays=readFileSync(new URL('../birthday-ui.js',import.meta.url),'utf8');
 const stores=readFileSync(new URL('../store-dialog.js',import.meta.url),'utf8');

 assert.match(app,/onSaved:\(root,\{sync\}\)=>\{if\(sync\)cloudSync\?\.queueSave\(root\);\}/);
 assert.match(app,/persistChange\(\(\)=>\{copied=copyPreviousWeekEmployeeShifts\(state,state\.current\);\}\s*,false,true\)/);
 assert.match(app,/persistChange\(\(\)=>\{copied=ensureWeek\(state,next\);state\.current=next;\},false,!existed\)/);
 assert.match(backup,/edit:false,sync:true,allowStorageError:true/);
 assert.match(birthdays,/edit:false,sync:false,success:'誕生日の確認済みを保存しました'/);
 assert.match(stores,/persistChange\(\(\)=>\{[\s\S]*activeStoreId=id;[\s\S]*\},false\)/);
});


test('管理者ホワイトリスト確認前に端末所有者を確定しない',async()=>{
 const {createCloudSync}=await import('../cloud-sync.js');
 const values=new Map();
 const storage={
  getItem:key=>values.has(key)?values.get(key):null,
  setItem:(key,value)=>values.set(key,value),
  removeItem:key=>values.delete(key)
 };
 const user={id:'not-admin',email:'not-admin@example.com'};
 const session={access_token:'token',refresh_token:'refresh',expires_at:4102444800,user};
 const response=(body,status=200)=>({
  ok:status>=200&&status<300,
  status,
  text:async()=>JSON.stringify(body)
 });
 const requests=[];
 const fetchImpl=async(url,options={})=>{
  requests.push({url,options});
  if(url.includes('/auth/v1/token?grant_type=password'))return response(session);
  if(url.includes('/rest/v1/shift_app_admins?'))return response([]);
  if(url.includes('/auth/v1/logout'))return response({});
  throw Error(`unexpected request: ${url}`);
 };
 const cloud=createCloudSync({
  getRoot:()=>initialState(),
  replaceRoot:()=>true,
  storage,
  fetchImpl
 });
 await assert.rejects(()=>cloud.signIn('not-admin@example.com','password88'),/管理者として登録されていません/);
 assert.equal(storage.getItem('shift-supabase-owner-v1'),null);
 assert.equal(storage.getItem('shift-supabase-session-v1'),null);
 assert.equal(requests.some(item=>item.url.includes('/rest/v1/shift_app_admins?')),true);
});

test('保存済みの非管理者セッションも端末所有者へ昇格させない',async()=>{
 const {createCloudSync}=await import('../cloud-sync.js');
 const values=new Map();
 const storage={
  getItem:key=>values.has(key)?values.get(key):null,
  setItem:(key,value)=>values.set(key,value),
  removeItem:key=>values.delete(key)
 };
 const user={id:'not-admin',email:'not-admin@example.com'};
 const session={access_token:'token',refresh_token:'refresh',expires_at:4102444800,user};
 storage.setItem('shift-supabase-session-v1',JSON.stringify(session));
 const response=(body,status=200)=>({
  ok:status>=200&&status<300,
  status,
  text:async()=>JSON.stringify(body)
 });
 const fetchImpl=async(url)=>{
  if(url.includes('/rest/v1/shift_app_admins?'))return response([]);
  if(url.includes('/auth/v1/logout'))return response({});
  throw Error(`unexpected request: ${url}`);
 };
 const cloud=createCloudSync({
  getRoot:()=>initialState(),
  replaceRoot:()=>true,
  storage,
  fetchImpl
 });
 assert.equal(await cloud.initialize(),false);
 assert.equal(storage.getItem('shift-supabase-owner-v1'),null);
 assert.equal(storage.getItem('shift-supabase-session-v1'),null);
});

test('複数端末共有は端末を最初の管理者アカウントへ固定する',()=>{
 const cloud=readFileSync(new URL('../cloud-sync.js',import.meta.url),'utf8');
 const app=readFileSync(new URL('../app.js',import.meta.url),'utf8');
 assert.match(cloud,/const OWNER_KEY='shift-supabase-owner-v1'/);
 assert.match(cloud,/function verifyOwnerBinding\(userId\)/);
 assert.match(cloud,/function bindOrVerifyOwner\(userId\)/);
 assert.match(cloud,/既存のシフトデータ保護のため、別アカウントではログインできません/);
 assert.match(cloud,/await rejectForeignSession\(data\);throw error/);
 assert.match(app,/クラウド同期からログアウト/);
 assert.match(app,/ログアウトしても、この端末のシフト表・従業員情報・備考は削除されません/);
});


test('管理者共有は既存アカウントのログイン専用で新規signup UIを持たない',()=>{
 const app=readFileSync(new URL('../app.js',import.meta.url),'utf8');
 const cloud=readFileSync(new URL('../cloud-sync.js',import.meta.url),'utf8');
 assert.equal(app.includes('管理者アカウントを作成'),false);
 assert.equal(app.includes('cloudSync.signUp'),false);
 assert.equal(cloud.includes('async function signUp('),false);
 assert.match(app,/同期されるのはシフト表の内容です/);
});


test('クラウドログイン情報を端末保存できない場合はログイン成功扱いにしない',async()=>{
 const {createCloudSync}=await import('../cloud-sync.js');
 const values=new Map();
 const userId='session-storage-test-user';
 let logoutCount=0,stateRequests=0;
 const storage={
  getItem:key=>values.has(key)?values.get(key):null,
  setItem:(key,value)=>{
   if(key==='shift-supabase-session-v1')throw Error('quota exceeded');
   values.set(key,value);
  },
  removeItem:key=>values.delete(key)
 };
 const response=(body,status=200)=>({
  ok:status>=200&&status<300,
  status,
  text:async()=>JSON.stringify(body)
 });
 const fetchImpl=async url=>{
  if(url.includes('/auth/v1/token?grant_type=password'))return response({
   access_token:'test-access',refresh_token:'test-refresh',expires_at:4102444800,
   user:{id:userId,email:'manager@test.invalid'}
  });
  if(url.includes('/rest/v1/shift_app_admins?'))return response([{user_id:userId}]);
  if(url.includes('/auth/v1/logout')){logoutCount++;return response({});}
  if(url.includes('/rest/v1/shift_app_state')){stateRequests++;return response([]);}
  throw Error(`unexpected request: ${url}`);
 };
 const cloud=createCloudSync({getRoot:()=>initialState(),replaceRoot:()=>true,storage,fetchImpl});
 await assert.rejects(()=>cloud.signIn('manager@test.invalid','test-password-123'),/ログイン情報を端末に保存できません/);
 assert.equal(cloud.getStatus().signedIn,false);
 assert.equal(cloud.getStatus().sessionStorageWriteFailed,true);
 assert.equal(cloud.getStatus().ownerBound,false);
 assert.equal(storage.getItem('shift-supabase-owner-v1'),null);
 assert.equal(stateRequests,0);
 assert.equal(logoutCount,1);
});

test('クラウドログアウト時に端末セッション削除へ失敗した場合は警告する',async()=>{
 const {createCloudSync}=await import('../cloud-sync.js');
 const userId='session-clear-test-user';
 const session={access_token:'test-access',refresh_token:'test-refresh',expires_at:4102444800,user:{id:userId,email:'manager@test.invalid'}};
 const values=new Map([['shift-supabase-session-v1',JSON.stringify(session)]]);
 const storage={
  getItem:key=>values.has(key)?values.get(key):null,
  setItem:(key,value)=>values.set(key,value),
  removeItem:key=>{
   if(key==='shift-supabase-session-v1')throw Error('remove failed');
   values.delete(key);
  }
 };
 const response=(body,status=200)=>({
  ok:status>=200&&status<300,
  status,
  text:async()=>JSON.stringify(body)
 });
 const fetchImpl=async url=>{
  if(url.includes('/auth/v1/logout'))return response({});
  throw Error(`unexpected request: ${url}`);
 };
 const cloud=createCloudSync({getRoot:()=>initialState(),replaceRoot:()=>true,storage,fetchImpl});
 await assert.rejects(()=>cloud.signOut(),/ログイン情報を端末から削除できません/);
 assert.equal(cloud.getStatus().signedIn,false);
 assert.equal(cloud.getStatus().sessionStorageWriteFailed,true);
 assert.notEqual(storage.getItem('shift-supabase-session-v1'),null);
});

test('クラウド同期は保存中の更新確認を延期し同期メタ保存失敗を明示する',()=>{
 const cloud=readFileSync(new URL('../cloud-sync.js',import.meta.url),'utf8');
 const app=readFileSync(new URL('../app.js',import.meta.url),'utf8');
 assert.match(cloud,/if\(pendingSaves>0\)\{[\s\S]*deferredRemoteCheck=true;[\s\S]*deferred:true/);
 assert.match(cloud,/const writeStoredSyncMeta=[\s\S]*storage\.setItem\(SYNC_META_KEY/);
 assert.match(cloud,/syncMetaWriteFailed=!ok/);
 assert.match(cloud,/端末の同期状態を保存できません。再読み込みせず、空き容量を確認してください/);
 assert.match(app,/同期状態を保存できません/);
});


test('定期更新確認と未同期復旧はrevisionだけを先に取得する',()=>{
 const cloud=readFileSync(new URL('../cloud-sync.js',import.meta.url),'utf8');
 assert.match(cloud,/async function readCloudRevision\(\)/);
 assert.match(cloud,/shift_app_state\?select=revision&owner_id=eq/);
 assert.match(cloud,/const remoteRevision=await readCloudRevision\(\)/);
 assert.match(cloud,/const row=await readCloud\(\);[\s\S]*await loadRemote\(row\)/);
});


test('CIはBrotli脆弱性修正済みNode.js 24.22.1と固定したPlaywright 1.63.0を使用する',()=>{
 const regression=readFileSync(new URL('../.github/workflows/regression-tests.yml',import.meta.url),'utf8');
 const publish=readFileSync(new URL('../.github/workflows/publish.yml',import.meta.url),'utf8');
 const pages=readFileSync(new URL('../.github/workflows/pages.yml',import.meta.url),'utf8');
 const pkg=JSON.parse(readFileSync(new URL('../package.json',import.meta.url),'utf8'));
 for(const workflow of [regression,publish,pages]){
  assert.match(workflow,/node-version: '24\.22\.1'/);
  assert.match(workflow,/test "\$\(node --version\)" = "v24\.22\.1"/);
  assert.doesNotMatch(workflow,/node-version: '20'/);
  assert.doesNotMatch(workflow,/@playwright\/test@1\.55\.0/);
 }
 assert.equal(pkg.devDependencies?.['@playwright/test'],'1.63.0');
 assert.equal(pkg.devDependencies?.eslint,'10.17.0');
 const lock=JSON.parse(readFileSync(new URL('../package-lock.json',import.meta.url),'utf8'));
 assert.equal(lock.packages['node_modules/eslint'].version,'10.17.0');
 assert.equal(lock.packages['node_modules/cross-spawn'].version,'7.1.2');
 assert.equal(lock.packages['node_modules/minimatch'].version,'11.0.28');
 for(const name of ['eslint','cross-spawn','minimatch'])assert.equal(lock.packages['node_modules/'+name].dev,true);
 assert.match(regression,/npm ci --ignore-scripts/);
 assert.match(publish,/npm ci --ignore-scripts/);
});


test('保存中に延期したクラウド更新確認は保存終了後に再実行する',()=>{
 const cloud=readFileSync(new URL('../cloud-sync.js',import.meta.url),'utf8');
 assert.match(cloud,/deferredRemoteCheck=false/);
 assert.match(cloud,/if\(pendingSaves>0\)\{[\s\S]*deferredRemoteCheck=true;[\s\S]*deferred:true/);
 assert.match(cloud,/if\(pendingSaves===0&&deferredRemoteCheck&&!conflicted\)\{[\s\S]*queueMicrotask\(\(\)=>checkForRemoteUpdate\(\{force:true\}\)\)/);
});


test('従業員情報・誕生日管理・備考のローカル変更はクラウド同期を起動しない',()=>{
 const app=readFileSync(new URL('../app.js',import.meta.url),'utf8');
 const employee=readFileSync(new URL('../employee-dialog.js',import.meta.url),'utf8');
 const birthday=readFileSync(new URL('../birthday-ui.js',import.meta.url),'utf8');
 assert.match(app,/function commit\(fn,sync=true\)\{if\(!persistChange\(fn,true,sync\)\)/);
 assert.match(app,/commit\(\(\)=>week\(\)\.days\[d\]\.notes=input\.value,false\)/);
 assert.match(employee,/const persistEmployeeChange=change=>persistChange\(change,true,false\)/);
 assert.match(employee,/persistEmployeeChange\(\(\)=>/);
 assert.match(birthday,/current\.birthdayGiftDelivered=\[\.\.\.set\];[\s\S]*?\},true,false\)/);
});

test('クラウド同期payloadはシフト表だけに制限し従業員情報と備考を含めない',async()=>{
 const {projectScheduleRoot,mergeScheduleRoot}=await import('../schedule-sync.js');
 const {initialState}=await import('../model.js');
 const {migrate}=await import('../stores.js');
 const local=migrate(initialState()),store=local.stores[0],employee=store.employees[0];
 employee.name='個人情報フルネーム';employee.shiftName='表記A';employee.employeeNumber='社員番号-秘';
 const privateDisplayEmployee=store.employees[1];
 privateDisplayEmployee.name='個人情報フルネーム2';privateDisplayEmployee.shiftName=privateDisplayEmployee.name;
 employee.birthDate='1990-01-02';employee.hireDate='2020-03-04';employee.retirementDate='';
 const week=store.weeks[store.current];
 week.days[0].notes='個人情報を含む備考';
 week.confirmation={confirmedAt:'2026-10-01T00:00:00.000Z',snapshot:structuredClone(week),changes:[{at:'2026-10-01T00:00:00.000Z',day:0,kind:'notes',before:'秘密',after:'秘密2'}]};
 local.birthdayAcknowledgements=['個人誕生日'];
 local.birthdayGiftDelivered=['個人QUO'];
 local.birthdayGiftDeliveryStores={'個人QUO':{storeId:store.id,storeName:store.store}};
 const cloud=projectScheduleRoot(local),serialized=JSON.stringify(cloud);
 assert.equal(cloud.syncFormat,'shift-sheet-v1');
 assert.equal(cloud.stores[0].employees.length,0);
 assert.equal(cloud.stores[0].weeks[store.current].days[0].notes,'');
 assert.equal(cloud.stores[0].weeks[store.current].days[0].shifts[0][0].name,'表記A');
 assert.equal(cloud.stores[0].weeks[store.current].days[0].shifts[1][0].name,'従業員');
 assert.equal(Object.hasOwn(cloud,'birthdayAcknowledgements'),false);
 assert.equal(Object.hasOwn(cloud,'birthdayGiftDelivered'),false);
 assert.equal(Object.hasOwn(cloud,'birthdayGiftDeliveryStores'),false);
 assert.equal(Object.hasOwn(cloud.stores[0].weeks[store.current].confirmation,'changes'),false);
 for(const secret of ['個人情報フルネーム','個人情報フルネーム2','社員番号-秘','1990-01-02','2020-03-04','個人情報を含む備考','個人誕生日','個人QUO','秘密2'])assert.equal(serialized.includes(secret),false,secret);
 const merged=mergeScheduleRoot(cloud,local);
 assert.equal(merged.stores[0].employees[0].name,'個人情報フルネーム');
 assert.equal(merged.stores[0].weeks[store.current].days[0].notes,'個人情報を含む備考');
 assert.equal(merged.stores[0].weeks[store.current].days[0].shifts[1][0].name,'個人情報フルネーム2');
 assert.equal(merged.stores[0].weeks[store.current].confirmation.snapshot.days[0].shifts[1][0].name,'個人情報フルネーム2');
});

test('同期済み端末はクラウド更新でも選択店舗と表示週を保持する',async()=>{
 const {preserveLocalView}=await import('../cloud-sync.js');
 const {initialState,emptyWeek}=await import('../model.js');
 const {migrate,newStore}=await import('../stores.js');
 const local=migrate(initialState());
 const first=local.stores[0];
 const second=newStore('2号店',first.current,'second-store');
 local.stores.push(second);
 local.activeStoreId=second.id;

 const prior=addDays(first.current,-7);
 first.weeks[prior]=emptyWeek(prior);
 first.current=prior;

 const remote=structuredClone(local);
 remote.activeStoreId=first.id;
 const remoteFirst=remote.stores.find(store=>store.id===first.id);
 const remoteCurrent=addDays(prior,7);
 remoteFirst.weeks[remoteCurrent]??=emptyWeek(remoteCurrent);
 remoteFirst.current=remoteCurrent;

 const merged=preserveLocalView(remote,local);
 assert.equal(merged.activeStoreId,second.id);
 assert.equal(merged.stores.find(store=>store.id===first.id).current,prior);
});


test('通常Regression CIはlockfileを読むだけでリポジトリ書込権限を持たない',()=>{
 const workflow=readFileSync(new URL('../.github/workflows/regression-tests.yml',import.meta.url),'utf8');
 assert.match(workflow,/permissions:\n  contents: read/);
 assert.match(workflow,/npm ci --ignore-scripts/);
 assert.doesNotMatch(workflow,/contents: write/);
 assert.doesNotMatch(workflow,/Generate dependency lock/);
 assert.doesNotMatch(workflow,/Commit verified dependency lock/);
 assert.doesNotMatch(workflow,/git push origin/);
});


test('GitHub Actionsはcheckout/setup-nodeの公式v7コミットSHAへ固定する',()=>{
 const regression=readFileSync(new URL('../.github/workflows/regression-tests.yml',import.meta.url),'utf8');
 const publish=readFileSync(new URL('../.github/workflows/publish.yml',import.meta.url),'utf8');
 const expected=[
  'actions/checkout@3d3c42e5aac5ba805825da76410c181273ba90b1',
  'actions/setup-node@820762786026740c76f36085b0efc47a31fe5020'
 ];
 for(const workflow of [regression,publish]){
  const actions=[...workflow.matchAll(/^\s*-?\s*uses:\s*(actions\/(?:checkout|setup-node)@[^\s#]+)/gm)].map(match=>match[1]);
  assert.deepEqual(actions,expected);
 }
});

test('GitHub Pages ActionsはNode24対応版の公式コミットSHAへ固定する',()=>{
 const pages=readFileSync(new URL('../.github/workflows/pages.yml',import.meta.url),'utf8');
 const publish=readFileSync(new URL('../.github/workflows/publish.yml',import.meta.url),'utf8');
 const expected=[
  'actions/configure-pages@45bfe0192ca1faeb007ade9deae92b16b8254a0d',
  'actions/upload-pages-artifact@fc324d3547104276b827a68afc52ff2a11cc49c9',
  'actions/deploy-pages@368f82528645a54fb793d4d04e342629a3f51346'
 ];
 for(const workflow of [pages,publish]){
  const actions=[...workflow.matchAll(/^\s*-?\s*uses:\s*(actions\/(?:configure-pages|upload-pages-artifact|deploy-pages)@[^\s#]+)/gm)].map(match=>match[1]);
  assert.deepEqual(actions,expected);
 }
});


test('自動確定は7日前の月曜日に動き、履歴配列を作らない',()=>{
 const root=migrate(),store=root.stores[0],start='2026-10-26';
 store.weeks={[start]:{start,days:structuredClone(store.weeks[store.current].days).map((day,i)=>({...day,date:addDays(start,i)}))}};store.current=start;
 assert.equal(confirmationDate(start),'2026-10-19');
 assert.equal(hasDueUnconfirmedWeeks(root,'2026-10-18'),false);
 const before=structuredClone(root);
 assert.equal(prepareWeekFinalizations(root,before,{today:'2026-10-18'}).sync,false);
 assert.equal(store.weeks[start].confirmation,undefined);
 assert.equal(prepareWeekFinalizations(root,before,{today:'2026-10-19',at:'2026-10-19T00:00:00Z'}).sync,true);
 assert.equal(store.weeks[start].confirmation.confirmedAt,'2026-10-19T00:00:00Z');
 assert.equal(Object.hasOwn(store.weeks[start].confirmation,'changes'),false);
 assert.doesNotThrow(()=>validateRoot(root));
});

test('変更されたシフトだけ比較し、元に戻したら強調対象から除く',()=>{
 const root=migrate(),store=root.stores[0],start=store.current,old=structuredClone(root);
 prepareWeekFinalizations(root,old,{today:'2026-10-15',at:'2026-10-15T00:00:00Z'});
 const week=store.weeks[start],original=structuredClone(week.days[0].shifts[0][0]);
 const first=structuredClone(root);
 week.days[0].shifts[0][0].end=480;
 assert.equal(prepareWeekFinalizations(root,first,{today:'2026-10-15'}).sync,false);
 assert.deepEqual(week.confirmation.snapshot.days[0].shifts[0][0],original);
 assert.deepEqual(changedSinceConfirmation(week),[{day:0,kind:'shift',row:0,band:0}]);
 assert.equal(Object.hasOwn(week.confirmation,'changes'),false);
 week.days[0].notes='変更した備考';
 assert.equal(changedSinceConfirmation(week).length,1);
 week.days[0].shifts[0][0]=original;
 assert.deepEqual(changedSinceConfirmation(week),[]);
 assert.doesNotThrow(()=>validateRoot(root));
 const backup=parseBackup(backupText(root));
 assert.equal(backup.version,2);
 assert.equal(Object.hasOwn(backup.stores[0].weeks[start].confirmation,'changes'),false);
});

test('Undoでも確定時点を維持し、操作履歴は生成しない',()=>{
 const memory=new Map(),manager=createStateManager({
  storage:{getItem:k=>memory.get(k)??null,setItem:(k,v)=>memory.set(k,v),removeItem:k=>memory.delete(k)},
  onBeforeSave:(candidate,previous)=>prepareWeekFinalizations(candidate,previous,{today:'2026-10-15',at:'2026-10-15T00:00:00Z'})
 });
 const state=manager.getState(),start=state.current,original=state.weeks[start].days[0].notes;
 assert.equal(manager.persistChange(()=>{state.weeks[start].days[0].notes='新しい備考';}),true);
 assert.equal(state.weeks[start].confirmation.snapshot.days[0].notes,original);
 assert.equal(manager.undoLast().ok,true);
 assert.equal(manager.getState().weeks[start].days[0].notes,original);
 assert.equal(Object.hasOwn(manager.getState().weeks[start].confirmation,'changes'),false);
 assert.doesNotThrow(()=>validateRoot(manager.getRoot()));
});

test('店舗と週別の色分けを保ち、旧履歴は読み込めても追記しない',()=>{
 const root=migrate(),first=root.stores[0],next=addDays(first.current,7);ensureWeek(first,next);
 const second=structuredClone(first);second.id='other';second.store='別店舗';root.stores.push(second);
 const before=structuredClone(root);
 prepareWeekFinalizations(root,before,{today:'2026-10-15',at:'2026-10-15T00:00:00Z'});
 const current=first.weeks[first.current];
 current.confirmation.changes=[{at:'2026-10-15T00:00:00Z',day:0,kind:'notes',before:'',after:'以前'}];
 const saved=structuredClone(root);
 first.weeks[next].days[0].shifts[0][0].name='更新';
 prepareWeekFinalizations(root,saved,{today:'2026-10-15',at:'2026-10-15T01:00:00Z'});
 assert.deepEqual(changedSinceConfirmation(first.weeks[next]),[{day:0,kind:'shift',row:0,band:0}]);
 assert.deepEqual(changedSinceConfirmation(second.weeks[next]),[]);
 assert.equal(current.confirmation.changes.length,1);
 assert.equal(Object.hasOwn(first.weeks[next].confirmation,'changes'),false);
 assert.doesNotThrow(()=>validateRoot(root));
 assert.equal(parseBackup(backupText(root)).stores[0].weeks[first.current].confirmation.changes.length,1);
});

test('履歴操作UIと追記処理がなく色分けは残っている',()=>{
 const app=readFileSync(new URL('../app.js',import.meta.url),'utf8'),
  styles=readFileSync(new URL('../style.css',import.meta.url),'utf8'),
  model=readFileSync(new URL('../week-finalization.js',import.meta.url),'utf8');
 assert.equal(app.includes('openDayHistory'),false);
 assert.equal(app.includes('day-change-button'),false);
 assert.equal(styles.includes('day-change-button'),false);
 assert.equal(model.includes('.changes.push('),false);
 assert.match(app,/post-confirm-change/);
 assert.match(app,/renderWeekConfirmation/);
 assert.match(styles,/body\.print-layout #schedule \.post-confirm-change\{background:transparent!important\}/);
});

test('従業員管理で退職日の翌日から退職者に分類し、退職日当日は在籍者とする',()=>{
 const employees=[
  {id:'old',name:'前日退職',retirementDate:'2026-10-17',hidden:false},
  {id:'today',name:'当日退職',retirementDate:'2026-10-18',hidden:false},
  {id:'future',name:'後日退職',retirementDate:'2026-10-19',hidden:false},
  {id:'empty',name:'在籍中',retirementDate:'',hidden:false},
  {id:'hidden',name:'非表示の退職者',retirementDate:'2026-09-01',hidden:true}
 ];
 const first=employeesByRetirement(employees,'2026-10-18');
 assert.deepEqual(first.active.map(e=>e.id),['today','future','empty']);
 assert.deepEqual(first.retired.map(e=>e.id),['old','hidden']);
 const next=employeesByRetirement(employees,'2026-10-19');
 assert.deepEqual(next.retired.map(e=>e.id),['old','today','hidden']);
 assert.equal(employees.length,5);
 assert.equal(employeeAvailableOn(employees[1],'2026-10-18'),true);
 assert.equal(employeeAvailableOn(employees[1],'2026-10-19'),false);
 const otherStore=[{id:'different',name:'別店舗の在籍者',retirementDate:''}];
 assert.deepEqual(employeesByRetirement(otherStore,'2026-10-19').retired,[]);
});

test('退職者管理の追加は既存従業員ID・保存形式や過去シフトを変更しない',()=>{
 const root=migrate(),store=root.stores[0];
 const employee=store.employees[0],id=employee.id,shift=structuredClone(store.weeks[store.current].days[0].shifts[0][0]);
 employee.retirementDate='2026-10-01';
 const grouped=employeesByRetirement(store.employees,'2026-10-18');
 assert.equal(grouped.retired.some(e=>e.id===id),true);
 assert.equal(store.employees[0].id,id);
 assert.deepEqual(store.weeks[store.current].days[0].shifts[0][0],shift);
 assert.doesNotThrow(()=>validateRoot(root));
 const backup=parseBackup(backupText(root));
 assert.equal(backup.version,2);
 assert.equal(backup.stores[0].employees[0].id,id);
 assert.deepEqual(backup.stores[0].weeks[store.current].days[0].shifts[0][0],shift);
});

test('誕生日通知は起動ポップアップへ移り既存の確認済み保存方式を維持',()=>{
 const html=readFileSync(new URL('../index.html',import.meta.url),'utf8');
 const birth=readFileSync(new URL('../birthday-ui.js',import.meta.url),'utf8');
 const app=readFileSync(new URL('../app.js',import.meta.url),'utf8');
 assert.match(html,/<dialog id="birthday-notices" class="birthday-popup no-print"/);
 assert.match(birth,/noticeHost\.showModal\(\)/);
 assert.match(app,/showStartupBirthdayPopup\(\)/);
 assert.match(birth,/popupShownThisOpening/);
 assert.match(birth,/birthdayAcknowledgements/);
 assert.match(birth,/replaceRoot\(candidate,\{edit:false,sync:false,success:'誕生日の確認済みを保存しました'\}\)/);
 assert.match(app,/renderBirthdays/);
});

test('17:00〜20:00ショートカットは夕方帯の編集時だけにあり既存の夜勤ボタンを維持',()=>{
 const app=readFileSync(new URL('../app.js',import.meta.url),'utf8');
 assert.match(app,/if\(b===3\)\{body\.append\(button\('17:00〜20:00'/);
 assert.match(app,/if\(b===4\)\{body\.append\(button\('22:00〜翌1:00'/);
 assert.deepEqual(workingTimes('17:00','20:00'),{start:1020,end:1200});
 const example={name:'夕勤',start:1020,end:1200};
 assert.equal(shiftLabel(example,3),'夕勤（〜20:00）');
 assert.deepEqual(workingTimes('22:00','01:00'),{start:1320,end:1500});
});

test('空欄の夕方・深夜枠は追加時に勤務終了時刻を選ばせる',()=>{
 const app=readFileSync(new URL('../app.js',import.meta.url),'utf8');
 assert.match(app,/if\(b===3\|\|b===4\)return chooseShiftDuration\(d,row,b,e\)/);
 assert.match(app,/\{start:1020,end:1200,label:'17:00〜20:00'\}/);
 assert.match(app,/\{start:1020,end:1320,label:'17:00〜22:00'\}/);
 assert.match(app,/\{start:1320,end:1500,label:'22:00〜翌1:00'\}/);
 assert.match(app,/\{start:1320,end:1800,label:'22:00〜翌6:00'\}/);
});

test('公開ビルドは明示的に確認済みのファイルのみを配信対象にする',()=>{
 const sw=readFileSync(new URL('../sw.js',import.meta.url),'utf8');
 const included=sw.match(/const FILES=\[([^\]]+)\]/);
 assert.ok(included,'service worker assets should be explicitly enumerated');
 const assets=[...new Set([
  ...[...included[1].matchAll(/'([^']+)'/g)].map(match=>match[1].replace(/^\.\//,'')).filter(Boolean),
  'sw.js',
  '_headers'
 ])].sort();
 const folder=mkdtempSync(join(tmpdir(),'shift-public-artifacts-'));
 try{
  mkdirSync(join(folder,'scripts'));
  copyFileSync(new URL('../scripts/build-cloudflare.mjs',import.meta.url),join(folder,'scripts','build-cloudflare.mjs'));
  for(const filename of assets)writeFileSync(join(folder,filename),'reviewed test fixture');
  writeFileSync(join(folder,'accidental-secret.js'),'UNREVIEWED_TEST_CONTENT');
  writeFileSync(join(folder,'.env'),'UNREVIEWED_ENV_TEST_CONTENT');
  execFileSync(process.execPath,['scripts/build-cloudflare.mjs'],{cwd:folder,timeout:20000,stdio:'pipe'});
  const actual=readdirSync(join(folder,'dist')).sort();
  assert.deepEqual(actual,assets);
  assert.equal(actual.includes('accidental-secret.js'),false);
  assert.equal(actual.includes('.env'),false);
 }finally{
  rmSync(folder,{recursive:true,force:true});
 }
});

test('秘密情報ファイルのGit登録を誤って許可しない',()=>{
 const ignores=readFileSync(new URL('../.gitignore',import.meta.url),'utf8');
 for(const pattern of ['.env','.env.*','*.pem','*.key','*.p12','*.pfx','*.credentials.json']){
  assert.ok(ignores.split(/\r?\n/).includes(pattern),`gitignore must include ${pattern}`);
 }
});

test('別タブのlocalStorage全消去は保存を停止し、他の保存領域は無視する',()=>{
 const values=new Map();
 const storage={
  getItem:key=>values.has(key)?values.get(key):null,
  setItem:(key,value)=>values.set(key,value),
  removeItem:key=>values.delete(key)
 };
 const manager=createStateManager({storage});
 const original=JSON.stringify(manager.getRoot());
 assert.equal(manager.handleStorageEvent({key:null,storageArea:{}}),false);
 assert.equal(manager.handleStorageEvent({key:'unrelated-key',storageArea:storage}),false);
 assert.equal(manager.isExternalChangeDetected(),false);
 // In a real browser, clearing localStorage from another tab emits key=null.
 assert.equal(manager.handleStorageEvent({key:null,storageArea:storage}),true);
 assert.equal(manager.isExternalChangeDetected(),true);
 assert.equal(manager.persistChange(()=>{manager.getState().store='再書込禁止';}),false);
 assert.equal(JSON.stringify(manager.getRoot()),original);
 assert.equal(storage.getItem('shift-ipad-stores-v2'),null);
});

function passwordChangeFixture({owner='manager-test',signedIn=true,unsynced=false,admin=true,resultStatus=200,resultCode='',networkError=false}={}){
 const values=new Map(),calls=[];
 const current={access_token:'fictional-access',refresh_token:'fictional-refresh',expires_at:Math.floor(Date.now()/1000)+3600,user:{id:'manager-test',email:'manager@test.invalid'}};
 if(signedIn)values.set('shift-supabase-session-v1',JSON.stringify(current));
 values.set('shift-supabase-owner-v1',owner);
 values.set('shift-supabase-sync-v1',JSON.stringify({userId:'manager-test',revision:3,unsynced}));
 values.set('shift-ipad-stores-v2','fictional-stored-shifts');
 const storage={getItem:key=>values.get(key)??null,setItem:(key,value)=>values.set(key,value),removeItem:key=>values.delete(key)};
 const fetchImpl=async(url,options)=>{
  const path=new URL(url).pathname;calls.push({path,options});
  if(path==='/rest/v1/shift_app_admins')return {ok:true,status:200,text:async()=>JSON.stringify(admin?[{user_id:'manager-test'}]:[])};
  assert.equal(path,'/auth/v1/user');
  if(networkError)throw Error('network');
  return {ok:resultStatus===200,status:resultStatus,text:async()=>JSON.stringify(resultStatus===200?current.user:{code:resultCode,message:'PRIVATE_TEST_VALUE'})};
 };
 return {storage,values,calls,fetchImpl,current};
}

test('ログイン済み管理者のパスワード変更は本人の認証のみを更新し、保存データを不変にする',async()=>{
 const {createCloudSync}=await import('../cloud-sync.js');
 const f=passwordChangeFixture(),before=[...f.values];
 const cloud=createCloudSync({...f,getRoot:()=>{throw Error('シフトを読んではいけない');},replaceRoot:()=>{throw Error('シフトを変更してはいけない');}});
 assert.equal(await cloud.changePassword('fictional-new-password'),true);
 assert.deepEqual([...f.values],before);
 assert.equal(cloud.getStatus().signedIn,true);
 assert.equal(cloud.getStatus().revision,3);
 assert.deepEqual(f.calls.map(c=>c.path),['/rest/v1/shift_app_admins','/auth/v1/user']);
 assert.equal(f.calls[1].options.method,'PUT');
 assert.equal(f.calls[1].options.headers.Authorization,'Bearer fictional-access');
 assert.deepEqual(JSON.parse(f.calls[1].options.body),{password:'fictional-new-password'});
});
test('未ログイン・非管理者・別所有者・未同期・短いパスワードでは変更要求を送信しない',async()=>{
 const {createCloudSync}=await import('../cloud-sync.js');
 for(const [opts,pattern] of [[{signedIn:false},/ログイン済み/],[{admin:false},/管理者/],[{owner:'different'},/ログイン済み/],[{unsynced:true},/同期が完了/]]){
  const f=passwordChangeFixture(opts);
  const client=createCloudSync(f);
  await assert.rejects(()=>client.changePassword('fictional-password'),pattern);
  assert.equal(f.calls.some(c=>c.path==='/auth/v1/user'),false);
 }
 const f=passwordChangeFixture(),client=createCloudSync(f);
 await assert.rejects(()=>client.changePassword('short'),/8文字/);
 assert.equal(f.calls.length,0);
});
test('サーバーの追加認証や拒否を弱めず、失敗・通信断でも現行セッションとシフトを維持する',async()=>{
 const {createCloudSync}=await import('../cloud-sync.js');
 for(const [opts,pattern] of [[{resultStatus:422,resultCode:'reauthentication_needed'},/追加の本人確認/],[{resultStatus:422,resultCode:'current_password_required'},/追加の本人確認/],[{resultStatus:422,resultCode:'same_password'},/異なる/],[{resultStatus:422,resultCode:'weak_password'},/より安全/],[{resultStatus:401},/ログインを確認/],[{resultStatus:429},/時間/],[{networkError:true},/変更結果を確認できません/]]){
  const f=passwordChangeFixture(opts),before=[...f.values],client=createCloudSync(f);
  await assert.rejects(()=>client.changePassword('fictional-password'),error=>pattern.test(error.message)&&!error.message.includes('PRIVATE_TEST_VALUE'));
  assert.deepEqual([...f.values],before);
  assert.equal(client.getStatus().signedIn,true);
 }
});

function reauthFixture({remoteRevision=3,unsynced=true,refreshError={status:400,body:{error_code:'refresh_token_not_found',msg:'Invalid Refresh Token: Refresh Token Not Found'}},loginUser='manager-test'}={}){
 const root=migrate(initialState()),user={id:'manager-test',email:'manager@test.invalid'};
 const oldSession={access_token:'expired-access',refresh_token:'expired-refresh',expires_at:1,user};
 const values=new Map([
  ['shift-supabase-session-v1',JSON.stringify(oldSession)],
  ['shift-supabase-owner-v1',user.id],
  ['shift-supabase-sync-v1',JSON.stringify({userId:user.id,revision:3,unsynced})],
  ['shift-ipad-stores-v2',JSON.stringify(root)]
 ]);
 const calls=[],statuses=[],replacements=[];
 const storage={getItem:key=>values.get(key)??null,setItem:(key,value)=>values.set(key,value),removeItem:key=>values.delete(key)};
 const response=(body,status=200)=>({ok:status>=200&&status<300,status,text:async()=>JSON.stringify(body)});
 const fetchImpl=async(url,options={})=>{
  const u=new URL(url);calls.push({path:u.pathname,query:u.search,method:options.method||'GET',body:options.body});
  if(u.pathname==='/auth/v1/token'){
   if(u.searchParams.get('grant_type')==='refresh_token'){
    if(refreshError==='network')throw Error('network');
    return response(refreshError.body,refreshError.status);
   }
   return response({access_token:'fresh-access',refresh_token:'fresh-refresh',expires_at:4102444800,user:{id:loginUser,email:user.email}});
  }
  if(u.pathname==='/auth/v1/logout'){
   assert.equal(u.searchParams.get('scope'),'local');
   return response({});
  }
  if(u.pathname==='/rest/v1/shift_app_admins')return response([{user_id:loginUser}]);
  if(u.pathname==='/rest/v1/shift_app_state'){
   if(options.method==='PATCH')return response([{revision:4}]);
   if(u.searchParams.get('select')==='revision')return response([{revision:remoteRevision}]);
  }
  throw Error('Unexpected cloud request: '+u.pathname);
 };
 return {root,oldSession,values,calls,statuses,replacements,storage,fetchImpl,getRoot:()=>root,replaceRoot:value=>{replacements.push(value);return true;},onStatus:message=>statuses.push(message)};
}

test('無効な更新トークンでは端末データを保持し、同じアカウント再ログインで未同期分を再開する',async()=>{
 const {createCloudSync}=await import('../cloud-sync.js');
 const f=reauthFixture(),before=f.values.get('shift-ipad-stores-v2'),cloud=createCloudSync(f);
 assert.equal(await cloud.initialize(),false);
 assert.equal(cloud.getStatus().reauthRequired,true);
 assert.equal(cloud.getStatus().enabled,false);
 assert.equal(cloud.getStatus().unsynced,true);
 assert.match(f.statuses.at(-1),/再ログイン/);
 assert.equal(f.values.get('shift-supabase-session-v1'),JSON.stringify(f.oldSession));
 assert.equal(f.values.get('shift-ipad-stores-v2'),before);
 await cloud.checkForRemoteUpdate({force:true});
 cloud.queueSave(f.root);
 assert.equal(f.calls.length,1,'無効トークンを繰り返し使用しない');
 assert.equal(await cloud.signIn('manager@test.invalid','fictional-password'),true);
 assert.equal(cloud.getStatus().reauthRequired,false);
 assert.equal(cloud.getStatus().unsynced,false);
 assert.equal(cloud.getStatus().revision,4);
 assert.equal(f.replacements.length,0);
 assert.equal(f.values.get('shift-ipad-stores-v2'),before);
 assert.ok(!f.calls.some(c=>c.path==='/auth/v1/logout'));
 assert.equal(f.calls.filter(c=>c.method==='PATCH').length,1);
});

test('認証切れの間に別端末が更新した場合は再ログインで競合を検出し上書きしない',async()=>{
 const {createCloudSync}=await import('../cloud-sync.js');
 const f=reauthFixture({remoteRevision:4}),cloud=createCloudSync(f);
 const before=f.values.get('shift-ipad-stores-v2');
 await cloud.initialize();
 assert.equal(await cloud.signIn('manager@test.invalid','fictional-password'),true);
 assert.equal(cloud.getStatus().conflicted,true);
 assert.equal(cloud.getStatus().unsynced,true);
 assert.equal(f.calls.filter(c=>c.method==='PATCH').length,0);
 assert.equal(f.replacements.length,0);
 assert.equal(f.values.get('shift-ipad-stores-v2'),before);
});

test('一時的な通信障害・429・5xxは認証切れ扱いにせず既存セッションを保持する',async()=>{
 const {createCloudSync}=await import('../cloud-sync.js');
 for(const refreshError of ['network',{status:429,body:{msg:'Too many requests'}},{status:503,body:{msg:'Service unavailable'}}]){
  const f=reauthFixture({refreshError}),cloud=createCloudSync(f),before=[...f.values];
  assert.equal(await cloud.initialize(),false);
  assert.equal(cloud.getStatus().reauthRequired,false);
  assert.deepEqual([...f.values],before);
 }
});

test('再ログイン時の別アカウント拒否も当該セッションだけをログアウトする',async()=>{
 const {createCloudSync}=await import('../cloud-sync.js');
 const f=reauthFixture({loginUser:'other-manager'}),cloud=createCloudSync(f),before=[...f.values];
 await cloud.initialize();
 await assert.rejects(()=>cloud.signIn('other@test.invalid','fictional-password'),/別の管理者アカウント/);
 assert.equal(cloud.getStatus().reauthRequired,true);
 assert.deepEqual([...f.values],before);
 assert.equal(f.calls.filter(c=>c.path==='/auth/v1/logout'&&c.query==='?scope=local').length,1);
 assert.equal(f.calls.some(c=>c.path==='/rest/v1/shift_app_state'),false);
});

test('通常ログアウトはサーバーの当該セッションのみを解除し端末データを残す',async()=>{
 const {createCloudSync}=await import('../cloud-sync.js');
 const f=reauthFixture(),cloud=createCloudSync(f),before=f.values.get('shift-ipad-stores-v2');
 assert.equal(await cloud.signOut(),true);
 assert.equal(f.calls.length,1);
 assert.equal(f.calls[0].query,'?scope=local');
 assert.equal(f.values.get('shift-supabase-session-v1'),undefined);
 assert.equal(f.values.get('shift-ipad-stores-v2'),before);
 assert.equal(f.values.get('shift-supabase-owner-v1'),'manager-test');
});


test('個別強調解除は選択セルだけ変更し、確定状態・他セルの強調・従来の解除状態を維持する',()=>{
 const root=migrate(),store=root.stores[0],week=store.weeks[store.current];
 prepareWeekFinalizations(root,structuredClone(root),{today:'2026-10-15',at:'2026-10-15T00:00:00Z'});
 const confirmed=structuredClone(week.confirmation),originalShift=structuredClone(week.days[0].shifts[0][0]);
 const first={day:0,kind:'shift',row:0,band:0},empty={day:0,kind:'shift',row:1,band:0},extra={day:1,kind:'extra',band:1};
 assert.equal(clearCellHighlight(week,first),false);
 week.days[0].shifts[0][0].end=480;
 week.days[0].shifts[1][0]=null;
 week.days[1].extras[1]={type:'task',text:'架空作業'};
 const edited=structuredClone(week.days);
 assert.equal(highlightedWeekChanges(week).length,3);
 assert.equal(clearCellHighlight(week,first),true);
 assert.deepEqual(highlightedWeekChanges(week),[empty,extra]);
 assert.equal(clearCellHighlight(week,first),false);
 assert.equal(clearCellHighlight(week,{day:7,kind:'shift',row:0,band:0}),false);
 assert.equal(clearCellHighlight(week,empty),true);
 assert.deepEqual(highlightedWeekChanges(week),[extra]);
 assert.equal(clearCellHighlight(week,extra),true);
 assert.deepEqual(week.confirmation,confirmed);
 assert.deepEqual(week.days,edited);
 assert.equal(changedSinceConfirmation(week).length,3);
 assert.deepEqual(highlightedWeekChanges(week),[]);
 assert.equal(week.highlightAcknowledgement.cells.length,3);
 // A later return to the original confirmed value is a new change; clearing
 // it removes just that override and leaves the other acknowledgements intact.
 week.days[0].shifts[0][0]=originalShift;
 week.days[1].extras[1]=null;
 assert.deepEqual(highlightedWeekChanges(week),[first,extra]);
 assert.equal(clearCellHighlight(week,first),true);
 assert.deepEqual(highlightedWeekChanges(week),[extra]);
 assert.equal(week.highlightAcknowledgement.cells.length,2);
 assert.equal(clearCellHighlight(week,extra),true);
 assert.equal(week.highlightAcknowledgement.cells.length,1);
 week.days[2].shifts[0][0].end=480;
 assert.deepEqual(highlightedWeekChanges(week),[{day:2,kind:'shift',row:0,band:0}]);
 assert.deepEqual(week.confirmation,confirmed);
});

test('強調解除の状態は店舗・週別のバックアップに保持し、クラウド送信対象を増やさない',async()=>{
 const {projectScheduleRoot,mergeScheduleRoot}=await import('../schedule-sync.js');
 const root=migrate(),store=root.stores[0],week=store.weeks[store.current];
 const other=structuredClone(store);other.id='other';root.stores.push(other);
 const next=addDays(store.current,7);ensureWeek(store,next);
 prepareWeekFinalizations(root,structuredClone(root),{today:'2026-10-15',at:'2026-10-15T00:00:00Z'});
 for(const item of [week,store.weeks[next],other.weeks[other.current]])item.days[0].shifts[0][0].end=480;
 const priorPayload=projectScheduleRoot(root);
 assert.equal(clearCellHighlight(week,{day:0,kind:'shift',row:0,band:0}),true);
 assert.equal(highlightedWeekChanges(store.weeks[next]).length,1);
 assert.equal(highlightedWeekChanges(other.weeks[other.current]).length,1);
 assert.deepEqual(projectScheduleRoot(root),priorPayload);
 const backup=parseBackup(backupText(root)),restored=backup.stores[0].weeks[store.current];
 assert.deepEqual(restored.highlightAcknowledgement,week.highlightAcknowledgement);
 assert.deepEqual(highlightedWeekChanges(restored),[]);
 const merged=mergeScheduleRoot(priorPayload,root);
 assert.deepEqual(highlightedWeekChanges(merged.stores[0].weeks[store.current]),[]);
 const remote=structuredClone(priorPayload);remote.stores[0].weeks[store.current].days[0].shifts[0][0].end=510;
 const changed=mergeScheduleRoot(remote,root);
 assert.deepEqual(highlightedWeekChanges(changed.stores[0].weeks[store.current]),[{day:0,kind:'shift',row:0,band:0}]);
 const otherConfirmation=structuredClone(remote);
 otherConfirmation.stores[0].weeks[store.current].confirmation.confirmedAt='2026-10-16T00:00:00Z';
 assert.equal(Object.hasOwn(mergeScheduleRoot(otherConfirmation,root).stores[0].weeks[store.current],'highlightAcknowledgement'),false);
});

test('強調解除は端末の保存失敗時に元の色分けを維持し、正常時にもクラウド保存を起動しない',()=>{
 const root=migrate(),store=root.stores[0],week=store.weeks[store.current];
 prepareWeekFinalizations(root,structuredClone(root),{today:'2026-10-15',at:'2026-10-15T00:00:00Z'});
 week.days[0].shifts[0][0].end=480;
 const memory=new Map([['shift-ipad-stores-v2',JSON.stringify(root)]]);
 let fail=true;const saved=[];
 const manager=createStateManager({storage:{getItem:k=>memory.get(k)??null,setItem:(k,v)=>{if(fail)throw Error('quota');memory.set(k,v);}},onSaved:(_,options)=>saved.push(options),onBeforeSave:(candidate,previous)=>prepareWeekFinalizations(candidate,previous,{today:'2026-10-15'})});
 const current=()=>manager.getState().weeks[manager.getState().current];
 const before=JSON.stringify(manager.getRoot());
 assert.equal(manager.persistChange(()=>clearCellHighlight(current(),{day:0,kind:'shift',row:0,band:0}),true,false),false);
 assert.equal(JSON.stringify(manager.getRoot()),before);
 assert.equal(highlightedWeekChanges(current()).length,1);
 assert.equal(saved.length,0);
 fail=false;
 assert.equal(manager.persistChange(()=>clearCellHighlight(current(),{day:0,kind:'shift',row:0,band:0}),true,false),true);
 assert.deepEqual(highlightedWeekChanges(current()),[]);
 assert.deepEqual(saved,[{edit:true,sync:false}]);
 assert.equal(manager.undoLast().ok,true);
 assert.equal(highlightedWeekChanges(current()).length,1);
 assert.deepEqual(current().confirmation,week.confirmation);
});

test('不正な強調解除データはバックアップ検証で拒否する',()=>{
 const root=migrate(),store=root.stores[0],week=store.weeks[store.current];
 prepareWeekFinalizations(root,structuredClone(root),{today:'2026-10-15',at:'2026-10-15T00:00:00Z'});
 week.days[0].shifts[0][0].end=480;clearCellHighlight(week,{day:0,kind:'shift',row:0,band:0});
 const valid=structuredClone(week.highlightAcknowledgement);
 for(const broken of [
  {...valid,confirmedAt:'2026-10-16T00:00:00Z'},
  {...valid,cells:[...valid.cells,...valid.cells]},
  {...valid,cells:[{...valid.cells[0],day:7}]},
  {...valid,cells:[{...valid.cells[0],value:{...valid.cells[0].value,end:0}}]}
 ]){
  week.highlightAcknowledgement=broken;
  assert.throws(()=>validateRoot(root));
 }
 week.highlightAcknowledgement=valid;
 assert.doesNotThrow(()=>validateRoot(root));
});

test('再設定メール要求は既存アカウントのメールと固定コールバックだけ送信する',async()=>{
 const {requestPasswordReset}=await import('../password-recovery.js');
 const calls=[];
 const mock=async(url,options)=>{calls.push([url,options]);return {ok:true,status:200};};
 await requestPasswordReset('manager@test.invalid',mock);
 assert.equal(calls.length,1);
 const [url,options]=calls[0],parsed=new URL(url);
 assert.equal(parsed.pathname,'/auth/v1/recover');
 assert.equal(parsed.searchParams.get('redirect_to'),'https://kazutake1.github.io/shift-webapp/');
 assert.deepEqual(JSON.parse(options.body),{email:'manager@test.invalid'});
 assert.equal(options.headers.Authorization,undefined);
 await assert.rejects(()=>requestPasswordReset('manager@test.invalid',async()=>({ok:false,status:429})),/上限/);
 await assert.rejects(()=>requestPasswordReset('manager@test.invalid',async()=>{throw Error('SECRET');}),/通信できません/);
});

test('再設定リンク以外のセッション・エラー・通常のアプリハッシュを区別する',async()=>{
 const {recoveryFromHash,recoveryFromLocation}=await import('../password-recovery.js');
 assert.equal(recoveryFromHash('#settings'),null);
 assert.deepEqual(recoveryFromHash('#type=recovery&access_token=fake'),{token:'fake'});
 assert.deepEqual(recoveryFromHash('#type=signup&access_token=fake'),{token:null});
 assert.deepEqual(recoveryFromHash('#type=recovery&access_token=fake&error_code=otp_expired'),{token:null});
 assert.deepEqual(recoveryFromHash('#type=recovery'),{token:null});
 assert.deepEqual(recoveryFromHash('#refresh_token=fake'),{token:null});
 assert.deepEqual(recoveryFromHash('#error=access_denied'),{token:null});
 assert.deepEqual(recoveryFromHash('#type=recovery&access_token=fake&access_token=fake2'),{token:null});
 assert.deepEqual(recoveryFromHash('#type=recovery&type=signup&access_token=fake'),{token:null});
 assert.deepEqual(recoveryFromHash('#type=recovery&access_token=fake&error_description=expired'),{token:null});
 assert.deepEqual(recoveryFromLocation('#type=recovery&access_token=fake','?code=unexpected'),{token:null});
 assert.deepEqual(recoveryFromLocation('','?access_token=unexpected'),{token:null});
 assert.equal(recoveryFromLocation('#settings','?cache=1'),null);
});

test('再設定は管理者の有効なトークンを確認し、シフト同期や保存を実行しない',async()=>{
 const {verifyRecovery,updateRecoveryPassword}=await import('../password-recovery.js');
 const calls=[];
 const mock=async(url,options)=>{
  calls.push([url,options]);
  const path=new URL(url).pathname;
  return {ok:true,status:200,json:async()=>path==='/auth/v1/user'?{id:'fake-manager',email:'manager@test.invalid'}:[{user_id:'fake-manager'}]};
 };
 assert.equal((await verifyRecovery('fake',mock)).id,'fake-manager');
 assert.equal(await updateRecoveryPassword('fake','fictional-password',mock),true);
 assert.deepEqual(calls.map(([url,o])=>[new URL(url).pathname,o.method||'GET']),[['/auth/v1/user','GET'],['/rest/v1/shift_app_admins','GET'],['/auth/v1/user','PUT']]);
 assert.deepEqual(JSON.parse(calls[2][1].body),{password:'fictional-password'});
 assert.equal(calls[2][1].headers.Authorization,'Bearer fake');
 await assert.rejects(()=>verifyRecovery('fake',async()=>({ok:false,status:401})),/無効/);
 await assert.rejects(()=>verifyRecovery('fake',async url=>({ok:true,json:async()=>url.includes('/rest/')?[]:{id:'not-admin'}})),/管理者ではありません/);
 await assert.rejects(()=>updateRecoveryPassword('fake','short',mock),/8文字/);
 await assert.rejects(()=>updateRecoveryPassword('fake','fictional-password',async()=>({ok:false,status:400,json:async()=>({code:'same_password'})})),/異なる/);
});
