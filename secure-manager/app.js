import {APP_MODE} from './supabase-config.js';
const production=APP_MODE==='production';
import {secureSession} from './secure-session.js';
import {createBiometricSettings} from './biometric-settings.js';
const protectedSession=secureSession();
import {createBirthdayUi} from './birthday-ui.js';
import {holidayYears} from './holidays.js';
import {monday,bands,addDays,timeLabel,timeValue,workingTimes,shiftLabel,timedTextLabel,dayInfo,ensureWeek,copyPreviousWeekEmployeeShifts,makeShift,employeeShiftName,employeeShiftConflicts,employeeAvailableOn,fixedSetting,fixedTextAt} from './model.js';
import {aggregateShiftHours,formatShiftMinutes} from './shift-aggregation.js';
import {createStoreUi} from './store-dialog.js';
import {openBackupDialog} from './backup-dialog.js';
import {createEmployeeUi,withinFirstMonth} from './employee-dialog.js';
import {createStateManager} from './state-manager.js';
import {createPrintPdf} from './print-pdf.js';
import {createCloudSync} from './cloud-sync.js';
import {employeeViewConfig} from './employee-view-config.js';
import {createEmployeeViewBridge} from './employee-view-bridge.js';
import {localToday,hasDueUnconfirmedWeeks,prepareWeekFinalizations,highlightedWeekChanges,clearCellHighlight} from './week-finalization.js';
const $=s=>document.querySelector(s);
const CLOUD_CONFLICT_MESSAGE='別の端末でシフトが更新されています。\n\nこの端末からの保存・削除は停止しました。\n設定 → 複数端末共有 →「クラウドから最新を読み込む」を実行してください。';
let preview=false,activeCell=null,backupAt='',aggregationInvalidate=null;
try{backupAt=protectedSession.storage.getItem('shift-last-backup')||'';}catch{}

function updateTools(){
 const date=new Date(backupAt);
 $('#backup-date').textContent=backupAt&&!isNaN(date)
  ?`最終バックアップ作成：${date.toLocaleString('ja-JP')}`
  :'バックアップはまだ作成していません';
}

function setSaveStatus(text=''){
 const host=$('#save-status'),saved=$('#saved');
 saved.textContent=text;
 host.hidden=!text;
}

function setUndoAvailable(available){
 document.querySelectorAll('[data-undo]').forEach(button=>button.disabled=!available);
}

let cloudSync=null,employeeView=null;
let verifiedMigrationRoot=null;
const stateManager=createStateManager({
 storage:protectedSession.storage,
 onStatus:text=>protectedSession.deliverStatus(()=>setSaveStatus(text)),
 onUndoChange:setUndoAvailable,
 onRollback:()=>render(),
 onSaveFailure:()=>alert('変更を端末に保存できなかったため、今回の変更は反映していません。空き容量を確認してください。'),
 onSaved:(root,{sync})=>{if(sync){const snapshot=structuredClone(root);protectedSession.storage.whenIdle().then(ok=>{if(ok)cloudSync?.queueSave(snapshot);});}},
 onBeforeSave:(candidate,previous)=>prepareWeekFinalizations(candidate,previous),
 onCloudConflictBlocked:()=>alert(CLOUD_CONFLICT_MESSAGE)
});

const persistChange=(change,edit=true,sync=edit)=>stateManager.persistChange(change,edit,sync);
const replaceRoot=(candidate,options)=>stateManager.replaceRoot(candidate,options);

function undo(){
 if(!stateManager.canUndo())return;
 const body=openDialog('直前の操作を取り消しますか？');
 const actions=el('div',{class:'actions'});
 actions.append(button('いいえ',close),button('はい',()=>{
  const result=stateManager.undoLast();
  if(!result.ok){
   if(result.reason==='empty'){close();return;}
   error.textContent=result.message;
   return;
  }
  render();close();
 },'primary'));
 const error=el('p',{class:'error',role:'alert'});
 body.append(error,actions);
 actions.firstElementChild.focus();
}
function el(tag,attrs={},text=''){const n=document.createElement(tag);for(const [k,v]of Object.entries(attrs)){if(k==='class')n.className=v;else n.setAttribute(k,v);}n.textContent=text;return n;}
function button(text,fn,cls=''){const n=el('button',{type:'button',class:cls},text);n.onclick=fn;return n;}
function week(){const state=stateManager.getState();return state.weeks[state.current];}
function period(){const state=stateManager.getState();return `${state.current.replaceAll('-','/')} — ${addDays(state.current,6).replaceAll('-','/')}`;}
function fitText(){
 document.querySelectorAll('td.slot button,td.notes-cell button').forEach(n=>{
  n.style.removeProperty('font-size');
  const name=n.querySelector('.employee-name');
  if(name){
   const caption=n.querySelector('.employee-caption');
   caption.style.removeProperty('font-size');
   if(!n.clientWidth)return;
   const style=getComputedStyle(n);
   const available=n.clientWidth-parseFloat(style.paddingLeft)-parseFloat(style.paddingRight)-2;
   let size=parseFloat(getComputedStyle(caption).fontSize);
   // Keep name and time at the base size when they fit; reduce both together only as needed.
   while(size>1&&caption.offsetWidth>available){
    size=Math.max(1,size-.25);caption.style.fontSize=size+'px';
   }
   return;
  }
  if(!n.textContent)return;
  let size=parseFloat(getComputedStyle(n).fontSize);
  while(size>6&&(n.scrollHeight>n.clientHeight+1||n.scrollWidth>n.clientWidth+1)){
   size-=.5;n.style.setProperty('font-size',size+'px','important');
  }
 });
 drawRules();
}
// 用紙幅を先に確定してから文字と罫線を計測する。印刷中の再計測は抑える。
let printLayoutActive=false,printRequested=false,printRecoveryTimer=0;
const printMedia=window.matchMedia('print');
const isAppleMobile=()=>/iPhone|iPad|iPod/.test(navigator.userAgent)||(navigator.platform==='MacIntel'&&navigator.maxTouchPoints>1);
const isIpad=()=>/iPad/.test(navigator.userAgent)||(navigator.platform==='MacIntel'&&navigator.maxTouchPoints>1);
if(isIpad())document.documentElement.classList.add('ipad-device');
let lastPrintPdfUrl='',lastPrintPdfFile=null,previewPdfGeneration=0;
function preparePrint(){
 clearTimeout(printRecoveryTimer);
 printLayoutActive=true;
 document.body.classList.add('print-layout');
 fitText();
}
function finishPrint(){
 clearTimeout(printRecoveryTimer);printRecoveryTimer=0;
 if(!printLayoutActive){printRequested=false;return;}
 document.body.classList.remove('print-layout');
 printLayoutActive=false;printRequested=false;
 requestAnimationFrame(fitText);
}
function schedulePrintRecovery(delay=1200){
 clearTimeout(printRecoveryTimer);
 printRecoveryTimer=setTimeout(()=>{
  if(printRequested&&!printMedia.matches&&!document.hidden)finishPrint();
 },delay);
}
async function printSchedule(){
 if(printRequested)return;
 printRequested=true;
 try{
  preparePrint();
  await document.fonts.ready;
  await new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)));
  fitText();
  window.print();
  // iPhone / iPadではafterprintが戻らない場合があるため、通常画面へ戻す保険を入れる。
  schedulePrintRecovery();
 }catch(error){finishPrint();alert(`印刷できませんでした：${error.message}`);}
}
if(typeof ResizeObserver!=='undefined')new ResizeObserver(()=>{if(!printLayoutActive)drawRules();}).observe($('#schedule'));
printMedia.addEventListener('change',event=>{if(event.matches)preparePrint();else finishPrint();});
window.addEventListener('resize',()=>{if(!printLayoutActive)fitText();});
window.addEventListener('beforeprint',preparePrint);
window.addEventListener('afterprint',finishPrint);
window.addEventListener('focus',()=>{if(printRequested)schedulePrintRecovery(300);});
window.addEventListener('pageshow',()=>{if(printRequested)schedulePrintRecovery(300);});
document.addEventListener('visibilitychange',()=>{if(!document.hidden&&printRequested)schedulePrintRecovery(300);});
window.addEventListener('storage',event=>{
 if(!stateManager.handleStorageEvent(event))return;
 alert('別のタブまたはウインドウでシフトデータが変更されました。上書きを防ぐため、この画面からの保存を停止しました。アプリを開き直してください。');
});

function drawRules(){
  const table=$('#schedule'),host=table.parentElement;
  host.querySelector('.table-rules')?.remove();
  const rect=table.getBoundingClientRect();if(!rect.width)return;
  const ns='http://www.w3.org/2000/svg',svg=document.createElementNS(ns,'svg');
  svg.setAttribute('preserveAspectRatio','none');
  svg.setAttribute('class','table-rules');svg.setAttribute('aria-hidden','true');
  svg.setAttribute('width',rect.width);svg.setAttribute('height',rect.height);
  svg.setAttribute('viewBox',`0 0 ${rect.width} ${rect.height}`);
  const hostRect=host.getBoundingClientRect();
  svg.style.left=(rect.left-hostRect.left+host.scrollLeft)+'px';svg.style.top=(rect.top-hostRect.top+host.scrollTop)+'px';
  const line=(x1,y1,x2,y2,width=2,color='#111')=>{const n=document.createElementNS(ns,'line');for(const [key,value] of Object.entries({x1,y1,x2,y2,stroke:color,'stroke-width':width}))n.setAttribute(key,value);svg.append(n);};
  const bounds=n=>{const r=n.getBoundingClientRect();return {left:r.left-rect.left,right:r.right-rect.left,top:r.top-rect.top,bottom:r.bottom-rect.top};};
  const first=table.querySelector('tbody tr'),date=bounds(first.querySelector('.date-cell')),notes=bounds(first.querySelector('.notes-cell'));
  // Every vertical rule uses the measured hourly header boundaries.
  const hours=[...table.querySelectorAll('thead th')].slice(1,-1);
  const ticks=hours.map(n=>bounds(n).left);
  ticks.push(bounds(table.querySelector('.notes-head')).left);
  const major=new Set([0,3,7,11,16,24]);
  const header=bounds(table.querySelector('thead'));
  for(let i=1;i<24;i++)if(!major.has(i))line(ticks[i],0,ticks[i],header.bottom,.65,'#bbb');
  table.querySelectorAll('tbody tr').forEach(row=>{
    let offset=0;
    row.querySelectorAll('.slot').forEach(cell=>{
      const span=cell.colSpan,r=bounds(cell);
      if(!cell.classList.contains('occupied')){
        for(let i=offset+1;i<offset+span;i++)line(ticks[i],r.top,ticks[i],r.bottom,.65,'#bbb');
      }
      offset+=span;
    });
  });
  // Match the inner heavy rules even when the print layout uses a thinner table border.
  const outer=2;
  line(outer/2,0,outer/2,rect.height,outer);line(rect.width-outer/2,0,rect.width-outer/2,rect.height,outer);
  line(0,outer/2,rect.width,outer/2,outer);line(0,rect.height-outer/2,rect.width,rect.height-outer/2,outer);
  line(0,header.bottom-1,rect.width,header.bottom-1,1);line(0,header.bottom+1,rect.width,header.bottom+1,1);
  line(date.right,header.bottom,date.right,rect.height);
  major.forEach(i=>line(ticks[i],0,ticks[i],rect.height));
  table.querySelectorAll('tr.extra').forEach((row,i)=>{const r=bounds(row);line(date.right,r.top,notes.left,r.top);if(i<6)line(0,r.bottom,rect.width,r.bottom);});
  host.append(svg);
}

function render(){aggregationInvalidate?.();const root=stateManager.getRoot(),state=stateManager.getState(),storageError=stateManager.getStorageError();renderBirthdays();const table=$('#schedule');table.replaceChildren();const cols=el('colgroup');cols.append(el('col',{class:'date'}),el('col',{class:'day'}));for(let i=0;i<24;i++)cols.append(el('col'));cols.append(el('col',{class:'notes'}));table.append(cols);const head=el('thead'),hr=el('tr');hr.append(el('th',{colspan:2,class:'month'},`${Number(state.current.slice(5,7))}月`));for(let i=0;i<24;i++)hr.append(el('th',{scope:'col',class:[0,3,7,11,16].includes(i)?'boundary':''},String((i+6)%24)));hr.append(el('th',{scope:'col',class:'notes-head'},'備考'));head.append(hr);table.append(head);const body=el('tbody');const marked=new Set(highlightedWeekChanges(week()).map(item=>`${item.day}-${item.kind}-${item.row??''}-${item.band??''}`));week().days.forEach((day,d)=>{const info=dayInfo(day.date);for(let row=0;row<5;row++){const tr=el('tr',{class:row===0?'day-start':row===4?'extra':''});if(row===0){const date=el('td',{rowspan:5,class:`date-cell ${info.color} ${day.date.endsWith("-01")?"month-date":""}`,title:info.holiday},day.date.endsWith('-01')?`${Number(day.date.slice(5,7))}/${Number(day.date.slice(8))}`:String(Number(day.date.slice(8))));date.append(el('small',{},'日'));tr.append(date,el('td',{rowspan:4,class:`day-cell ${info.color}`,title:info.holiday},'日月火水木金土'[info.weekday]));}if(row===4)tr.append(el('td',{class:'day-blank'}));bands.forEach((band,b)=>{let label='';if(row===0)label=fixedTextAt(state.fixed[b],day.date,b);else if(row===4){const extra=day.extras[b];if(extra?.type==='training'){const timed={...extra,start:Number.isInteger(extra.start)?extra.start:band.start,end:Number.isInteger(extra.end)?extra.end:band.end};label=`トレーニング：${shiftLabel(timed,b)}`;}else if(extra?.type==='task'){const start=Number.isInteger(extra.start)?extra.start:band.start,end=Number.isInteger(extra.end)?extra.end:band.end;label=timedTextLabel(extra.text,start,end,b);}}else label=shiftLabel(day.shifts[row-1][b],b);const changedKey=row===4?`${d}-extra--${b}`:row>0?`${d}-shift-${row-1}-${b}`:'';const td=el('td',{colspan:(band.end-band.start)/60,class:`slot ${row>=1&&row<=3?'employee-slot':''} ${label?'occupied':''} ${marked.has(changedKey)?'post-confirm-change':''}`,style:`--hours:${(band.end-band.start)/60}`});const btn=button(label,()=>openCell(d,row,b));btn.setAttribute('aria-label',`${day.date} ${['固定作業','従業員①','従業員②','予備従業員','不定期作業／トレーニング'][row]} ${timeLabel(band.start)}〜${timeLabel(band.end)} ${label||'空欄'}${marked.has(changedKey)?' 変更あり':''}`);if(row>=1&&row<=3&&label){const shift=day.shifts[row-1][b];const caption=el('span',{class:'employee-caption'});caption.append(el('span',{class:'employee-name'},shift.name));const suffix=label.slice(shift.name.length);if(suffix)caption.append(el('span',{class:'employee-time'},suffix));btn.replaceChildren(caption);}else if(label.length>9)btn.classList.add('long');td.append(btn);tr.append(td);});if(row===0){const td=el('td',{rowspan:5,class:'notes-cell'}),btn=button(day.notes,()=>openNotes(d));btn.setAttribute('aria-label',`${day.date} 備考 ${day.notes||'空欄'}`);td.append(btn);tr.append(td);}body.append(tr);}});table.append(body);$('#week-label').textContent=period();$('#paper-period').textContent=period();$('#store-name').textContent=state.store;$('#settings-store').textContent=`選択中の店舗：${state.store}`;$('#store').replaceChildren(...root.stores.map(s=>el('option',{value:s.id},s.store||'名称未設定')));$('#store').value=state.id;const unsupported=week().days.some(d=>!dayInfo(d.date).supported);$('#notice').textContent=storageError||(unsupported?`この週には祝日データ未収録の年が含まれます。祝日の赤表示は未判定です（対応：${holidayYears.join("・")}年）。`:'');renderWeekConfirmation();requestAnimationFrame(fitText);}
function renderWeekConfirmation(){
 const confirmed=week().confirmation;
 const status=$('#week-confirm-status');
 status.textContent=confirmed?'確定済み':'';
 status.hidden=!confirmed;
}
function autoConfirmOverdue(){
 if(protectedSession.storage.isPending()||protectedSession.storage.isFailed())return false;
 if(!hasDueUnconfirmedWeeks(stateManager.getRoot(),localToday()))return false;
 if(!stateManager.persistChange(()=>{},false,false))return false;
 render();
 return true;
}
function openDialog(title,cell){
 $('#dialog-title').textContent=title;
 const body=$('#dialog-body');body.replaceChildren();
 if(cell&&highlightedWeekChanges(week()).some(item=>item.day===cell.day&&item.kind===cell.kind&&item.row===cell.row&&item.band===cell.band)){
  const state=stateManager.getState(),storeId=state.id,weekStart=state.current;
  const value=()=>JSON.stringify(cell.kind==='shift'?week().days[cell.day].shifts[cell.row][cell.band]:week().days[cell.day].extras[cell.band]);
  const initial=value();
  const control=el('div',{class:'cell-highlight-action'});
  control.append(button('このセルの強調を解除',()=>{
   const current=stateManager.getState();
   if(current.id!==storeId||current.current!==weekStart||value()!==initial){alert('シフトが更新されました。開き直してください。');close();render();return;}
   // Only the current cell's display state is saved, never the edit draft.
   if(!persistChange(()=>clearCellHighlight(week(),cell),true,false))return;
   control.remove();render();$('#close').focus();
  }));
  body.append(control);
 }
 if(!$('#editor').open)$('#editor').showModal();
 return body;
}
function close(){ $('#editor').close();activeCell=null;}
$('#close').onclick=close;
function field(label,input){const wrapper=el('label',{class:'field'},label);wrapper.append(input);return wrapper;}
function hint(parent,text){parent.append(el('p',{class:'hint'},text));}
function confirmChange(existing){return !existing||confirm('登録済みの内容を変更しますか？');}
function commit(fn,sync=true){if(!persistChange(fn,true,sync))return false;render();close();return true;}
const {renderBirthdays,showStartupBirthdayPopup}=createBirthdayUi({
 getRoot:()=>stateManager.getRoot(),
 replaceRoot,
 persistChange,
 el,
 button
});
const {employeesList,openEmployees}=createEmployeeUi({
 getRoot:()=>stateManager.getRoot(),
 getState:()=>stateManager.getState(),
 openDialog,
 el,
 button,
 field,
 hint,
 confirmChange,
 persistChange,
 renderBirthdays
});
const {openStores,selectStore}=createStoreUi({
 getRoot:()=>stateManager.getRoot(),
 getState:()=>stateManager.getState(),
 persistChange,
 openDialog,
 el,
 button,
 field,
 commit,
 render
});
function confirmShiftOverlap(d,candidate,exclude=null){
 const conflicts=employeeShiftConflicts(week().days[d],candidate,exclude);
 if(!conflicts.length)return true;
 const state=stateManager.getState();
 const employee=state.employees.find(e=>e.id===candidate.employeeId),name=employee?.name||candidate.name;
 const registered=[...new Set(conflicts.map(({shift})=>`${timeLabel(shift.start)}〜${timeLabel(shift.end)}`))].join('、');
 return confirm(`勤務時間が重複しています。\n従業員：${name}\n登録済み：${registered}\n今回：${timeLabel(candidate.start)}〜${timeLabel(candidate.end)}\n\nこのまま保存しますか？`);
}
function openCell(d,row,b){activeCell={d,row,b};if(row===0)return openFixed();if(row===4)return openExtra(d,b);const existing=week().days[d].shifts[row-1][b];if(existing)return editShift(d,row,b,structuredClone(existing));const body=openDialog('従業員を選択',{day:d,kind:'shift',row:row-1,band:b});hint(body,`${week().days[d].date}　${timeLabel(bands[b].start)}〜${timeLabel(bands[b].end)} ／ 時間帯に関係なく全従業員を表示`);employeesList(body,e=>{if(b===3||b===4)return chooseShiftDuration(d,row,b,e);const candidate=makeShift(e,b);if(confirmShiftOverlap(d,candidate))commit(()=>week().days[d].shifts[row-1][b]=candidate);},null,e=>employeeAvailableOn(e,week().days[d].date));}
function chooseShiftDuration(d,row,b,employee){
 const options=b===3
  ?[{start:1020,end:1200,label:'17:00〜20:00'},{start:1020,end:1320,label:'17:00〜22:00'}]
  :[{start:1320,end:1500,label:'22:00〜翌1:00'},{start:1320,end:1800,label:'22:00〜翌6:00'}];
 const body=openDialog('勤務時間を選択');
 hint(body,`${employeeShiftName(employee)}さんの勤務時間を選択してください。`);
 for(const option of options){
  body.append(button(option.label,()=>{
   const candidate=makeShift(employee,b,option.start,option.end);
   if(confirmShiftOverlap(d,candidate))commit(()=>week().days[d].shifts[row-1][b]=candidate);
  }));
 }
 body.append(button('従業員を選び直す',()=>openCell(d,row,b)));
}
function editShift(d,row,b,draft){const body=openDialog('勤務を編集',{day:d,kind:'shift',row:row-1,band:b});const name=button(`${draft.name}　変更`,()=>{try{Object.assign(draft,workingTimes(start.value,end.value));}catch{}const picker=openDialog('従業員を変更');employeesList(picker,e=>editShift(d,row,b,{...draft,employeeId:e.id,name:employeeShiftName(e)}),draft.employeeId,e=>employeeAvailableOn(e,week().days[d].date));picker.append(button('戻る',()=>editShift(d,row,b,draft)));});body.append(name);const start=el('input',{type:'time',required:'',value:timeValue(draft.start)}),end=el('input',{type:'time',required:'',value:timeValue(draft.end)});const rowEl=el('div',{class:'row'});rowEl.append(field('開始時刻',start),field('終了時刻',end));body.append(rowEl);hint(body,'6:00から翌朝6:00までの勤務を入力。0:00〜5:59は翌日として扱います。');if(b===3){body.append(button('17:00〜20:00',()=>{start.value='17:00';end.value='20:00';}));}if(b===4){body.append(button('22:00〜翌1:00',()=>{start.value='22:00';end.value='01:00';}),button('22:00〜翌6:00',()=>{start.value='22:00';end.value='06:00';}));}const err=el('p',{class:'error',role:'alert'});body.append(err);const actions=el('div',{class:'actions'});actions.append(button('削除',()=>{if(confirm('この勤務を削除しますか？'))commit(()=>week().days[d].shifts[row-1][b]=null);},'danger'),button('保存',()=>{try{const times=workingTimes(start.value,end.value);const candidate={...draft,...times};const employee=stateManager.getState().employees.find(item=>item.id===candidate.employeeId);if(!employee||!employeeAvailableOn(employee,week().days[d].date)){err.textContent='この従業員はこの日には在籍していないため保存できません。';return;}if(confirmChange(true)&&confirmShiftOverlap(d,candidate,{row:row-1,band:b}))commit(()=>week().days[d].shifts[row-1][b]=candidate);}catch(e){err.textContent=e.message;}},'primary'));body.append(actions);}
function openNotes(d){const body=openDialog('備考');const input=el('textarea',{rows:6,maxlength:180});input.value=week().days[d].notes;body.append(field('自由入力（180文字まで）',input),button('保存',()=>{if(confirmChange(week().days[d].notes&&week().days[d].notes!==input.value))commit(()=>week().days[d].notes=input.value,false);},'primary'));}
function openExtra(d,b){
 const existing=week().days[d].extras[b],band=bands[b],ipad=isIpad();
 const body=openDialog('不定期作業／トレーニング',{day:d,kind:'extra',band:b});
 hint(body,'この枠は翌週へコピーされません。各時間帯につき1件です。');
 const tabs=el('div',{class:'row'}),content=el('div');body.append(tabs,content);
 const remove=existing?button('削除',()=>{if(confirm('この登録を削除しますか？'))commit(()=>week().days[d].extras[b]=null);},'danger'):null;
 const trainingEditor=(draft)=>{
  content.replaceChildren();
  const start=el('input',{type:'time',required:'',value:timeValue(Number.isInteger(draft.start)?draft.start:band.start)});
  const end=el('input',{type:'time',required:'',value:timeValue(Number.isInteger(draft.end)?draft.end:band.end)});
  const change=button(`${draft.name}　変更`,()=>{
   let times={};try{times=workingTimes(start.value,end.value);}catch{}
   content.replaceChildren();
   employeesList(content,e=>trainingEditor({...draft,...times,employeeId:e.id,name:employeeShiftName(e)}),draft.employeeId,e=>withinFirstMonth(e,week().days[d].date)&&employeeAvailableOn(e,week().days[d].date));
   content.append(button('戻る',()=>trainingEditor({...draft,...times})));
  });
  if(ipad)change.classList.add('training-employee-change');
  const rowEl=el('div',{class:'row'});rowEl.append(field('開始時刻',start),field('終了時刻',end));
  const error=el('p',{class:'error',role:'alert'});
  content.append(change,rowEl);
  hint(content,'6:00から翌朝6:00までの時間を入力できます。0:00〜5:59は翌日として扱います。');
  const save=button('保存',()=>{try{const times=workingTimes(start.value,end.value);const employee=stateManager.getState().employees.find(item=>item.id===draft.employeeId);if(!employee||!employeeAvailableOn(employee,week().days[d].date)){error.textContent='この従業員はこの日には在籍していないため保存できません。';return;}if(confirmChange(existing))commit(()=>week().days[d].extras[b]={type:'training',employeeId:draft.employeeId,name:draft.name,...times});}catch(e){error.textContent=e.message;}},'primary');
  if(ipad){
   const actions=el('div',{class:'extra-ipad-actions'});
   actions.append(save);
   if(existing?.type==='training'&&remove)actions.append(remove);
   content.append(error,actions);
  }else content.append(error,save);
 };
 const training=()=>{
  if(existing?.type==='training')return trainingEditor({...existing,start:Number.isInteger(existing.start)?existing.start:band.start,end:Number.isInteger(existing.end)?existing.end:band.end});
  content.replaceChildren();
  hint(content,'入社年月日から1か月以内の従業員だけを表示します。');
  employeesList(content,e=>trainingEditor({type:'training',employeeId:e.id,name:employeeShiftName(e),start:band.start,end:band.end}),null,e=>withinFirstMonth(e,week().days[d].date)&&employeeAvailableOn(e,week().days[d].date));
 };
 const task=()=>{
  content.replaceChildren();
  const input=el('input',{maxlength:40,placeholder:'作業内容'});input.value=existing?.type==='task'?existing.text:'';
  const start=el('input',{type:'time',required:'',value:timeValue(existing?.type==='task'&&Number.isInteger(existing.start)?existing.start:band.start)});
  const end=el('input',{type:'time',required:'',value:timeValue(existing?.type==='task'&&Number.isInteger(existing.end)?existing.end:band.end)});
  const rowEl=el('div',{class:'row'});rowEl.append(field('開始時刻',start),field('終了時刻',end));
  const error=el('p',{class:'error',role:'alert'});
  content.append(field('不定期作業',input),rowEl);
  hint(content,'6:00から翌朝6:00までの時間を入力できます。0:00〜5:59は翌日として扱います。');
  content.append(error,button('登録',()=>{if(!input.value.trim()){input.focus();return;}try{const times=workingTimes(start.value,end.value);if(confirmChange(existing))commit(()=>week().days[d].extras[b]={type:'task',text:input.value.trim(),...times});}catch(e){error.textContent=e.message;}},'primary'));
  if(ipad&&existing?.type==='training'&&remove)body.append(remove);
 };
 tabs.append(button('トレーニング',training),button('不定期作業',task));
 if(existing?.type==='task')task();else training();
 if(remove&&(!ipad||existing?.type!=='training'))body.append(remove);
}
function openFixed(){
  const state=stateManager.getState();
  const body=openDialog('固定作業設定');
  const grid=el('div',{class:'fixed-settings'}),inputs=[];
  bands.forEach((band,b)=>{
    const setting=fixedSetting(state.fixed[b],b);
    const group=el('fieldset',{class:'fixed-setting'});
    group.append(el('legend',{},`${timeLabel(band.start)}〜${timeLabel(band.end)}`));
    const input=el('input',{maxlength:40,value:setting.text});
    group.append(field('作業名',input));
    const timeRow=el('div',{class:'row'});
    const start=el('input',{type:'time',required:'',value:timeValue(setting.start)});
    const end=el('input',{type:'time',required:'',value:timeValue(setting.end)});
    timeRow.append(field('開始時刻',start),field('終了時刻',end));group.append(timeRow);
    const days=el('div',{class:'weekday-options'}),checks=[];
    [1,2,3,4,5,6,0].forEach(day=>{
      const check=el('input',{type:'checkbox',value:day});check.checked=setting.days.includes(day);
      const label=el('label');label.append(check,el('span',{},'日月火水木金土'[day]));
      check.setAttribute('aria-label',`${timeLabel(band.start)}〜${timeLabel(band.end)} ${'日月火水木金土'[day]}曜日`);
      days.append(label);checks.push(check);
    });
    group.append(days);grid.append(group);inputs.push({input,start,end,checks});
  });
  const error=el('p',{class:'error',role:'alert'});
  body.append(grid,error,button('設定を保存',()=>{
    let values;
    try{values=inputs.map(({input,start,end,checks})=>({text:input.value.trim(),days:checks.filter(c=>c.checked).map(c=>Number(c.value)),...workingTimes(start.value,end.value)}));}
    catch(e){error.textContent=e.message;return;}
    if(values.some(v=>v.text&&!v.days.length)){error.textContent='作業名を入力した時間帯には、曜日を1つ以上選んでください。';return;}
    if(confirm('固定作業の設定を変更しますか？選択した曜日に、過去を含む全週で反映します。'))commit(()=>state.fixed=values);
  },'primary'));
}
function navigate(delta,target){const state=stateManager.getState(),next=target||addDays(state.current,delta),existed=!!state.weeks[next];let copied=false;if(!persistChange(()=>{copied=ensureWeek(state,next);state.current=next;},false,!existed))return;render();if(!existed)$('#notice').textContent+=(copied?' 前週の従業員①・②・予備従業員だけをコピーしました。':' 空の週を作成しました。');}
function copyPreviousWeek(){
 const state=stateManager.getState(),current=state.weeks[state.current],previous=state.weeks[addDays(state.current,-7)];
 if(!previous){alert('前週のシフトデータがありません。');return;}
 const hasShifts=current.days.some(day=>day.shifts.some(row=>row.some(Boolean)));
 if(hasShifts&&!confirm('現在週の従業員①・②・予備従業員のシフトを、前週の内容で上書きします。不定期作業／トレーニングと備考は変更しません。コピーしますか？'))return;
 let copied=false;
 if(!persistChange(()=>{copied=copyPreviousWeekEmployeeShifts(state,state.current);} ,false,true))return;
 if(!copied)return;
 render();
 $('#notice').textContent+=' 前週の従業員①・②・予備従業員をコピーしました。';
}
function openBackup(){
 const body=openDialog('バックアップ・復元');
 openBackupDialog({
  body,
  getRoot:()=>stateManager.getRoot(),
  replaceRoot:(candidate,options)=>{cloudSync?.deactivateFixtureSync();if(!protectedSession.storage.blockBeforeRestore())return false;try{return replaceRoot(candidate,options);}finally{protectedSession.storage.cancelRestoreBlock();}},
  isExternalChangeDetected:()=>stateManager.isExternalChangeDetected(),
  onBackupCreated:exportedAt=>{
   backupAt=exportedAt;
   try{protectedSession.storage.setItem('shift-last-backup',backupAt);}catch{}
   updateTools();
  },
  onRestoreSuccess:proof=>{
   verifiedMigrationRoot=proof?.scope==='all'&&proof.encrypted&&JSON.stringify(proof.data)===JSON.stringify(stateManager.getRoot())?JSON.stringify(stateManager.getRoot()):null;
   stateManager.clearStorageError();
   render();
   close();
  }
 });
}
function showSettings(){
 const settings=location.hash==='#settings',birthdays=location.hash==='#birthdays',subpage=settings||birthdays;
 $('#shift-page').hidden=subpage;
 $('#settings-page').hidden=!settings;
 $('#birthday-page').hidden=!birthdays;
 $('#preview').hidden=subpage;
 $('#settings').hidden=subpage;
 $('#header-week-nav').hidden=subpage;
 $('#settings-back').hidden=!settings;
 $('.appbar-context').classList.toggle('settings-context',settings);
 if(settings)$('#settings-back').focus();
 else if(birthdays)$('#birthday-back').focus();
 else requestAnimationFrame(fitText);
}
$('#settings').onclick=()=>{location.hash='settings';};
$('#settings-back').onclick=()=>{location.hash='';};
$('#birthday-list').onclick=()=>{location.hash='birthdays';};
$('#birthday-back').onclick=()=>{location.hash='settings';};
window.addEventListener('hashchange',showSettings);
$('#employees').onclick=openEmployees;$('#fixed').onclick=openFixed;$('#copy-week').onclick=copyPreviousWeek;$('#prev').onclick=()=>navigate(-7);$('#next').onclick=()=>navigate(7);
$('#today').onclick=()=>{const d=new Date();const key=`${d.getFullYear()}-${String(d.getMonth()+1).padStart(2,'0')}-${String(d.getDate()).padStart(2,'0')}`;navigate(0,monday(key));};
document.querySelectorAll('[data-undo]').forEach(b=>b.onclick=undo);
$('#stores').onclick=openStores;$('#backup').onclick=openBackup;
function openAggregation(){
 const state=stateManager.getState();
 const body=openDialog('シフト集計');
 const wrap=el('div',{class:'shift-aggregation'});
 const from=el('input',{type:'datetime-local',required:'',step:'60',value:state.current+'T06:00'});
 const to=el('input',{type:'datetime-local',required:'',step:'60',value:addDays(state.current,7)+'T06:00'});
 const range=el('div',{class:'aggregation-range'});
 range.append(field('開始日時',from),field('終了日時',to));
 let scope='selected';
 const modes=el('div',{class:'aggregation-scope',role:'group','aria-label':'店舗範囲'});
 const result=el('div',{class:'aggregation-result'});
 const error=el('p',{class:'error',role:'alert'});
 const clear=()=>{result.replaceChildren();error.textContent='';};
 aggregationInvalidate=clear;
 const current=button('選択中の店舗',()=>select('selected'));
 const all=button('全店舗',()=>select('all'));
 function select(value){
  scope=value;current.setAttribute('aria-pressed',String(value==='selected'));all.setAttribute('aria-pressed',String(value==='all'));clear();
 }
 modes.append(current,all);select('selected');
 const storeField=el('div',{class:'field aggregation-store-field'},'店舗範囲');
 storeField.append(modes);range.append(storeField);
 const deduct=el('input',{type:'checkbox',id:'aggregation-deduct-break',checked:''});
 deduct.checked=true;
 const breakOption=el('div',{class:'aggregation-break-option'});
 const breakLabel=el('label',{for:deduct.id});
 breakLabel.append(deduct,el('span',{},'休憩時間を差し引く'));
 breakOption.append(breakLabel,el('span',{class:'aggregation-break-rule'},'6〜8時間：45分／8時間超：60分'));
 deduct.addEventListener('change',clear);
 const displayBreak=minutes=>minutes<=60?minutes+'分':formatShiftMinutes(minutes);
 const calculate=button('集計する',()=>{
  clear();
  try{
   if(stateManager.getStorageError())throw Error('保存されたシフトを確認できません。');
   if(stateManager.isCloudConflictDetected())throw Error('別端末でシフトが更新されています。最新データを読み込んでください。');
   const data=aggregateShiftHours(stateManager.getRoot(),{from:from.value,to:to.value,scope,deductBreak:deduct.checked});
   const summary=el('div',{class:'aggregation-summary',role:'status'});
   summary.append(el('span',{},deduct.checked?'合計勤務予定時間（休憩控除後）':'合計シフト予定時間'),el('strong',{id:'aggregation-total'},data.savedDays?formatShiftMinutes(data.totalMinutes):'—'));
   result.append(summary);
   if(deduct.checked&&data.savedDays)result.append(el('p',{class:'aggregation-break-total'},'休憩合計：'+displayBreak(data.breakMinutes)));
   if(data.missingDays){
    const text=scope==='all'?'未作成のシフト日数（店舗ごとの合計）：':'未作成のシフト日数：';
    result.append(el('p',{class:'aggregation-warning',role:'status'},text+data.missingDays+'日。保存済みの範囲のみ集計しています。'));
   }
   if(data.unidentified)result.append(el('p',{class:'aggregation-warning',role:'status'},'従業員ID未設定の勤務 '+data.unidentified+'件は集計外です。'));
   if(data.overlapMinutes)result.append(el('p',{class:'aggregation-warning',role:'status'},'重複勤務 '+formatShiftMinutes(data.overlapMinutes)+' は二重加算していません。'));
   if(!data.rows.length){result.append(el('p',{class:'aggregation-empty'},data.savedDays?'指定期間に該当するシフトがありません。':'指定期間のシフト表は未作成です。'));return;}
   const table=el('table',{class:'aggregation-table'+(deduct.checked?' with-break':''),'aria-label':'従業員別シフト予定時間'});
   const head=el('thead'),tr=el('tr');
   for(const label of (deduct.checked?['従業員','店舗','休憩','休憩控除後']:['従業員','店舗','シフト予定時間']))tr.append(el('th',{scope:'col'},label));
   head.append(tr);table.append(head);
   const tb=el('tbody');
   for(const row of data.rows){
    const item=el('tr'),name=el('td',{},row.displayName);
    if(row.rosterMissing)name.append(el('small',{},'台帳未登録'));
    item.append(name,el('td',{},row.stores.join('・')));if(deduct.checked)item.append(el('td',{},displayBreak(row.breakMinutes)));
    item.append(el('td',{},formatShiftMinutes(row.minutes)));tb.append(item);
   }
   table.append(tb);result.append(table);
  }catch(e){error.textContent=e.message||'集計できませんでした。';}
 },'primary aggregation-calculate');
 from.addEventListener('input',clear);from.addEventListener('change',clear);
 to.addEventListener('input',clear);to.addEventListener('change',clear);
 wrap.append(range,breakOption,calculate,error,result);
 body.append(wrap);
 $('#editor').addEventListener('close',()=>{if(wrap.isConnected)wrap.remove();if(aggregationInvalidate===clear)aggregationInvalidate=null;},{once:true});
}
$('#aggregate-settings').onclick=openAggregation;

function openEmployeeView(){
 const body=openDialog('従業員閲覧');
 body.append(el('p',{role:'status'},'連携：OFF'));
 hint(body,'店舗の公開設定が未完了のため、シフトは送信されません。');
 const result=el('div',{id:'employee-view-store-info',class:'employee-view-store-info','aria-live':'polite'});
 result.hidden=true;
 const check=button('店舗IDを確認',()=>{
  if(!result.hidden){result.hidden=true;result.replaceChildren();check.setAttribute('aria-expanded','false');return;}
  const selected=stateManager.getState();
  result.replaceChildren(el('p',{},`店舗名：${selected.store}`),el('p',{},`店舗ID：${selected.id}`));
  result.hidden=false;check.setAttribute('aria-expanded','true');
 });
 check.setAttribute('aria-controls',result.id);check.setAttribute('aria-expanded','false');
 $('#editor').addEventListener('close',()=>{result.hidden=true;result.replaceChildren();check.setAttribute('aria-expanded','false');},{once:true});
 body.append(check,result);
}
$('#employee-view').onclick=openEmployeeView;

function updateCloudSyncStatus(text){
 const message=text||'複数端末共有：未接続';
 const host=$('#cloud-sync-status');if(host)host.textContent=message;
 const alertHost=$('#cloud-sync-alert');
 if(alertHost){
  const important=/クラウド未同期|接続できません|更新確認に失敗|別の端末で更新されています|同期状態を保存できません|ログイン情報を.*できません|再ログイン|同期を停止|別端末更新|送信結果未確定|復元後の再照合|前回送信未確定|同期状態未確認|追加変更あり|受信停止|端末表示を再読み込み/.test(message);
  alertHost.textContent=important?message:'';
  alertHost.hidden=!important;
 }
}
async function runCloudAction(buttonEl,action,errorEl){
 buttonEl.disabled=true;errorEl.textContent='';
 try{return await action();}catch(error){errorEl.textContent=error.message;return false;}finally{buttonEl.disabled=false;}
}
function openCloudPasswordChange(){
 const current=cloudSync.getStatus();
 if(!current.signedIn||current.reauthRequired){openCloudSync();return;}
 const body=openDialog('パスワード変更');
 const password=el('input',{type:'password',autocomplete:'new-password',minlength:'8',required:''});
 const confirmation=el('input',{type:'password',autocomplete:'new-password',minlength:'8',required:''});
 hint(body,`対象：${current.email||'管理者'}`);
 body.append(field('新しいパスワード（8文字以上）',password),field('新しいパスワード（確認）',confirmation));
 const error=el('p',{class:'error',role:'alert'}),result=el('p',{role:'status'}),actions=el('div',{class:'actions'});
 const back=button('戻る',openCloudSync);
 const change=button('変更する',async()=>{
  if(!password.reportValidity()||!confirmation.reportValidity())return;
  if(password.value!==confirmation.value){error.textContent='パスワードが一致していません。';return;}
  if(!confirm('同期用のパスワードを変更しますか？ 別端末では新しいパスワードでの再ログインが必要になる場合があります。'))return;
  const next=password.value;
  back.disabled=true;$('#close').disabled=true;password.disabled=true;confirmation.disabled=true;
  const dialog=$('#editor'),preventCancel=event=>event.preventDefault();
  dialog.addEventListener('cancel',preventCancel);
  password.value='';confirmation.value='';
  let ok=false;
  try{ok=await runCloudAction(change,()=>cloudSync.changePassword(next),error);}
  finally{
   dialog.removeEventListener('cancel',preventCancel);
   $('#close').disabled=false;back.disabled=false;password.disabled=false;confirmation.disabled=false;
  }
  if(ok){
   password.closest('label').remove();confirmation.closest('label').remove();change.remove();
   result.textContent='パスワードを変更しました。別の端末で新しいパスワードを使ってログインしてください。';
  }
 },'primary');
 actions.append(back,change);body.append(error,result,actions);
}
function openSyncDifferences(){
 const body=openDialog('同期の差分確認'),wrap=el('section',{class:'sync-differences','aria-label':'同期の差分'});
 const result=el('div',{class:'sync-diff-result'}),status=el('p',{role:'status',class:'sync-diff-status'});
 const back=button('戻る',openCloudSync);
 const check=button('再確認',inspect,'primary');
 const actions=el('div',{class:'actions sync-diff-actions'});actions.append(back,check);
 wrap.append(status,result,actions);body.append(wrap);
 hint(wrap,'シフト表の比較のみです。端末・クラウドの保存データは変更しません。');
 $('#editor').addEventListener('close',()=>wrap.remove(),{once:true});
 async function inspect(){
  check.disabled=true;result.replaceChildren();status.textContent='差分を確認しています…';
  try{
   const info=await cloudSync.inspectDifferences();
   if(!wrap.isConnected||!$('#editor').open)return;
   if(!info?.ok){status.textContent=info?.message||'差分を確認できませんでした。';return;}
   status.textContent=info.identical?'シフト表の内容は一致しています。':`差分：${info.rows.length}件`;
   const phase={clean:'同期済み記録',dirty:'未同期の記録',blocked:'復元後の確認待ち',inflight:'前回送信結果未確定'}[info.phase];
   const summary=el('dl',{class:'sync-diff-summary'});
   for(const [label,value] of [['同期記録',phase],['最終同期版',String(info.localRevision)],['クラウド版',String(info.cloudRevision)],['最終同期からの端末変更',info.localChanged?'あり':'なし'],['最終同期からのクラウド変更',info.cloudChanged?'あり':'なし']]){
    summary.append(el('dt',{},label),el('dd',{},value));
   }
   result.append(summary);
   if(!info.rows.length)return;
   const list=el('div',{class:'sync-diff-list'}),more=button('さらに表示',showMore),count=el('p',{class:'hint',role:'status'});
   let offset=0;
   function showMore(){
    for(const row of info.rows.slice(offset,offset+40)){
     const item=el('article',{class:'sync-diff-row'});
     item.append(el('h3',{},row.store+' ／ '+row.date),el('p',{class:'sync-diff-field'},row.field));
     const sides=el('dl',{class:'sync-diff-sides'});
     for(const [label,value] of [['この端末',row.local],['クラウド',row.cloud]]){
      const side=el('div');side.append(el('dt',{},label),el('dd',{},value));sides.append(side);
     }
     item.append(sides);list.append(item);
    }
    offset=Math.min(offset+40,info.rows.length);count.textContent=`${offset}／${info.rows.length}件表示`;more.hidden=offset===info.rows.length;
   }
   result.append(list,count,more);showMore();
  }catch{if(wrap.isConnected)status.textContent='差分を確認できませんでした。';}
  finally{check.disabled=false;}
 }
 void inspect();
}
function openCloudSync(){
 const current=cloudSync.getStatus(),body=openDialog(current.migrationReadOnly&&!production?'移行検証':'複数端末共有');
 if(current.migrationReadOnly&&current.signedIn&&!current.reauthRequired){
  hint(body,production?(current.fixtureSync?.active?'同期中：シフト表のみ共有':current.fixtureSync&&current.fixtureSync.journal!=='未登録'?'同期停止中。差分を確認してください。':'同期停止中。旧版の最新バックアップを復元し、内容を照合してください。'):'移行検証：クラウド書込み停止中');
  const result=el('p',{role:'status'},`照合結果：${current.migrationResult}`),error=el('p',{class:'error',role:'alert'}),actions=el('div',{class:'actions'});
  const compare=button('シフト表を照合',async()=>{await runCloudAction(compare,async()=>{const info=await cloudSync.inspectMigration();result.textContent=`照合結果：${info.result}`;return true;},error);},'primary');
  const logout=button('ログアウト',async()=>{if(await runCloudAction(logout,()=>cloudSync.signOut(),error))close();});
  actions.append(logout,compare);
  if(current.fixtureSync){const syncResult=el('p',{role:'status'},`${production?'同期':'架空同期'}：${current.fixtureSync.phase}`);
   const start=button(production?'同期を開始':'架空同期を開始',async()=>{if(production&&!confirm('旧版・別端末での編集中の作業を終了し、この端末のバックアップとクラウドが一致していることを確認しましたか？'))return;await runCloudAction(start,async()=>{const info=await cloudSync.activateFixtureSync();syncResult.textContent=`${production?'同期':'架空同期'}：${info.status}`;return true;},error);});
   const flush=button(production?'同期を確認':'架空同期を確認',async()=>{await runCloudAction(flush,async()=>{const info=await cloudSync.flushFixtureSync();syncResult.textContent=`${production?'同期':'架空同期'}：${info.status}`;return true;},error);});
   const pull=button(production?'クラウドから最新を読み込む':'架空の最新シフトを読み込む',async()=>{await runCloudAction(pull,async()=>{const info=await cloudSync.pullFixtureSync();syncResult.textContent=`${production?'同期':'架空同期'}：${info.status}`;return true;},error);});
   body.append(syncResult);if(current.fixtureSync.journal!=='未登録')body.append(button('差分を確認',openSyncDifferences,'primary'));actions.append(start,flush,pull);if(production)body.append(button('パスワード変更',openCloudPasswordChange));}
  body.append(result,error,actions);return;
 }
 if(current.signedIn&&!current.reauthRequired){
  hint(body,`ログイン中：${current.email||'管理者'}`);
  hint(body,current.conflicted
   ?'別端末の更新を検出しています。クラウドから最新データを読み込んでください。'
   :current.unsynced
    ?`クラウド未同期です。端末には保存済みです。${current.revision?` 最終同期 rev.${current.revision}`:''}`
    :`シフト表のみ同期：${current.enabled?'有効':'接続確認中'}${current.revision?`（rev.${current.revision}）`:''}`);
  const error=el('p',{class:'error',role:'alert'}),actions=el('div',{class:'actions'});
  const reloadButton=button('クラウドから最新を読み込む',async()=>{
   const warning=current.unsynced
    ?'この端末には未同期のシフト変更があります。最新のシフト表を読み込むと、その変更は失われます。従業員情報と備考はこの端末に残ります。続けますか？'
    :'シフト表をクラウドの最新データで更新しますか？従業員情報と備考はこの端末に残ります。';
   if(!confirm(warning))return;
   const ok=await runCloudAction(reloadButton,()=>cloudSync.reloadFromCloud(),error);
   if(ok){stateManager.clearCloudConflict();render();close();}
  });
  const logoutButton=button('クラウド同期からログアウト',async()=>{
    const ok=await runCloudAction(logoutButton,()=>cloudSync.signOut(),error);
    if(ok)close();
   });
  hint(body,'ログアウトしても、この端末のシフト表・従業員情報・備考は削除されません。');
  body.append(button('パスワード変更',openCloudPasswordChange));
  actions.append(logoutButton,reloadButton);body.append(error,actions);return;
 }
 if(current.migrationReadOnly&&!production)hint(body,'架空アカウント専用。照合のみ行います。');
 else hint(body,'同期されるのはシフト表の内容です。従業員台帳・誕生日／クオカード情報・備考はこの端末だけに保存され、同期されません。共有する表示はシフト表名です（未設定またはフルネームと同じ場合は「従業員」と表示します）。');
 const email=el('input',{type:'email',autocomplete:'username',required:'',placeholder:'メールアドレス'});
 const password=el('input',{type:'password',autocomplete:'current-password',required:'',minlength:'8',placeholder:'8文字以上'});
 if(current.reauthRequired){
  email.value=current.email;
  hint(body,'ログイン情報の有効期限が切れています。同じアカウントで再ログインしてください。未同期のシフトは端末に残ります。');
 }
 body.append(field('メールアドレス',email),field('パスワード',password));
 const error=el('p',{class:'error',role:'alert'}),actions=el('div',{class:'actions'});
 const login=button(current.reauthRequired?'再ログイン':'ログイン',async()=>{
  if(current.migrationReadOnly&&!production&&(email.value.trim()!=='fixture@example.invalid'||password.value!=='fake-password-only')){error.textContent='架空の検証アカウントのみ利用できます。';return;}
  const ok=await runCloudAction(login,()=>cloudSync.signIn(email.value.trim(),password.value),error);if(ok){close();void cloudSync.checkForRemoteUpdate({force:true});}
 },'primary');
 actions.append(login);body.append(error,actions);
}
$('#cloud-sync').onclick=openCloudSync;
const biometricSettings=createBiometricSettings({openDialog,el,button,field,storage:protectedSession.storage,editor:$('#editor')});
const bioButton=button('端末の本人確認',()=>{void biometricSettings.open();});bioButton.id='vault-biometric';
const lockButton=button('ロック',()=>protectedSession.lock());lockButton.id='vault-lock';lockButton.setAttribute('aria-label','ロック');$('#settings-device-menu').append(bioButton,lockButton);
$('#store').onchange=e=>selectStore(e.target.value);
let previewObserver=null;
function closePreview(){
 previewPdfGeneration++;
 previewObserver?.disconnect();previewObserver=null;
 preview=false;document.body.classList.remove('print-mode');
 $('#print-actions')?.remove();
 requestAnimationFrame(()=>{fitText();$('#preview').focus();});
}
async function preparePreviewPdf(generation,shareButton,openLink,status){
 try{
  preparePrint();
  await document.fonts.ready;
  await new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)));
  fitText();
  const pdf=await createPrintPdf($('#paper'));
  finishPrint();
  if(generation!==previewPdfGeneration||!preview)return;
  if(lastPrintPdfUrl)URL.revokeObjectURL(lastPrintPdfUrl);
  lastPrintPdfUrl=URL.createObjectURL(pdf);
  lastPrintPdfFile=new File([pdf],'シフト表.pdf',{type:'application/pdf'});
  openLink.href=lastPrintPdfUrl;
  openLink.hidden=false;
  status.hidden=true;
  if(typeof navigator.share==='function'&&navigator.canShare?.({files:[lastPrintPdfFile]})){
   shareButton.disabled=false;
  }else{
   shareButton.hidden=true;
   openLink.classList.add('primary');
  }
 }catch(error){
  finishPrint();
  if(generation===previewPdfGeneration&&preview){status.hidden=false;status.textContent=`PDFを作成できませんでした：${error.message}`;}
 }
}
function sharePreviewPdf(status){
 if(!lastPrintPdfFile)return;
 try{
  // Share must start inside this tap; preparing the PDF here would lose user activation.
  const result=navigator.share({files:[lastPrintPdfFile]});
  Promise.resolve(result).catch(error=>{
   if(error.name!=='AbortError'){status.hidden=false;status.textContent='共有を開けませんでした。「PDFを開く」をお試しください。';}
  });
 }catch(error){status.hidden=false;status.textContent='共有を開けませんでした。「PDFを開く」をお試しください。';}
}
function previewIcon(paths){
 const svg=document.createElementNS('http://www.w3.org/2000/svg','svg');
 svg.setAttribute('class','preview-icon');svg.setAttribute('viewBox','0 0 24 24');
 svg.setAttribute('fill','none');svg.setAttribute('stroke','currentColor');
 svg.setAttribute('stroke-width','2');svg.setAttribute('stroke-linecap','round');svg.setAttribute('stroke-linejoin','round');
 svg.setAttribute('aria-hidden','true');svg.setAttribute('focusable','false');
 for(const d of paths){const path=document.createElementNS('http://www.w3.org/2000/svg','path');path.setAttribute('d',d);svg.append(path);}
 return svg;
}
function openPreview(){
 if(preview)return;
 // v25と同じ組版を複製する。表示専用の用紙は印刷対象に含めない。
 let paper,css;
 try{
  preparePrint();
  paper=$('#paper').cloneNode(true);
  paper.querySelector('#week-confirm-status')?.remove();
  css=[...document.styleSheets].flatMap(sheet=>[...sheet.cssRules].map(rule=>rule.cssText)).join('\n');
 }finally{finishPrint();}
 const doc=document.implementation.createHTMLDocument('週間シフト表の印刷プレビュー');
 const phonePrintPreview=matchMedia('(max-width:600px), (orientation:landscape) and (max-height:500px) and (max-width:950px) and (pointer:coarse)').matches;
 if(phonePrintPreview)doc.documentElement.classList.add('phone-print-preview');
 const style=doc.createElement('style');
 style.textContent=css+'\nhtml{width:297mm;height:210mm;padding:0;overflow:hidden;background:white}body.print-layout{width:297mm;height:210mm;display:flex;align-items:center}body.print-layout main{width:281mm;margin-left:25mm!important;transform:scale(.9145907473);transform-origin:left center}';
 doc.head.append(style);doc.body.className='print-layout';
 const main=doc.createElement('main');main.append(paper);doc.body.append(main);
 paper.querySelectorAll('button').forEach(n=>n.tabIndex=-1);
 const bar=el('section',{class:'preview-bar no-print',id:'print-actions','aria-label':'印刷プレビュー'});
 const toolbar=el('div',{class:'preview-toolbar'});
 const meta=el('div',{class:'preview-meta'});
 const backButton=button('',closePreview);
 backButton.setAttribute('aria-label','← シフト表に戻る');
 const compactBack=el('span',{class:'preview-label-compact','aria-hidden':'true'});
 compactBack.append(previewIcon(['M19 12H5','m12 19-7-7 7-7']));
 backButton.append(el('span',{class:'preview-label-full'},'← シフト表に戻る'),compactBack);
 const heading=el('h1',{'aria-label':'印刷プレビュー'});
 heading.append(el('span',{class:'preview-label-full'},'印刷プレビュー'),el('span',{class:'preview-label-compact','aria-hidden':'true'},'印刷'));
 toolbar.append(backButton,heading);
 meta.append(el('div',{},`${stateManager.getState().store} ｜ ${period()}`));
 if(isAppleMobile()){
  const status=el('small',{role:'status','aria-live':'polite'},'印刷用PDFを準備しています…');
  const actions=el('div',{class:'preview-actions'});
  const shareButton=button('',()=>sharePreviewPdf(status),'primary');
  shareButton.setAttribute('aria-label',isIpad()?'PDFを印刷':'PDFを共有して印刷');
  const compactShare=el('span',{class:'preview-label-compact','aria-hidden':'true'});
  compactShare.append(previewIcon(['M6 9V3h12v6M6 18H4a2 2 0 0 1-2-2v-5a2 2 0 0 1 2-2h16a2 2 0 0 1 2 2v5a2 2 0 0 1-2 2h-2','M6 15h12v6H6zM18 12h.01']));
  shareButton.append(el('span',{class:'preview-label-full'},isIpad()?'PDFを印刷':'PDFを共有して印刷'),compactShare);
  shareButton.disabled=true;
  const openLink=el('a',{class:'preview-pdf-link',target:'_blank',rel:'noopener',hidden:'','aria-label':'PDFを開く'});
  const compactOpen=el('span',{class:'preview-label-compact','aria-hidden':'true'});
  compactOpen.append(previewIcon(['M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z','M14 2v6h6','M8 13h8','M8 17h8']));
  openLink.append(el('span',{class:'preview-label-full'},'PDFを開く'),compactOpen);
  actions.append(shareButton,openLink);
  toolbar.append(actions);
  meta.append(status);
  const generation=++previewPdfGeneration;
  requestAnimationFrame(()=>{if(preview&&generation===previewPdfGeneration)preparePreviewPdf(generation,shareButton,openLink,status);});
 }else{
  toolbar.append(button('印刷する',printSchedule,'primary'));
  meta.append(el('small',{},'A4横・1週間1枚'));
 }
 const stage=el('div',{class:'preview-stage'});
 const frame=el('iframe',{class:'preview-sheet',title:'週間シフト表の印刷イメージ',tabindex:'-1'});
 frame.srcdoc='<!doctype html>'+doc.documentElement.outerHTML;
 stage.append(frame);bar.append(toolbar,meta,stage);
 preview=true;document.body.classList.add('print-mode');$('#paper').before(bar);
 const fitPreview=()=>{
  const scale=Math.min(stage.clientWidth/frame.offsetWidth,stage.clientHeight/frame.offsetHeight,1);
  frame.style.setProperty('--preview-scale',Math.max(.1,scale));
 };
 frame.addEventListener('load',fitPreview,{once:true});
 previewObserver=new ResizeObserver(fitPreview);previewObserver.observe(stage);
 fitPreview();toolbar.firstElementChild.focus();
}
$('#preview').onclick=openPreview;
cloudSync=createCloudSync({
 storage:protectedSession.authStorage,
 encryptedAuth:protectedSession.encryptedAuth,
 fixtureDurableStorage:protectedSession.storage,
 migrationReadOnly:true,
 isVerifiedMigrationBackup:()=>verifiedMigrationRoot!==null&&verifiedMigrationRoot===JSON.stringify(stateManager.getRoot()),
 getRoot:()=>stateManager.getRoot(),
 replaceRoot:candidate=>{
  const ok=stateManager.replaceRoot(candidate,{edit:false,allowCloudConflict:true,notifySaved:false});
  if(ok)stateManager.clearCloudConflict();else protectedSession.lock();return ok;
 },
 onStatus:message=>{updateCloudSyncStatus(message);employeeView?.onStatus();},
 onAcceptedSchedule:employeeViewConfig.enabled?event=>employeeView?.onAcceptedSchedule(event):null,
 onConflict:()=>{stateManager.setCloudConflict();alert(CLOUD_CONFLICT_MESSAGE);},
 onRemoteLoaded:()=>{render();autoConfirmOverdue();},
 canAutoApply:()=>!$('#editor')?.open&&!preview&&!printLayoutActive
});
// No Firebase session, network adapter or store mapping is configured in this release.
try{employeeView=createEmployeeViewBridge({config:employeeViewConfig,cloud:cloudSync});}
catch{employeeView=null;} // Optional integration must not prevent manager startup.
render();stateManager.save(false,false,false);showSettings();
cloudSync.initialize().then(()=>{autoConfirmOverdue();showStartupBirthdayPopup();},()=>showStartupBirthdayPopup());
const checkCloudUpdate=()=>{if(!document.hidden)cloudSync.checkForRemoteUpdate();};
const retryCloudUpdate=()=>{if(!document.hidden)cloudSync.checkForRemoteUpdate({force:true});};
window.addEventListener('online',retryCloudUpdate);
window.addEventListener('focus',checkCloudUpdate);
window.addEventListener('pageshow',checkCloudUpdate);
document.addEventListener('visibilitychange',()=>{if(!document.hidden)checkCloudUpdate();});
setInterval(()=>{autoConfirmOverdue();checkCloudUpdate();},60000);
window.addEventListener('focus',autoConfirmOverdue);
document.addEventListener('visibilitychange',()=>{if(!document.hidden)autoConfirmOverdue();});
function showOfflineStatus(message){
 const status=$('#offline-status');
 status.textContent=message;
 status.hidden=!message;
}
if('serviceWorker' in navigator&&location.protocol!=='file:'){
 const hadController=!!navigator.serviceWorker.controller;
 let reloadingForUpdate=false;
 navigator.serviceWorker.addEventListener('controllerchange',()=>{
  if(!hadController||reloadingForUpdate)return;
  if($('#editor')?.open){
   showOfflineStatus('新しい版の準備ができました。入力中の内容を保存または閉じたあと、アプリを開き直してください。');
   return;
  }
  reloadingForUpdate=true;
  location.reload();
 });
 navigator.serviceWorker.register('./sw.js',{updateViaCache:'none'}).then(reg=>{
  const update=()=>{
   if(reg.waiting)showOfflineStatus('新しい版の準備ができています。まもなく最新版へ切り替わります。');
  };
  update();
  reg.addEventListener('updatefound',()=>reg.installing?.addEventListener('statechange',update));
  reg.update().catch(()=>{});
 }).catch(()=>{showOfflineStatus('通信がないときの起動準備に失敗しました。接続中に開き直してください。');});
}else showOfflineStatus('この接続ではホーム画面・通信なし起動の準備を利用できません。');
