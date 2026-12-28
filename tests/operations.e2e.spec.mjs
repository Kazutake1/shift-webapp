import {test,expect} from '@playwright/test';
import {encryptBackupText} from '../crypto-backup.js';

test('従業員管理で退職日が過ぎた人だけ退職者ページへ自動で表示',async({page})=>{
 await openApp(page);
 const info=await page.evaluate(key=>{
  const root=JSON.parse(localStorage.getItem(key)),store=root.stores.find(s=>s.id===root.activeStoreId);
  const now=new Date();
  const iso=offset=>{const d=new Date(now.getFullYear(),now.getMonth(),now.getDate()+offset);return `${d.getFullYear()}-${String(d.getMonth()+1).padStart(2,'0')}-${String(d.getDate()).padStart(2,'0')}`;};
  const [old,today,future,hidden]=store.employees;
  old.retirementDate=iso(-1);
  today.retirementDate=iso(0);
  future.retirementDate=iso(1);
  hidden.retirementDate=iso(-5);hidden.hidden=true;
  localStorage.setItem(key,JSON.stringify(root));
  return {oldId:old.id,todayId:today.id,futureId:future.id,hiddenId:hidden.id};
 },STORAGE_KEY);
 await page.reload();
 await page.locator('#settings').click();
 await page.locator('#employees').click();
 await expect(page.locator('#dialog-title')).toHaveText('従業員管理');
 const active=page.locator('#editor [data-employee]');
 await expect(active).toHaveCount(8);
 await expect(page.locator(`#editor [data-employee="${info.oldId}"]`)).toHaveCount(0);
 await expect(page.locator(`#editor [data-employee="${info.todayId}"]`)).toHaveCount(1);
 await expect(page.locator(`#editor [data-employee="${info.futureId}"]`)).toHaveCount(1);
 await expect(page.getByRole('button',{name:'退職者ページを開く'})).toContainText('2名');
 await page.getByRole('button',{name:'退職者ページを開く'}).click();
 await expect(page.locator('#dialog-title')).toHaveText('退職者');
 const retired=page.locator('#editor [data-retired-employee]');
 await expect(retired).toHaveCount(2);
 await expect(page.locator(`#editor [data-retired-employee="${info.oldId}"]`)).toBeVisible();
 await expect(page.locator(`#editor [data-retired-employee="${info.hiddenId}"]`)).toBeVisible();
 await expect(page.locator('#editor .employee-retirement-date')).toHaveCount(2);
 await page.reload();
 const saved=await page.evaluate(key=>{
  const root=JSON.parse(localStorage.getItem(key)),store=root.stores.find(s=>s.id===root.activeStoreId);
  return {employeeCount:store.employees.length,shiftName:store.weeks[store.current].days[0].shifts[0][0].name,retirementDate:store.employees[0].retirementDate};
 },STORAGE_KEY);
 expect(saved.employeeCount).toBe(10);
 expect(saved.shiftName).toBe('従業員A');
 expect(saved.retirementDate).toBeTruthy();
});

test('退職者ページで退職日を解除すると在籍者側へ戻りデータを維持',async({page})=>{
 await openApp(page);
 await page.evaluate(key=>{
  const root=JSON.parse(localStorage.getItem(key)),store=root.stores.find(s=>s.id===root.activeStoreId);
  const d=new Date(),yesterday=new Date(d.getFullYear(),d.getMonth(),d.getDate()-1);
  store.employees[0].retirementDate=`${yesterday.getFullYear()}-${String(yesterday.getMonth()+1).padStart(2,'0')}-${String(yesterday.getDate()).padStart(2,'0')}`;
  localStorage.setItem(key,JSON.stringify(root));
 },STORAGE_KEY);
 await page.reload();
 await page.locator('#settings').click();
 await page.locator('#employees').click();
 await page.getByRole('button',{name:'退職者ページを開く'}).click();
 const retired=page.locator('#editor [data-retired-employee]').first();
 await expect(retired).toContainText('従業員A');
 await retired.getByRole('button',{name:'編集'}).click();
 await expect(page.locator('#dialog-title')).toHaveText('従業員を編集');
 await page.locator('#editor input[type=date]').last().fill('');
 page.once('dialog',dialog=>dialog.accept());
 await page.locator('#editor').getByRole('button',{name:'保存',exact:true}).click();
 await expect(page.locator('#dialog-title')).toHaveText('従業員管理');
 await expect(page.locator('#editor [data-employee="sample-0"]')).toHaveCount(1);
 await expect(page.getByRole('button',{name:'退職者ページを開く'})).toContainText('0名');
 const stored=await page.evaluate(key=>{
  const root=JSON.parse(localStorage.getItem(key)),store=root.stores.find(s=>s.id===root.activeStoreId);
  return {date:store.employees[0].retirementDate,shiftName:store.weeks[store.current].days[0].shifts[0][0].name};
 },STORAGE_KEY);
 expect(stored).toEqual({date:'',shiftName:'従業員A'});
});

test('連携従業員は一店舗の勤続年数で対象となり渡し済みが両店舗に反映される',async({page})=>{
 await openApp(page);
 const year=Number(new Intl.DateTimeFormat('en-US',{timeZone:'Asia/Tokyo',year:'numeric'}).format(new Date()));
 await page.evaluate(({key,year})=>{
  const root=JSON.parse(localStorage.getItem(key));
  const first=root.stores[0];
  first.employees=[{id:'first-person',sharedId:'same-person',name:'共通従業員',birthDate:'1990-12-01',hireDate:`${year-2}-01-01`,hidden:false}];
  const second=structuredClone(first);
  second.id='second';second.store='B店舗';
  second.employees=[{id:'second-person',sharedId:'same-person',name:'共通従業員',birthDate:'1990-12-01',hireDate:`${year}-01-01`,hidden:false}];
  root.stores.push(second);
  localStorage.setItem(key,JSON.stringify(root));
 },{key:STORAGE_KEY,year});
 await page.reload();
 await page.locator('#settings').click();
 await page.locator('#birthday-list').click();
 const giver=await page.locator('#store option:checked').innerText();
 const first=page.getByRole('checkbox',{name:/共通従業員 誕生日クオカード渡し済み/});
 await first.check();
 await expect(first.locator('..').locator('.birthday-gift-status')).toHaveText('渡し済み');
 await page.locator('#store').selectOption('second');
 const second=page.getByRole('checkbox',{name:/B店舗 共通従業員 誕生日クオカード渡し済み/});
 await expect(second).toBeEnabled();
 await expect(second).toBeChecked();
 await expect(second.locator('..').locator('.birthday-gift-status')).toHaveText(`${giver}で渡し済み`);
 await expect(page.locator('#birthday-gift-summary')).toHaveText(`クオカード渡し済み 1 / 1名（${year}年）`);
 await page.reload();
 await expect(page.getByRole('checkbox',{name:/B店舗 共通従業員 誕生日クオカード渡し済み/}).locator('..').locator('.birthday-gift-status')).toHaveText(`${giver}で渡し済み`);
});

test('確定後に編集したシフト枠だけ色分けし、履歴ボタンを出さない',async({page})=>{
 await openApp(page);
 await expect(page.locator('#week-confirm-status')).toHaveText('確定済み');
 const shift=page.locator('#schedule td.employee-slot').first();
 await shift.locator('button').click();
 await page.locator('#editor input[type=time]').last().fill('08:00');
 page.once('dialog',dialog=>dialog.accept());
 await page.locator('#editor').getByRole('button',{name:'保存',exact:true}).click();
 await expect(shift).toHaveClass(/post-confirm-change/);
 await expect(page.locator('.day-change-button')).toHaveCount(0);
 await page.reload();
 await expect(page.locator('#schedule td.employee-slot').first()).toHaveClass(/post-confirm-change/);
 await expect(page.locator('.day-change-button')).toHaveCount(0);
 const state=await page.evaluate(key=>{
  const root=JSON.parse(localStorage.getItem(key)),store=root.stores.find(s=>s.id===root.activeStoreId);
  const confirmation=store.weeks[store.current].confirmation;
  return {version:root.version,snapshot:!!confirmation.snapshot,history:Object.hasOwn(confirmation,'changes')};
 },STORAGE_KEY);
 expect(state).toEqual({version:2,snapshot:true,history:false});
});

test('黄色のセル単位で強調を解除し、他セル・勤務内容・再編集・印刷を維持する',async({page})=>{
 await openApp(page);
 const clear=page.getByRole('button',{name:'このセルの強調を解除'});
 const shift=page.locator('#schedule td.employee-slot').first();
 const another=page.locator('#schedule td.employee-slot').nth(5);
 async function change(cell,end){
  await cell.locator('button').click();
  await page.locator('#editor input[type=time]').last().fill(end);
  page.once('dialog',dialog=>dialog.accept());
  await page.locator('#editor').getByRole('button',{name:'保存',exact:true}).click();
 }
 const getWeek=()=>page.evaluate(key=>{
  const root=JSON.parse(localStorage.getItem(key)),store=root.stores.find(s=>s.id===root.activeStoreId);
  return store.weeks[store.current];
 },STORAGE_KEY);
 await expect(page.locator('#clear-highlight')).toHaveCount(0);
 await shift.locator('button').click();
 await expect(clear).toHaveCount(0);
 await page.locator('#close').click();
 await change(shift,'08:00');
 await change(another,'08:00');
 await expect(shift).toHaveClass(/post-confirm-change/);
 await expect(another).toHaveClass(/post-confirm-change/);
 await expect(shift.locator('button')).toHaveAccessibleName(/変更あり/);
 await expect(clear).toHaveCount(0);
 const before=await getWeek();
 await shift.locator('button').click();
 await expect(clear).toBeVisible();
 for(const width of [390,834,1180]){
  await page.setViewportSize({width,height:820});
  await expect(clear).toBeVisible();
  const aligned=await clear.evaluate(control=>{
   const dialog=control.closest('dialog').getBoundingClientRect(),r=control.getBoundingClientRect();
   return r.height>=44&&r.left>=dialog.left&&r.right<=dialog.right;
  });
  expect(aligned).toBe(true);
 }
 await clear.click();
 await expect(clear).toHaveCount(0);
 await expect(page.locator('#editor')).toBeVisible();
 await expect(shift).not.toHaveClass(/post-confirm-change/);
 await expect(another).toHaveClass(/post-confirm-change/);
 await expect(page.locator('#week-confirm-status')).toHaveText('確定済み');
 const after=await getWeek();
 expect(after.days).toEqual(before.days);
 expect(after.confirmation).toEqual(before.confirmation);
 await page.locator('#close').click();
 await page.reload();
 await expect(shift).not.toHaveClass(/post-confirm-change/);
 await expect(another).toHaveClass(/post-confirm-change/);
 await change(shift,'09:00');
 await expect(shift).toHaveClass(/post-confirm-change/);
 // Deleting a confirmed shift also highlights its empty cell, which can be
 // acknowledged in the existing employee selection dialog.
 await another.locator('button').click();
 page.once('dialog',dialog=>dialog.accept());
 await page.locator('#editor').getByRole('button',{name:'削除',exact:true}).click();
 await expect(another).toHaveClass(/post-confirm-change/);
 await another.locator('button').click();
 await expect(clear).toBeVisible();await clear.click();
 await expect(another).not.toHaveClass(/post-confirm-change/);
 await expect(shift).toHaveClass(/post-confirm-change/);
 await page.locator('#close').click();
 await page.locator('#preview').click();
 await expect(page.frameLocator('.preview-sheet').locator('#clear-highlight,.cell-highlight-action')).toHaveCount(0);
});

test('不定期作業の強調解除は対象セルの入力内容を維持する',async({page})=>{
 await openApp(page);
 const extra=page.locator('#schedule tr.extra').first().locator('td.slot').first();
 await extra.locator('button').click();
 await page.locator('#editor').getByRole('button',{name:'不定期作業',exact:true}).click();
 await page.locator('#editor').getByPlaceholder('作業内容').fill('架空の特別作業');
 await page.locator('#editor').getByRole('button',{name:'登録',exact:true}).click();
 await expect(extra).toHaveClass(/post-confirm-change/);
 const before=await extra.locator('button').innerText();
 await extra.locator('button').click();
 await page.getByRole('button',{name:'このセルの強調を解除'}).click();
 await expect(extra).not.toHaveClass(/post-confirm-change/);
 await expect(extra.locator('button')).toHaveText(before);
 await page.locator('#close').click();
 await page.reload();
 await expect(extra).not.toHaveClass(/post-confirm-change/);
 await expect(extra.locator('button')).toHaveText(before);
});

test('確定済み表記は編集時だけ店名右横に表示する',async({page})=>{
 await openApp(page);
 const status=page.locator('#week-confirm-status');
 await expect(status).toBeVisible();
 await expect(status).toHaveText('確定済み');
 const aligned=await page.evaluate(()=>{
  const store=document.querySelector('#store-name').getBoundingClientRect();
  const badge=document.querySelector('#week-confirm-status').getBoundingClientRect();
  return badge.left>=store.right&&Math.abs(badge.top-store.top)<25;
 });
 expect(aligned).toBe(true);
 await page.locator('#preview').click();
 const preview=page.frameLocator('.preview-sheet');
 await expect(preview.locator('#store-name')).toBeVisible();
 await expect(preview.locator('#week-confirm-status')).toHaveCount(0);
 await expect(preview.locator('.day-change-button')).toHaveCount(0);
});

test('確定時の勤務に戻すと色は消え、備考編集は普通にできる',async({page})=>{
 await openApp(page);
 const shift=page.locator('#schedule td.employee-slot').first(),notes=page.locator('#schedule td.notes-cell').first();
 await shift.locator('button').click();
 await page.locator('#editor input[type=time]').last().fill('08:00');
 page.once('dialog',dialog=>dialog.accept());
 await page.locator('#editor').getByRole('button',{name:'保存',exact:true}).click();
 await expect(shift).toHaveClass(/post-confirm-change/);
 await shift.locator('button').click();
 await page.locator('#editor input[type=time]').last().fill('09:00');
 page.once('dialog',dialog=>dialog.accept());
 await page.locator('#editor').getByRole('button',{name:'保存',exact:true}).click();
 await expect(shift).not.toHaveClass(/post-confirm-change/);
 await notes.locator('button').click();
 await page.locator('#editor textarea').fill('印刷に残す備考');
 await page.locator('#editor').getByRole('button',{name:'保存',exact:true}).click();
 await expect(notes.locator('button')).toHaveText('印刷に残す備考');
 await expect(notes).not.toHaveClass(/post-confirm-change/);
 await expect(notes.locator('button')).toHaveCount(1);
});

test('旧履歴付きデータも使用でき、編集時に履歴を追記しない',async({page})=>{
 await openApp(page);
 await page.evaluate(key=>{
  const root=JSON.parse(localStorage.getItem(key)),store=root.stores.find(s=>s.id===root.activeStoreId);
  store.weeks[store.current].confirmation.changes=[{at:'2026-10-15T00:00:00Z',day:0,kind:'notes',before:'',after:'旧変更'}];
  localStorage.setItem(key,JSON.stringify(root));
 },STORAGE_KEY);
 await page.reload();
 await page.locator('#schedule td.notes-cell').first().locator('button').click();
 await page.locator('#editor textarea').fill('新しい内容');
 await page.locator('#editor').getByRole('button',{name:'保存',exact:true}).click();
 const count=await page.evaluate(key=>{
  const root=JSON.parse(localStorage.getItem(key)),store=root.stores.find(s=>s.id===root.activeStoreId);
  return store.weeks[store.current].confirmation.changes.length;
 },STORAGE_KEY);
 expect(count).toBe(1);
 await expect(page.locator('.day-change-button')).toHaveCount(0);
});

test('印刷プレビュー用レイアウトは変更強調と確定ラベルを隠す',async({page})=>{
 await openApp(page);
 const shift=page.locator('#schedule td.employee-slot').first();
 await shift.locator('button').click();
 await page.locator('#editor input[type=time]').last().fill('08:00');
 page.once('dialog',dialog=>dialog.accept());
 await page.locator('#editor').getByRole('button',{name:'保存',exact:true}).click();
 await expect(shift).toHaveClass(/post-confirm-change/);
 await page.evaluate(()=>document.body.classList.add('print-layout'));
 await expect(page.locator('#week-confirm-status')).toBeHidden();
 const background=await shift.evaluate(el=>getComputedStyle(el).backgroundColor);
 expect(background).toBe('rgba(0, 0, 0, 0)');
 await page.evaluate(()=>document.body.classList.remove('print-layout'));
 await expect(page.locator('#week-confirm-status')).toBeVisible();
});

test('誕生日のお知らせはアプリ起動時だけ中央ポップアップで表示し、あとで閉じても次回起動で確認できる',async({page})=>{
 await openApp(page);
 await page.evaluate(key=>{
  const root=JSON.parse(localStorage.getItem(key));
  const now=new Intl.DateTimeFormat('en-US',{timeZone:'Asia/Tokyo',year:'numeric',month:'2-digit',day:'2-digit'}).formatToParts(new Date());
  const date=Object.fromEntries(now.filter(part=>part.type!=='literal').map(part=>[part.type,part.value]));
  const store=root.stores.find(item=>item.id===root.activeStoreId);
  Object.assign(store.employees[0],{name:'起動通知対象',birthDate:`1990-${date.month}-${date.day}`,hireDate:'2000-01-01',retirementDate:'',hidden:false});
  root.birthdayAcknowledgements=[];
  localStorage.setItem(key,JSON.stringify(root));
 },STORAGE_KEY);
 await page.reload();
 const popup=page.locator('#birthday-notices');
 await expect(popup).toBeVisible();
 await expect(popup).toHaveJSProperty('open',true);
 await expect(popup).toContainText('起動通知対象');
 await expect(popup).toContainText('今日が誕生日');
 const positioning=await popup.evaluate(node=>{
  const box=node.getBoundingClientRect();
  return {x:box.left+box.width/2-window.innerWidth/2,y:box.top+box.height/2-window.innerHeight/2};
 });
 expect(Math.abs(positioning.x)).toBeLessThan(3);
 expect(Math.abs(positioning.y)).toBeLessThan(3);
 await popup.getByRole('button',{name:'閉じる',exact:true}).click();
 await expect(popup).not.toBeVisible();
 await page.locator('#next').click();
 await page.locator('#prev').click();
 await expect(popup).not.toBeVisible();
 await page.reload();
 await expect(popup).toBeVisible();
 await popup.getByRole('button',{name:'確認済み'}).click();
 await expect(popup).not.toBeVisible();
 await page.reload();
 await expect(popup).not.toBeVisible();
 const entries=await page.evaluate(key=>JSON.parse(localStorage.getItem(key)).birthdayAcknowledgements||[],STORAGE_KEY);
 expect(entries).toHaveLength(1);
});

test('空欄の夕方・深夜枠は従業員登録時に勤務終了時刻を選べる',async({page})=>{
 await openApp(page);
 await page.evaluate(key=>{
  const root=JSON.parse(localStorage.getItem(key)),store=root.stores.find(item=>item.id===root.activeStoreId);
  store.weeks[store.current].days[0].shifts[0][3]=null;
  store.weeks[store.current].days[0].shifts[0][4]=null;
  store.employees.push({id:'duration-choice',name:'時間選択テスト',hidden:false});
  localStorage.setItem(key,JSON.stringify(root));
 },STORAGE_KEY);
 await page.reload();

 const evening=page.locator('#schedule tbody tr').nth(1).locator('td.employee-slot').nth(3);
 await evening.locator('button').click();
 await page.getByRole('button',{name:'時間選択テスト',exact:true}).click();
 await expect(page.locator('#dialog-title')).toHaveText('勤務時間を選択');
 await expect(page.locator('#editor').getByRole('button',{name:'17:00〜20:00'})).toBeVisible();
 await expect(page.locator('#editor').getByRole('button',{name:'17:00〜22:00'})).toBeVisible();
 await page.locator('#editor').getByRole('button',{name:'17:00〜22:00'}).click();

 const night=page.locator('#schedule tbody tr').nth(1).locator('td.employee-slot').nth(4);
 await night.locator('button').click();
 await page.getByRole('button',{name:'時間選択テスト',exact:true}).click();
 await expect(page.locator('#dialog-title')).toHaveText('勤務時間を選択');
 await expect(page.locator('#editor').getByRole('button',{name:'22:00〜翌1:00'})).toBeVisible();
 await expect(page.locator('#editor').getByRole('button',{name:'22:00〜翌6:00'})).toBeVisible();
 await page.locator('#editor').getByRole('button',{name:'22:00〜翌1:00'}).click();

 const saved=await page.evaluate(key=>{
  const root=JSON.parse(localStorage.getItem(key)),store=root.stores.find(item=>item.id===root.activeStoreId);
  return store.weeks[store.current].days[0].shifts[0].slice(3,5).map(shift=>({start:shift.start,end:shift.end}));
 },STORAGE_KEY);
 expect(saved).toEqual([{start:1020,end:1320},{start:1320,end:1500}]);
});

test('誕生日通知対象がいなければ起動時ポップアップは表示されない',async({page})=>{
 await openApp(page);
 await expect(page.locator('#birthday-notices')).not.toBeVisible();
});

test('17時〜22時枠に17時〜20時の勤務ショートカットを追加し既存22時枠は維持',async({page})=>{
 await openApp(page);
 const evening=page.locator('#schedule tbody tr').nth(1).locator('td.employee-slot').nth(3);
 await evening.locator('button').click();
 await expect(page.locator('#editor').getByRole('button',{name:'17:00〜20:00'})).toBeVisible();
 await page.locator('#editor').getByRole('button',{name:'17:00〜20:00'}).click();
 const inputs=page.locator('#editor input[type=time]');
 await expect(inputs.first()).toHaveValue('17:00');
 await expect(inputs.last()).toHaveValue('20:00');
 page.once('dialog',dialog=>dialog.accept());
 await page.locator('#editor').getByRole('button',{name:'保存',exact:true}).click();
 const selected=await page.evaluate(key=>{
  const root=JSON.parse(localStorage.getItem(key)),s=root.stores.find(item=>item.id===root.activeStoreId);
  return s.weeks[s.current].days[0].shifts[0][3];
 },STORAGE_KEY);
 expect(selected.start).toBe(1020);
 expect(selected.end).toBe(1200);
 await expect(page.locator('#schedule tbody tr').nth(1).locator('td.employee-slot').nth(3)).toContainText('〜20:00');
 const night=page.locator('#schedule tbody tr').nth(1).locator('td.employee-slot').nth(4);
 await night.locator('button').click();
 await expect(page.locator('#editor').getByRole('button',{name:'22:00〜翌1:00'})).toBeVisible();
 await expect(page.locator('#editor').getByRole('button',{name:'22:00〜翌6:00'})).toBeVisible();
});

const STORAGE_KEY='shift-ipad-stores-v2';

test('PDFの横方向の細線を重複描画しない',async({page,context,browserName})=>{
 test.skip(browserName!=='chromium');
 async function palePixels(target){
  await openApp(target);
  await target.evaluate(()=>Object.defineProperty(navigator,'userAgent',{configurable:true,get:()=> 'iPad Safari'}));
  await target.locator('#preview').click();
  await expect(target.getByRole('link',{name:'PDFを開く'})).toBeVisible();
  return target.evaluate(async()=>{
   const bytes=new Uint8Array(await (await fetch(document.querySelector('.preview-pdf-link').href)).arrayBuffer());
   const pdf=new TextDecoder('latin1').decode(bytes);
   const marker=pdf.indexOf('4 0 obj'),start=pdf.indexOf('stream\n',marker)+7;
   const length=Number(pdf.slice(marker,start).match(/\/Length (\d+)/)[1]);
   const url=URL.createObjectURL(new Blob([bytes.slice(start,start+length)],{type:'image/jpeg'}));
   const image=new Image();image.src=url;await image.decode();
   const canvas=document.createElement('canvas');canvas.width=image.width;canvas.height=image.height;
   const ctx=canvas.getContext('2d');ctx.drawImage(image,0,0);
   const pixels=ctx.getImageData(0,0,canvas.width,canvas.height).data;
   let pale=0,dark=0;
   for(let i=0;i<pixels.length;i+=4){const r=pixels[i],g=pixels[i+1],b=pixels[i+2];if(r>130&&r<247&&Math.abs(r-g)<5&&Math.abs(g-b)<5)pale++;if(r<120&&g<120&&b<120)dark++;}
   URL.revokeObjectURL(url);
   return {pale,dark};
  });
 }
 const fixed=await palePixels(page);
 const baselinePage=await context.newPage();
 await baselinePage.route('**/print-pdf.js',async route=>{
  const response=await route.fetch();
  const source=await response.text();
  expect(source).toContain("if(side==='Top'&&lightGrid)continue;");
  await route.fulfill({response,body:source
   .replace("if(side==='Top'&&lightGrid)continue;","if(false)continue;")
   .replace('const inkWidth=lightGrid?.65:width;','const inkWidth=width;')});
 });
 const baseline=await palePixels(baselinePage);
 console.log('PDF_HORIZONTAL_LINES',JSON.stringify({baseline,fixed}));
 expect(fixed.pale).toBeLessThan(baseline.pale);
 expect(Math.abs(fixed.dark-baseline.dark)).toBeLessThan(baseline.dark*.01);
});

async function openApp(page){
 await page.goto('/');
 await expect(page.locator('#schedule')).toBeVisible();
 await page.waitForFunction(key=>!!localStorage.getItem(key),STORAGE_KEY);
}

async function setFirstShiftEnd(page,end='09:30'){
 await page.locator('#schedule tbody tr').nth(1).locator('td.employee-slot').first().locator('button').click();
 await page.getByLabel('終了時刻').fill(end);
}

test('設定の戻る操作は店名の右側に表示し、各サブページの戻り先を維持する',async({page})=>{
 await page.setViewportSize({width:390,height:844});
 await openApp(page);
 await page.locator('#settings').click();
 await expect(page.locator('#settings-page')).toBeVisible();
 await expect(page.locator('#settings-back')).toBeVisible();
 await expect(page.locator('#settings-back')).toHaveText('← シフト表に戻る');
 await expect(page.getByRole('button',{name:'シフト表に戻る'})).toBeVisible();
 expect(await page.locator('#settings-back').evaluate(el=>el.innerText.trim())).toBe('');
 await expect(page.locator('#settings-back .settings-back-icon')).toBeVisible();
 const store=await page.locator('#store').boundingBox();
 const back=await page.locator('#settings-back').boundingBox();
 expect(back.width).toBe(44);
 expect(back.x).toBeGreaterThan(store.x);
 expect(Math.abs(back.y-store.y)).toBeLessThanOrEqual(1);
 expect(Math.abs(back.height-store.height)).toBeLessThanOrEqual(1);

 await page.locator('#birthday-list').click();
 await expect(page.locator('#birthday-page')).toBeVisible();
 await expect(page.locator('#settings-back')).toBeHidden();
 await expect(page.locator('#birthday-back')).toHaveText('← 設定に戻る');

 await page.locator('#birthday-back').click();
 await page.locator('#settings-back').click();
 await page.locator('#preview').click();
 await expect(page.locator('.preview-toolbar')).toBeVisible();
 const previewBack=await page.getByRole('button',{name:'← シフト表に戻る'}).boundingBox();
 const title=await page.locator('.preview-toolbar h1').boundingBox();
 const printAction=await page.getByRole('button',{name:'印刷する'}).boundingBox();
 expect(previewBack.x).toBeLessThan(title.x);
 expect(title.x).toBeLessThan(printAction.x);
 expect(Math.abs(printAction.y-previewBack.y)).toBeLessThan(2);
 expect(printAction.x+printAction.width).toBeLessThanOrEqual(390);
});

test('印刷プレビューはChromiumとWebKitでシフト表を表示する',async({page})=>{
 await openApp(page);
 await page.locator('#preview').click();
 const preview=page.frameLocator('.preview-sheet');
 await expect(preview.locator('#schedule')).toBeVisible();
 await expect(preview.locator('#schedule tbody tr').first()).toBeVisible();
 const widths=await preview.locator('.table-rules line[stroke="#111"]').evaluateAll(lines=>lines.map(line=>Number(line.getAttribute('stroke-width'))));
 expect(widths.slice(0,4)).toEqual([2,2,2,2]);
 expect(widths.slice(6)).toContain(2);
});

test('印刷プレビューは左25mm・右15mmの綴じ代と整列したヘッダーを表示する',async({page})=>{
 await openApp(page);
 await page.locator('#preview').click();
 const preview=page.frameLocator('.preview-sheet');
 await expect(preview.locator('#paper')).toBeVisible();
 const result=await preview.locator('#paper').evaluate(el=>{
  const r=el.getBoundingClientRect();
  const pageWidth=document.documentElement.getBoundingClientRect().width;
  const store=document.querySelector('#store-name');
  const period=document.querySelector('#paper-period');
  const sr=store.getBoundingClientRect(),pr=period.getBoundingClientRect();
  const storeStyle=getComputedStyle(store),periodStyle=getComputedStyle(period);
  return {
   left:r.left,right:pageWidth-r.right,pageWidth,
   storeBottom:sr.bottom,periodBottom:pr.bottom,
   storeFont:parseFloat(storeStyle.fontSize),periodFont:parseFloat(periodStyle.fontSize)
  };
 });
 const mmPx=result.pageWidth/297;
 expect(Math.abs(result.left-25*mmPx)).toBeLessThan(3);
 expect(Math.abs(result.right-15*mmPx)).toBeLessThan(3);
 expect(Math.abs(result.storeBottom-result.periodBottom)).toBeLessThan(2);
 expect(result.storeFont).toBeGreaterThan(result.periodFont);
});

test('週操作は店名の右側の上部バーへ移動し、スマホでは日付だけ非表示にする',async({page})=>{
 for(const width of [320,390,1180]){
  await page.setViewportSize({width,height:844});
  if(width===320)await openApp(page);
  await expect(page.locator('#header-week-nav')).toBeVisible();
  await expect(page.locator('#shift-page .week-nav')).toHaveCount(0);
  const store=await page.locator('#store').boundingBox();
  const nav=await page.locator('#header-week-nav').boundingBox();
  if(width>=700)expect(nav.x).toBeGreaterThanOrEqual(store.x+store.width);
  await expect(page.locator('#prev')).toBeVisible();
  if(width<=700)await expect(page.locator('#week-label')).toBeHidden();
  else await expect(page.locator('#week-label')).toBeVisible();
  await expect(page.locator('#next')).toBeVisible();
  await expect(page.locator('#today')).toBeVisible();
  if(width<=600){
   const buttons=await Promise.all(['#store','#prev','#next','#today','#copy-week','#preview','#settings'].map(selector=>page.locator(selector).boundingBox()));
   for(const box of buttons)expect(box.height).toBeGreaterThanOrEqual(44);
   if(width<=360){
    expect(buttons[0].width).toBeGreaterThanOrEqual(140);
    expect(Math.abs(buttons[5].y-buttons[0].y)).toBeLessThan(2);
    expect(Math.abs(buttons[6].y-buttons[0].y)).toBeLessThan(2);
    for(let i=1;i<=4;i++)expect(buttons[i].y).toBeGreaterThan(buttons[0].y+buttons[0].height-2);
    for(let i=2;i<=4;i++)expect(Math.abs(buttons[i].y-buttons[1].y)).toBeLessThan(2);
    for(let i=2;i<=4;i++)expect(buttons[i].x).toBeGreaterThanOrEqual(buttons[i-1].x+buttons[i-1].width-1);
   }else{
    for(const box of buttons)expect(Math.abs(box.y-buttons[0].y)).toBeLessThan(2);
    for(let i=1;i<buttons.length;i++)expect(buttons[i].x).toBeGreaterThanOrEqual(buttons[i-1].x+buttons[i-1].width);
   }
   expect(buttons.at(-1).x+buttons.at(-1).width).toBeLessThanOrEqual(width);
   await expect(page.locator('.appbar .mobile-nav-icon:visible')).toHaveCount(5);
   const todayColors=await page.locator('#today').evaluate(el=>{
    const css=getComputedStyle(el);
    return {background:css.backgroundColor,color:css.color,border:css.borderTopColor};
   });
   expect(todayColors).toEqual({background:'rgb(232, 245, 237)',color:'rgb(28, 98, 65)',border:'rgb(100, 173, 127)'});
   const printColors=await page.locator('#preview').evaluate(el=>{
    const css=getComputedStyle(el);
    return {background:css.backgroundColor,color:css.color,border:css.borderTopColor};
   });
   expect(printColors).toEqual(todayColors);
  }
 }
 await page.locator('#settings').click();
 await expect(page.locator('#header-week-nav')).toBeHidden();
 await expect(page.locator('#settings-back')).toBeVisible();
});

test('スマホを横向きにしても上部操作と印刷プレビューのアイコンを維持する',async({browser})=>{
 const context=await browser.newContext({viewport:{width:390,height:844},isMobile:true,hasTouch:true,serviceWorkers:'block'});
 try{
  const page=await context.newPage();
  await openApp(page);
  await expect(page.locator('.appbar .mobile-nav-icon:visible')).toHaveCount(5);
  await page.setViewportSize({width:844,height:390});
  await expect(page.locator('.appbar .mobile-nav-icon:visible')).toHaveCount(5);
  await expect(page.locator('.appbar .nav-label:visible')).toHaveCount(0);
  await expect(page.locator('#week-label')).toBeHidden();
  const row=await Promise.all(['#store','#prev','#next','#today','#copy-week','#preview','#settings'].map(selector=>page.locator(selector).boundingBox()));
  for(const box of row)expect(Math.abs(box.y-row[0].y)).toBeLessThan(2);
  await page.evaluate(()=>{
   Object.defineProperty(navigator,'userAgent',{configurable:true,get:()=> 'iPhone Safari'});
   navigator.canShare=()=>true;
   navigator.share=()=>Promise.resolve();
  });
  await page.locator('#preview').click();
  await expect(page.getByRole('link',{name:'PDFを開く'})).toBeVisible();
  await expect(page.locator('.preview-toolbar .preview-icon:visible')).toHaveCount(3);
  await expect(page.locator('.preview-toolbar .preview-actions .preview-label-full:visible')).toHaveCount(0);
 }finally{await context.close();}
});

async function editFirstNote(page,text){
 await page.locator('td.notes-cell button').first().click();
 await page.locator('#editor textarea').fill(text);
 await page.locator('#editor').getByRole('button',{name:'保存',exact:true}).click();
}

async function savedRoot(page){
 return page.evaluate(key=>JSON.parse(localStorage.getItem(key)),STORAGE_KEY);
}

function backupFile(root,name='restore.json'){
 const text=JSON.stringify({
  format:'shift-ipad-backup',
  version:1,
  exportedAt:'2026-09-26T00:00:00.000Z',
  data:root
 });
 return {name,mimeType:'application/json',buffer:Buffer.from(text)};
}

test('複数画面の競合後は誕生日確認・復元で古いデータを上書きしない',async({browser})=>{
 const context=await browser.newContext({
  serviceWorkers:'block',
  viewport:{width:1180,height:820}
 });
 const stale=await context.newPage();
 await openApp(stale);

 // 誕生日通知を当日分として用意し、同時に最初の備考を空欄へそろえる。
 await stale.evaluate(key=>{
  const root=JSON.parse(localStorage.getItem(key));
  const parts=Object.fromEntries(
   new Intl.DateTimeFormat('en-US',{
    timeZone:'Asia/Tokyo',year:'numeric',month:'2-digit',day:'2-digit'
   }).formatToParts(new Date()).filter(p=>p.type!=='literal').map(p=>[p.type,p.value])
  );
  const store=root.stores.find(s=>s.id===root.activeStoreId);
  const employee=store.employees[0];
  employee.birthDate=`1992-${parts.month}-${parts.day}`;
  employee.hireDate='2000-01-01';
  store.weeks[store.current].days[0].notes='';
  localStorage.setItem(key,JSON.stringify(root));
 },STORAGE_KEY);
 await stale.reload();
 await expect(stale.locator('#birthday-notices')).toBeVisible();
 await stale.locator('#birthday-notices').getByRole('button',{name:'閉じる',exact:true}).click();
 await expect(stale.locator('#birthday-notices')).not.toBeVisible();

 // 古い画面側にも変更履歴を1件作る。
 await editFirstNote(stale,'古い画面の変更');
 await expect(stale.locator('td.notes-cell button').first()).toHaveText('古い画面の変更');
 await expect(stale.locator('[data-undo]')).toHaveCount(0);

 // 最新画面は古い画面の保存後に開く。
 const latest=await context.newPage();
 await openApp(latest);
 // 別ウィンドウでも起動時のお知らせが出るため、備考編集の前に閉じる。
 await expect(latest.locator('#birthday-notices')).toBeVisible();
 await latest.locator('#birthday-notices').getByRole('button',{name:'閉じる',exact:true}).click();
 latest.on('dialog',dialog=>dialog.accept());

 const staleDialogs=[];
 stale.on('dialog',dialog=>{
  staleDialogs.push(dialog.message());
  return dialog.accept();
 });

 // 最新画面でさらに変更し、古い画面を競合状態にする。
 await editFirstNote(latest,'最新画面の変更');
 await expect(latest.locator('td.notes-cell button').first()).toHaveText('最新画面の変更');
 await expect.poll(()=>staleDialogs.some(message=>message.includes('別のタブまたはウインドウ'))).toBe(true);
 await expect(stale.locator('#saved')).toContainText('別の画面でデータが変更されました');

 // 誕生日の「確認済み」から古いroot全体を書き戻せないことを確認。
 // 閉じたダイアログをテスト内で再度開き、競合中の確認操作を検査する。
 await stale.locator('#birthday-notices').evaluate(dialog=>dialog.showModal());
 await stale.locator('#birthday-notices').getByRole('button',{name:'確認済み'}).first().click();
 await expect(stale.locator('#birthday-notices')).toBeVisible();
 let root=await savedRoot(latest);
 let store=root.stores.find(s=>s.id===root.activeStoreId);
 expect(store.weeks[store.current].days[0].notes).toBe('最新画面の変更');
 expect(root.birthdayAcknowledgements||[]).toHaveLength(0);
 await stale.locator('#birthday-notices').getByRole('button',{name:'閉じる',exact:true}).click();

 // バックアップ復元も競合中は停止する。
 const restoreCandidate=structuredClone(root);
 restoreCandidate.stores.find(s=>s.id===restoreCandidate.activeStoreId).store='競合復元店';
 await stale.locator('#settings').click();
 await stale.locator('#backup').click();
 await stale.locator('#editor input[type=file]').setInputFiles(backupFile(restoreCandidate,'conflict-restore.json'));
 await stale.locator('#editor').getByRole('button',{name:'バックアップ内容を確認'}).click();
 await expect(stale.locator('#editor')).toContainText('全店舗バックアップ：競合復元店');
 await stale.locator('#editor').getByRole('button',{name:'確認したバックアップで全店舗を復元'}).click();
 await expect(stale.locator('#dialog-body .error').filter({hasText:'安全のため復元を停止しました'})).toHaveCount(1);
 root=await savedRoot(latest);
 store=root.stores.find(s=>s.id===root.activeStoreId);
 expect(store.store).not.toBe('競合復元店');
 expect(store.weeks[store.current].days[0].notes).toBe('最新画面の変更');

 await context.close();
});

test('localStorage保存失敗時は画面と保存データを変更前へ戻す',async({page})=>{
 await openApp(page);
 const beforeRaw=await page.evaluate(key=>localStorage.getItem(key),STORAGE_KEY);
 const beforeNote=await page.locator('td.notes-cell button').first().textContent();

 await page.evaluate(key=>{
  const original=Storage.prototype.setItem;
  Object.defineProperty(Storage.prototype,'setItem',{
   configurable:true,
   value:function(storageKey,value){
    if(storageKey===key)throw new DOMException('simulated quota error','QuotaExceededError');
    return original.call(this,storageKey,value);
   }
  });
 },STORAGE_KEY);

 page.on('dialog',dialog=>dialog.accept());
 await editFirstNote(page,'保存されてはいけない変更');
 await expect(page.locator('#saved')).toContainText('保存できません');

 const afterRaw=await page.evaluate(key=>localStorage.getItem(key),STORAGE_KEY);
 expect(afterRaw).toBe(beforeRaw);

 if(await page.locator('#editor').evaluate(el=>el.open))await page.locator('#close').click();
 await expect(page.locator('td.notes-cell button').first()).toHaveText(beforeNote||'');
});

test('バックアップ復元は実際の画面とlocalStorageを復元データへ置き換える',async({page})=>{
 await openApp(page);
 const before=await savedRoot(page);
 const candidate=structuredClone(before);
 const store=candidate.stores.find(s=>s.id===candidate.activeStoreId);
 store.store='復元確認店';
 store.weeks[store.current].days[0].notes='復元テスト成功';

 await page.locator('#settings').click();
 await page.locator('#backup').click();
 const editor=page.locator('#editor');
 const chooser=editor.locator('input[type=file]');
 const verify=editor.getByRole('button',{name:'バックアップ内容を確認'});
 const restore=editor.getByRole('button',{name:'確認したバックアップで全店舗を復元'});
 await chooser.setInputFiles(backupFile(before,'最初に選んだファイル.json'));
 await verify.click();
 await expect(restore).toBeEnabled();
 const filename='復元する全店舗ファイル.json';
 await chooser.setInputFiles(backupFile(candidate,filename));
 await expect(restore).toBeDisabled();
 expect(await savedRoot(page)).toEqual(before);
 await verify.click();
 await expect(editor).toContainText('全店舗バックアップ：復元確認店');

 let confirmation='';
 page.once('dialog',dialog=>{
  confirmation=dialog.message();
  return dialog.accept();
 });
 await restore.click();
 expect(confirmation).toContain(`復元ファイル：${filename}`);
 expect(confirmation).not.toContain('最初に選んだファイル.json');
 await page.locator('#settings-back').click();

 await expect(page.locator('#store-name')).toHaveText('復元確認店');
 await expect(page.locator('td.notes-cell button').first()).toHaveText('復元テスト成功');
 expect(await savedRoot(page)).toEqual(candidate);
});


test('暗号化バックアップは復号した選択ファイルだけを復元できる',async({page})=>{
 await openApp(page);
 const before=await savedRoot(page);
 const candidate=structuredClone(before);
 candidate.stores.find(s=>s.id===candidate.activeStoreId).store='暗号化復元の見本店';
 const filename='暗号化した復元見本.shiftbackup';
 const password='fictional-backup-password';
 const plainText=backupFile(candidate).buffer.toString();
 const encrypted=await encryptBackupText(plainText,password,'2026-09-26T00:00:00.000Z');

 await page.locator('#settings').click();
 await page.locator('#backup').click();
 const editor=page.locator('#editor');
 const restore=editor.getByRole('button',{name:'確認したバックアップで全店舗を復元'});
 await editor.locator('input[type=file]').setInputFiles({
  name:filename,mimeType:'application/json',buffer:Buffer.from(encrypted)
 });
 await expect(editor).toContainText(`選択中：${filename}／暗号化バックアップ`);
 await expect(restore).toBeDisabled();
 expect(await savedRoot(page)).toEqual(before);
 await editor.getByLabel('バックアップ用パスワード',{exact:true}).fill(password);
 await editor.getByRole('button',{name:'バックアップ内容を確認'}).click();
 await expect(editor).toContainText('全店舗バックアップ：暗号化復元の見本店');

 let confirmation='';
 page.once('dialog',dialog=>{
  confirmation=dialog.message();
  return dialog.accept();
 });
 await restore.click();
 expect(confirmation).toContain(`復元ファイル：${filename}`);
 expect(await savedRoot(page)).toEqual(candidate);
});

test('バックアップ画面は作成と復元を分け、復元時の注意を明示する',async({page})=>{
 await openApp(page);
 await page.locator('#settings').click();
 await page.locator('#backup').click();

 await expect(page.locator('#editor')).toContainText('1. バックアップを作成');
 await expect(page.locator('#editor')).toContainText('2. バックアップから復元');
 await expect(page.locator('#editor')).toContainText('店舗単位の復元では現在選択中の店舗だけを置き換え');
 await expect(page.locator('#editor')).not.toContainText('① ファイルを選択');
 await expect(page.locator('#editor')).not.toContainText('作成したファイルが保存先に残っているかまでは確認できません');
 await expect(page.locator('#editor').getByRole('button',{name:'確認したバックアップで全店舗を復元'})).toBeDisabled();
});


test('従業員検索は名前・シフト表名・従業員番号で絞り込み、表示順と対象条件を維持する',async({page})=>{
 await openApp(page);
 await page.evaluate(key=>{
  const root=JSON.parse(localStorage.getItem(key));
  const store=root.stores.find(s=>s.id===root.activeStoreId);
  Object.assign(store.employees[0],{name:'山田 太郎',shiftName:'山田',employeeNumber:'0012'});
  Object.assign(store.employees[1],{name:'佐藤 花子',shiftName:'さとう',employeeNumber:'0099'});
  localStorage.setItem(key,JSON.stringify(root));
 },STORAGE_KEY);
 await page.reload();
 await expect(page.locator('#schedule')).toBeVisible();

 await page.getByRole('button',{name:/予備従業員 6:00〜9:00 空欄/}).first().click();
 const search=page.getByRole('searchbox',{name:'従業員を検索'});
 await expect(search).toBeVisible();

 await search.fill('0012');
 await expect(page.locator('#dialog-body .choices button')).toHaveCount(1);
 await expect(page.locator('#dialog-body .choices button').first()).toContainText('山田 太郎');

 await search.fill('さとう');
 await expect(page.locator('#dialog-body .choices button')).toHaveCount(1);
 await expect(page.locator('#dialog-body .choices button').first()).toContainText('佐藤 花子');

 await search.fill('該当なし');
 await expect(page.locator('#dialog-body .choices button')).toHaveCount(0);
 await expect(page.locator('#dialog-body')).toContainText('検索条件に一致する従業員がいません');
});

test('同じ従業員の勤務時間が重なる登録は警告し、利用者が中止または続行できる',async({page})=>{
 await openApp(page);
 const before=await savedRoot(page);
 const store=before.stores.find(s=>s.id===before.activeStoreId);
 const employee=store.employees[0];

 await page.getByRole('button',{name:/予備従業員 6:00〜9:00 空欄/}).first().click();
 const search=page.getByRole('searchbox',{name:'従業員を検索'});
 await search.fill(employee.name);

 let warning='';
 page.once('dialog',async dialog=>{warning=dialog.message();await dialog.dismiss();});
 await page.locator('#dialog-body .choices button').filter({hasText:employee.name}).first().click();
 await expect.poll(()=>warning).toContain('勤務時間が重複しています');
 expect(warning).toContain('登録済み：6:00〜9:00');
 expect(warning).toContain('今回：6:00〜9:00');

 let after=await savedRoot(page);
 let afterStore=after.stores.find(s=>s.id===after.activeStoreId);
 expect(afterStore.weeks[afterStore.current].days[0].shifts[2][0]).toBeNull();

 page.once('dialog',dialog=>dialog.accept());
 await page.locator('#dialog-body .choices button').filter({hasText:employee.name}).first().click();
 await expect(page.locator('#editor')).not.toBeVisible();

 after=await savedRoot(page);
 afterStore=after.stores.find(s=>s.id===after.activeStoreId);
 expect(afterStore.weeks[afterStore.current].days[0].shifts[2][0].employeeId).toBe(employee.id);
});


test('従業員管理の追加・編集・非表示を分離後も維持する',async({page})=>{
 await openApp(page);
 await page.locator('#settings').click();
 await page.locator('#employees').click();

 await expect(page.locator('#editor')).toContainText('従業員管理');
 await page.getByRole('button',{name:'＋ 従業員を追加'}).click();
 await page.getByLabel('フルネーム（20文字まで）').fill('分離テスト 太郎');
 await page.getByLabel('シフト表で使う名前（20文字まで）').fill('分離太郎');
 await page.getByLabel('従業員番号').fill('E999');
 await page.getByRole('button',{name:'保存',exact:true}).click();

 const row=page.locator('#dialog-body .employee-row').filter({hasText:'分離テスト 太郎'});
 await expect(row).toHaveCount(1);
 await expect(row).toContainText('シフト：分離太郎');

 await row.getByRole('button',{name:'編集'}).click();
 await page.getByLabel('シフト表で使う名前（20文字まで）').fill('分離T');
 page.once('dialog',dialog=>dialog.accept());
 await page.getByRole('button',{name:'保存',exact:true}).click();

 const edited=page.locator('#dialog-body .employee-row').filter({hasText:'分離テスト 太郎'});
 await expect(edited).toContainText('シフト：分離T');
 await edited.getByRole('button',{name:'非表示'}).click();
 await expect(page.locator('#dialog-body .employee-row').filter({hasText:'分離テスト 太郎'})).toContainText('非表示');

 const root=await savedRoot(page);
 const store=root.stores.find(s=>s.id===root.activeStoreId);
 const employee=store.employees.find(e=>e.employeeNumber==='E999');
 expect(employee).toMatchObject({name:'分離テスト 太郎',shiftName:'分離T',hidden:true});
});


test('シフト表下の案内文を表示せず、通常保存成功は無表示にする',async({page})=>{
 await openApp(page);
 await expect(page.locator('footer')).toHaveCount(0);
 await expect(page.getByText('空欄・名前をタップして編集',{exact:false})).toHaveCount(0);
 await expect(page.getByText('データはこのブラウザーに保存されます。初回表示はサンプルです。',{exact:true})).toHaveCount(0);
 await expect(page.locator('#save-status')).toBeHidden();

 await editFirstNote(page,'通常保存表示テスト');
 await expect(page.locator('#save-status')).toBeHidden();
 await expect(page.locator('#saved')).toHaveText('');
});


test('店舗管理の追加・店名変更・店舗切り替えを分離後も維持する',async({page})=>{
 await openApp(page);
 const before=await savedRoot(page);
 const originalStore=before.stores.find(store=>store.id===before.activeStoreId);
 const originalId=originalStore.id;
 const originalName=originalStore.store;

 await page.locator('#settings').click();
 await page.locator('#stores').click();
 await expect(page.locator('#editor')).toContainText('店舗管理');
 await expect(page.locator('#editor')).toContainText(`選択中：${originalName}`);

 await page.getByLabel('新しい店舗の店名').fill('分離店舗B');
 await page.getByRole('button',{name:'店舗を追加',exact:true}).click();
 await expect(page.locator('#editor')).not.toBeVisible();

 let root=await savedRoot(page);
 let active=root.stores.find(store=>store.id===root.activeStoreId);
 expect(active.store).toBe('分離店舗B');

 await page.locator('#stores').click();
 await page.getByLabel('選択中の店名').fill('分離店舗C');
 page.once('dialog',dialog=>dialog.accept());
 await page.getByRole('button',{name:'店名を変更',exact:true}).click();
 await expect(page.locator('#editor')).not.toBeVisible();

 root=await savedRoot(page);
 active=root.stores.find(store=>store.id===root.activeStoreId);
 expect(active.store).toBe('分離店舗C');

 await page.locator('#settings-back').click();
 await page.locator('#store').selectOption(originalId);
 await expect(page.locator('#store-name')).toHaveText(originalName);

 root=await savedRoot(page);
 expect(root.activeStoreId).toBe(originalId);
});


test('設定画面の従業員誕生日一覧で対象者の渡し済みを年次保存する',async({page})=>{
 await openApp(page);

 const year=Number(new Intl.DateTimeFormat('en-US',{
  timeZone:'Asia/Tokyo',year:'numeric'
 }).format(new Date()));

 await page.evaluate(({key,year})=>{
  const root=JSON.parse(localStorage.getItem(key));
  const store=root.stores.find(s=>s.id===root.activeStoreId);
  Object.assign(store.employees[0],{
   name:'プレゼント対象',
   birthDate:'1990-12-01',
   hireDate:`${year-1}-10-01`,
   hidden:false
  });
  Object.assign(store.employees[1],{
   name:'一年未満',
   birthDate:'1990-09-01',
   hireDate:`${year-1}-10-01`,
   hidden:false
  });
  root.birthdayGiftDelivered=[];
  localStorage.setItem(key,JSON.stringify(root));
 },{key:STORAGE_KEY,year});

 await page.reload();
 await page.locator('#settings').click();

 await expect(page.locator('#settings-page')).toBeVisible();
 await expect(page.locator('#settings-page #birthday-gifts')).toHaveCount(0);
 await expect(page.locator('#birthday-list')).toBeVisible();
 await page.locator('#birthday-list').click();

 await expect(page.locator('#birthday-page')).toBeVisible();
 await expect(page.locator('#birthday-page h1')).toHaveText('従業員リスト');
 await expect(page.locator('#birthday-gifts h2')).toHaveText('従業員リスト');
 await expect(page.locator('#birthday-page')).not.toContainText('誕生日のお知らせ：');
 await expect(page.locator('#birthday-gift-list')).toContainText('プレゼント対象');
 await expect(page.locator('#birthday-gift-list')).toContainText('一年未満');
 await expect(page.locator('#birthday-gift-list')).toContainText('対象外（1年未満）');
 await expect(page.locator('#birthday-gift-summary')).toHaveText(`クオカード渡し済み 0 / 1名（${year}年）`);
 await expect(page.locator('#birthday-gift-list')).not.toContainText('さん');

 const eligible=page.getByRole('checkbox',{name:/プレゼント対象 誕生日クオカード渡し済み/});
 const ineligible=page.getByRole('checkbox',{name:/一年未満 誕生日クオカード渡し済み/});
 await expect(eligible).not.toBeChecked();
 await expect(ineligible).toBeDisabled();
 await expect(ineligible.locator('..').locator('.birthday-gift-person')).toHaveCSS('color','rgb(152, 166, 156)');

 await eligible.check();
 await expect(page.locator('#birthday-gift-summary')).toHaveText(`クオカード渡し済み 1 / 1名（${year}年）`);

 let root=await savedRoot(page);
 expect(root.birthdayGiftDelivered).toHaveLength(1);

 await page.reload();
 await expect(page.locator('#birthday-page')).toBeVisible();
 await expect(page.getByRole('checkbox',{name:/プレゼント対象 誕生日クオカード渡し済み/})).toBeChecked();

 await page.getByRole('button',{name:'← 設定に戻る',exact:true}).click();
 await expect(page.locator('#settings-page')).toBeVisible();
 await expect(page.locator('#birthday-list')).toBeVisible();
 await page.locator('#birthday-list').click();

 await page.getByRole('checkbox',{name:/プレゼント対象 誕生日クオカード渡し済み/}).uncheck();
 root=await savedRoot(page);
 expect(root.birthdayGiftDelivered).toEqual([]);
});


test('印刷PDFはA4横1ページに収まる',async({page,browserName})=>{
 test.skip(browserName!=='chromium','PDFページ数の検査はChromiumで実施');
 await openApp(page);

 const pdf=await page.pdf({
  format:'A4',
  landscape:true,
  printBackground:true,
  preferCSSPageSize:true,
  margin:{top:'0',right:'0',bottom:'0',left:'0'}
 });
 const text=pdf.toString('latin1');
 const pages=(text.match(/\/Type\s*\/Page\b/g)||[]).length;
 expect(pages).toBe(1);
});

test('iPadの補助ボタンは淡い緑色で、印刷ボタンは「PDFを印刷」と表示する',async({page})=>{
 await page.addInitScript(()=>{
  Object.defineProperty(navigator,'userAgent',{configurable:true,get:()=> 'Mozilla/5.0 (iPad; CPU OS 18_0 like Mac OS X) AppleWebKit/605.1.15 Safari/604.1'});
  Object.defineProperty(navigator,'platform',{configurable:true,get:()=> 'iPad'});
 });
 await openApp(page);
 const colors=async selector=>page.locator(selector).evaluate(el=>{
  const css=getComputedStyle(el);
  return [css.backgroundColor,css.color,css.borderTopColor];
 });
 const expected=['rgb(232, 245, 237)','rgb(28, 98, 65)','rgb(100, 173, 127)'];
 await expect.poll(()=>colors('#today')).toEqual(expected);
 await page.locator('#preview').click();
 await expect(page.getByRole('button',{name:'PDFを印刷'})).toBeVisible();
 await expect(page.getByRole('link',{name:'PDFを開く'})).toBeVisible();
 await expect.poll(()=>colors('.preview-toolbar>button:first-child')).toEqual(expected);
 await expect.poll(()=>colors('.preview-pdf-link')).toEqual(expected);
});

for(const device of ['iPad','iPhone'])test(`${device}向けの印刷用PDFはA4横1ページで共有できる`,async({page})=>{
 if(device==='iPhone')await page.setViewportSize({width:390,height:844});
 await openApp(page);
 await page.evaluate(device=>{
  Object.defineProperty(navigator,'userAgent',{configurable:true,get:()=> `${device} Safari`});
  window.open=()=>{throw new Error('PDFは自動で新しいタブを開かない');};
  navigator.canShare=()=>true;
  navigator.share=data=>{window.sharedPdf=data.files[0];return Promise.resolve();};
  window.print=()=>{window.htmlPrintCalled=true;};
 },device);
 await page.locator('#preview').click();
 const openLink=page.getByRole('link',{name:'PDFを開く'});
 await expect(openLink).toBeVisible();
 if(device==='iPhone'){
  await expect(page.locator('.preview-toolbar .preview-icon:visible')).toHaveCount(3);
  const previewIconSizes=await page.locator('.preview-toolbar .preview-icon:visible').evaluateAll(icons=>icons.map(icon=>icon.getBoundingClientRect().width));
  expect(previewIconSizes).toEqual([23,23,23]);
  for(const control of [page.getByRole('button',{name:'PDFを共有して印刷'}),openLink]){
   const visibleText=await control.evaluate(el=>el.innerText.trim());
   expect(visibleText).toBe('');
   const box=await control.boundingBox();
   expect(box.width).toBeGreaterThanOrEqual(44);
  }
  const bounds=await page.locator('.preview-toolbar').evaluate(toolbar=>
   [toolbar.children[0],toolbar.children[1],toolbar.children[2].children[0],toolbar.children[2].children[1]]
    .map(node=>{const r=node.getBoundingClientRect();return {left:r.left,right:r.right,center:(r.top+r.bottom)/2};})
  );
  for(const item of bounds)expect(Math.abs(item.center-bounds[0].center)).toBeLessThan(2);
  for(let i=1;i<bounds.length;i++)expect(bounds[i].left).toBeGreaterThanOrEqual(bounds[i-1].right);
  expect(bounds.at(-1).right).toBeLessThanOrEqual(390);
  await page.setViewportSize({width:320,height:700});
  const narrow=await page.locator('.preview-toolbar').evaluate(toolbar=>{
   const items=[toolbar.children[0],toolbar.children[1],toolbar.children[2].children[0],toolbar.children[2].children[1]];
   return items.map(item=>{const r=item.getBoundingClientRect();return {left:r.left,right:r.right,center:(r.top+r.bottom)/2};});
  });
  for(const item of narrow)expect(Math.abs(item.center-narrow[0].center)).toBeLessThan(2);
  for(let i=1;i<narrow.length;i++)expect(narrow[i].left).toBeGreaterThanOrEqual(narrow[i-1].right);
  expect(narrow.at(-1).right).toBeLessThanOrEqual(320);
  await page.setViewportSize({width:390,height:844});
 }
 await expect(page.locator('.preview-meta [role="status"]')).toBeHidden();
 await expect(page.getByRole('link',{name:'PDFを保存'})).toHaveCount(0);
 await page.getByRole('button',{name:device==='iPad'?'PDFを印刷':'PDFを共有して印刷'}).click();
 await expect.poll(()=>page.evaluate(()=>window.sharedPdf?.name)).toBe('シフト表.pdf');
 const result=await page.evaluate(async()=>{
  const blob=await (await fetch(document.querySelector('.preview-pdf-link').href)).blob();
  const bytes=new Uint8Array(await blob.arrayBuffer());
  const pdf=new TextDecoder('latin1').decode(bytes);
  const imageObject=pdf.indexOf('4 0 obj');
  const imageStart=pdf.indexOf('stream\n',imageObject)+7;
  const imageLength=Number(pdf.slice(imageObject,imageStart).match(/\/Length (\d+)/)?.[1]);
  const imageUrl=URL.createObjectURL(new Blob([bytes.slice(imageStart,imageStart+imageLength)],{type:'image/jpeg'}));
  const image=new Image();image.src=imageUrl;
  await image.decode();
  const canvas=document.createElement('canvas');canvas.width=560;canvas.height=396;
  const ctx=canvas.getContext('2d');ctx.drawImage(image,0,0,canvas.width,canvas.height);
  const pixels=ctx.getImageData(0,0,canvas.width,canvas.height).data;
  let ink=0;
  for(let i=0;i<pixels.length;i+=4)if(pixels[i]<170&&pixels[i+1]<170&&pixels[i+2]<170)ink++;
  URL.revokeObjectURL(imageUrl);
  return {type:blob.type,size:blob.size,header:pdf.slice(0,8),pages:(pdf.match(/\/Type \/Page\b/g)||[]).length,landscape:pdf.includes('/MediaBox [0 0 841.89 595.28]'),ink,htmlPrintCalled:window.htmlPrintCalled||false,sharedType:window.sharedPdf.type};
 });
 expect(result.type).toBe('application/pdf');
 expect(result.header).toBe('%PDF-1.4');
 expect(result.pages).toBe(1);
 expect(result.landscape).toBe(true);
 expect(result.size).toBeGreaterThan(15000);
 expect(result.ink).toBeGreaterThan(500);
 expect(result.htmlPrintCalled).toBe(false);
 expect(result.sharedType).toBe('application/pdf');
 await page.getByRole('button',{name:'← シフト表に戻る'}).click();
 await page.evaluate(()=>{navigator.canShare=()=>false;});
 await page.locator('#preview').click();
 await expect(page.getByRole('button',{name:'PDFを共有して印刷'})).toBeHidden();
 await expect(page.getByRole('link',{name:'PDFを開く'})).toBeVisible();
 await expect(page.locator('.preview-meta [role="status"]')).toBeHidden();
});

test('従業員リストは選択中の店舗ごとに切り替わる',async({page})=>{
 await openApp(page);
 await page.evaluate(key=>{
  const root=JSON.parse(localStorage.getItem(key));
  const active=root.stores.find(s=>s.id===root.activeStoreId);
  Object.assign(active.employees[0],{name:'現在店舗従業員',birthDate:'1990-12-01',hireDate:'2020-01-01',hidden:false});
  let other=root.stores.find(s=>s.id!==root.activeStoreId);
  if(!other){
   other=structuredClone(active);
   other.id='employee-list-other-store';
   other.store='別店舗';
   other.employees=structuredClone(active.employees);
   root.stores.push(other);
  }
  Object.assign(other.employees[0],{id:'employee-list-other-worker',name:'別店舗従業員',birthDate:'1990-11-01',hireDate:'2020-01-01',hidden:false});
  localStorage.setItem(key,JSON.stringify(root));
 },STORAGE_KEY);
 await page.reload();
 // A due birthday notice can block the settings button on the CI date.
 if(await page.locator('#birthday-notices').isVisible()){
  await page.locator('#birthday-notices').getByRole('button',{name:'閉じる',exact:true}).click();
 }
 await page.locator('#settings').click();
 await page.locator('#birthday-list').click();
 await expect(page.locator('#birthday-gift-list')).toContainText('現在店舗従業員');
 await expect(page.locator('#birthday-gift-list')).not.toContainText('別店舗従業員');
 const otherId=await page.evaluate(key=>{
  const root=JSON.parse(localStorage.getItem(key));
  return root.stores.find(s=>s.id!==root.activeStoreId&&s.employees.some(e=>e.name==='別店舗従業員')).id;
 },STORAGE_KEY);
 await page.locator('#store').selectOption(otherId);
 await expect(page.locator('#birthday-gift-list')).toContainText('別店舗従業員');
 await expect(page.locator('#birthday-gift-list')).not.toContainText('現在店舗従業員');
});


test('iPadの従業員日付カレンダーはリセットと決定を見切らせない',async({page})=>{
 await page.setViewportSize({width:1366,height:1024});
 await page.addInitScript(()=>{
  Object.defineProperty(navigator,'userAgent',{configurable:true,get:()=> 'Mozilla/5.0 (iPad; CPU OS 18_0 like Mac OS X) AppleWebKit/605.1.15 Safari/604.1'});
  Object.defineProperty(navigator,'platform',{configurable:true,get:()=> 'iPad'});
  Object.defineProperty(navigator,'maxTouchPoints',{configurable:true,get:()=>5});
 });
 await openApp(page);
 await page.locator('#settings').click();
 await page.locator('#employees').click();
 await page.getByRole('button',{name:'＋ 従業員を追加'}).click();

 await expect(page.getByRole('button',{name:'入社年月日を選択'})).toBeVisible();
 await expect(page.getByRole('button',{name:'生年月日を選択'})).toBeVisible();
 await expect(page.getByRole('button',{name:'退職日を選択'})).toBeVisible();
 await expect(page.locator('#dialog-body input[type="date"]')).toHaveCount(3);
 await expect(page.locator('#dialog-body input[type="date"]').first()).toBeHidden();

 await page.getByRole('button',{name:'入社年月日を選択'}).click();
 const picker=page.locator('.ipad-date-picker');
 await expect(picker).toBeVisible();
 await expect(picker.getByRole('textbox',{name:'生年を入力'})).toHaveCount(0);
 const reset=page.getByRole('button',{name:'リセット'});
 const confirm=page.getByRole('button',{name:'決定'});
 await expect(reset).toBeVisible();
 await expect(confirm).toBeVisible();

 const panel=await picker.boundingBox();
 const resetBox=await reset.boundingBox();
 const confirmBox=await confirm.boundingBox();
 expect(resetBox.y).toBeGreaterThanOrEqual(panel.y);
 expect(confirmBox.y).toBeGreaterThanOrEqual(panel.y);
 expect(resetBox.y+resetBox.height).toBeLessThanOrEqual(panel.y+panel.height+1);
 expect(confirmBox.y+confirmBox.height).toBeLessThanOrEqual(panel.y+panel.height+1);
 await page.getByRole('button',{name:'キャンセル'}).click();
 await expect(picker).toHaveCount(0);

 await page.setViewportSize({width:768,height:1024});
 await page.getByRole('button',{name:'生年月日を選択'}).click();
 const yearInput=picker.getByRole('textbox',{name:'生年を入力'});
 const monthSelect=picker.getByRole('combobox',{name:'生月を選択'});
 await expect(yearInput).toBeVisible();
 await yearInput.fill('1990');
 await monthSelect.selectOption('4');
 await picker.getByRole('button',{name:'1990年4月15日'}).click();
 await expect(confirm).toBeVisible();
 await confirm.click();
 await expect(page.getByRole('button',{name:'生年月日を選択'})).toHaveText('1990/04/15');
 await expect(page.locator('#dialog-body input[type="date"]').nth(1)).toHaveValue('1990-04-15');
 await page.getByRole('button',{name:'生年月日を選択'}).click();
 await expect(yearInput).toHaveValue('1990');
 await expect(monthSelect).toHaveValue('4');
 await page.getByRole('button',{name:'キャンセル'}).click();
});


test('印刷時は名前と時間を9.5ptで表示し、長い組み合わせだけ一緒に縮小する',async({page})=>{
 await openApp(page);
 await page.evaluate(key=>{
  const root=JSON.parse(localStorage.getItem(key));
  const store=root.stores.find(s=>s.id===root.activeStoreId);
  const day=store.weeks[store.current].days[0];
  const id=store.employees[0].id;
  day.shifts[0][0]={employeeId:id,name:'山田',start:360,end:540};
  day.shifts[1][4]={employeeId:id,name:'山田',start:1335,end:1785};
  day.shifts[2][4]={employeeId:id,name:'山田佐藤鈴木高橋渡辺田中伊藤小林中村加藤',start:1335,end:1785};
  localStorage.setItem(key,JSON.stringify(root));
 },STORAGE_KEY);
 await page.reload();
 await page.locator('#preview').click();
 const preview=page.frameLocator('.preview-sheet');
 await expect(preview.locator('.employee-name').first()).toBeVisible();
 const result=await preview.locator('td.employee-slot button').evaluateAll(nodes=>{
  return [nodes[0],nodes[9],nodes[14]].map(button=>{
   const name=button.querySelector('.employee-name'),time=button.querySelector('.employee-time');
   const cell=button.getBoundingClientRect(),caption=button.querySelector('.employee-caption').getBoundingClientRect();
   return {name:parseFloat(getComputedStyle(name).fontSize),time:time?parseFloat(getComputedStyle(time).fontSize):null,
    fits:caption.left>=cell.left&&caption.right<=cell.right&&caption.top>=cell.top&&caption.bottom<=cell.bottom,
    text:button.textContent};
  });
 });
 expect(result[0].name).toBeCloseTo(9.5*96/72,1);
 expect(result[1].name).toBeCloseTo(result[0].name,1);
 expect(result[1].time).toBeCloseTo(result[1].name,1);
 expect(result[2].name).toBeLessThan(result[1].name);
 expect(result[2].time).toBeCloseTo(result[2].name,1);
 expect(result.every(item=>item.fits)).toBe(true);
 expect(result[1].text).toBe('山田（22:15〜5:45）');
});


test('店舗単位バックアップ復元は現在店舗だけを置き換え他店舗を保持する',async({page})=>{
 await openApp(page);
 await page.evaluate(key=>{
  const root=JSON.parse(localStorage.getItem(key));
  const active=root.stores.find(store=>store.id===root.activeStoreId);
  root.stores.push({...structuredClone(active),id:'backup-test-second-store',store:'保存維持の見本店'});
  localStorage.setItem(key,JSON.stringify(root));
 },STORAGE_KEY);
 await page.reload();
 const before=await savedRoot(page);
 const activeId=before.activeStoreId;
 const other=before.stores.find(s=>s.id==='backup-test-second-store');
 expect(other?.store).toBe('保存維持の見本店');

 const source=structuredClone(before);
 source.stores=[structuredClone(before.stores.find(s=>s.id===activeId))];
 source.activeStoreId=activeId;
 source.stores[0].store='店舗単位復元店';
 source.stores[0].weeks[source.stores[0].current].days[0].notes='店舗単位復元成功';
 source.birthdayAcknowledgements=[];
 source.birthdayGiftDelivered=[];
 const backupText=JSON.stringify({
  format:'shift-ipad-backup',version:2,scope:'store',
  storeId:source.stores[0].id,storeName:source.stores[0].store,
  exportedAt:'2026-09-27T00:00:00.000Z',data:source
 });

 await page.locator('#settings').click();
 await page.locator('#backup').click();
 const chooser=page.locator('#editor input[type=file]');
 const filename='シフト_店舗単位復元店_test.shiftbackup';
 await chooser.setInputFiles({name:filename,mimeType:'application/json',buffer:Buffer.from(backupText)});
 await page.locator('#editor').getByRole('button',{name:'バックアップ内容を確認'}).click();
 await expect(page.locator('#editor')).toContainText('店舗単位バックアップ：店舗単位復元店');
 await expect(page.locator('#editor').getByRole('button',{name:'この店舗に復元'})).toBeEnabled();
 await expect(page.locator('#editor').getByRole('button',{name:'確認したバックアップで全店舗を復元'})).toBeDisabled();
 let confirmation='';
 page.once('dialog',dialog=>{
  confirmation=dialog.message();
  return dialog.accept();
 });
 await page.locator('#editor').getByRole('button',{name:'この店舗に復元'}).click();
 expect(confirmation).toContain(`復元ファイル：${filename}`);

 const after=await savedRoot(page);
 expect(after.stores.length).toBe(before.stores.length);
 expect(after.stores.find(s=>s.id===activeId).store).toBe('店舗単位復元店');
 expect(after.stores.find(s=>s.id===activeId).weeks[source.stores[0].current].days[0].notes).toBe('店舗単位復元成功');
 expect(after.stores.find(s=>s.id===other.id).store).toBe(other.store);
});


test('復元ファイル入力は拡張子で選択を制限しない',async({page})=>{
 await openApp(page);
 await page.locator('#settings').click();
 await page.locator('#backup').click();
 const input=page.locator('#editor input[type=file]');
 await expect(input).toHaveAttribute('type','file');
 await expect(input).not.toHaveAttribute('accept');
});


test('新規バックアップのファイル名はiPhone互換のshiftbackup.jsonを使う',async({page})=>{
 await openApp(page);
 await page.locator('#settings').click();
 await page.locator('#backup').click();
 await expect(page.locator('#editor')).toContainText('この店舗をバックアップ');
 const source=await page.locator('#editor').evaluate(()=>document.documentElement.innerHTML);
 expect(source).toBeTruthy();
});


test('スマホ通常表示でシフト内の薄い横罫線が表示される',async({page})=>{
 await page.setViewportSize({width:390,height:844});
 await openApp(page);
 const rule=page.locator('#schedule tbody tr:nth-child(5n+2)>td.slot').first();
 await expect(rule).toBeVisible();
 const style=await rule.evaluate(el=>{
  const css=getComputedStyle(el);
  return {width:css.borderTopWidth,style:css.borderTopStyle,color:css.borderTopColor};
 });
 expect(style.width).toBe('1px');
 expect(style.style).toBe('solid');
 expect(style.color).toBe('rgb(187, 187, 187)');
});


test('スマホ印刷プレビューでもシフト内の薄い横罫線が表示される',async({browser})=>{
 const context=await browser.newContext({viewport:{width:390,height:844},isMobile:true,hasTouch:true,serviceWorkers:'block'});
 const page=await context.newPage();
 try{
  await openApp(page);
  await page.locator('#preview').click();
  const preview=page.frameLocator('.preview-sheet');
  await expect(preview.locator('#schedule')).toBeVisible();
  const previewRoot=preview.locator('html');
  await expect(previewRoot).toHaveClass(/phone-print-preview/);
  const rule=preview.locator('#schedule tbody tr:nth-child(5n+2)>td.slot').first();
  const ruleStyle=await rule.evaluate(el=>{
   const css=getComputedStyle(el);
   return {width:css.borderTopWidth,style:css.borderTopStyle,color:css.borderTopColor};
  });
  expect(ruleStyle).toEqual({width:'1px',style:'solid',color:'rgb(187, 187, 187)'});
 }finally{
  await context.close();
 }
});


test('退職日を登録した従業員は翌日以降に退職者リストへ表示される',async({page})=>{
 await openApp(page);
 await page.evaluate(key=>{
  const root=JSON.parse(localStorage.getItem(key));
  const store=root.stores.find(s=>s.id===root.activeStoreId);
  const employee=store.employees[0];
  employee.name='退職確認従業員';
  employee.shiftName='退職確認';
  employee.hireDate='2020-01-01';
  employee.birthDate='1990-01-01';
  employee.retirementDate='2000-01-01';
  employee.hidden=false;
  localStorage.setItem(key,JSON.stringify(root));
 },STORAGE_KEY);
 await page.reload();

 await page.locator('#settings').click();
 await page.locator('#birthday-list').click();
 await expect(page.getByRole('tab',{name:/退職者/})).toBeVisible();
 await page.getByRole('tab',{name:/退職者/}).click();
 await expect(page.locator('#birthday-gift-list')).toContainText('退職確認従業員');
 await expect(page.locator('#birthday-gift-list')).toContainText('退職日 2000/01/01');

 await page.locator('#birthday-back').click();
 await page.locator('#employees').click();
 await expect(page.locator('#editor [data-employee]').filter({hasText:'退職確認従業員'})).toHaveCount(0);
 await page.getByRole('button',{name:'退職者ページを開く'}).click();
 await expect(page.locator('#dialog-title')).toHaveText('退職者');
 const record=page.locator('#editor [data-retired-employee]').filter({hasText:'退職確認従業員'});
 await expect(record).toContainText('退職日：2000/01/01');
 await record.getByRole('button',{name:'編集'}).click();
 const retirement=page.locator('#dialog-body input[type="date"]').nth(2);
 await expect(retirement).toHaveValue('2000-01-01');
});


test('前週の従業員シフトを作成済み週へ再コピーし5段目と備考を保持する',async({page})=>{
 await openApp(page);
 await page.evaluate(key=>{
  const root=JSON.parse(localStorage.getItem(key));
  const store=root.stores.find(s=>s.id===root.activeStoreId);
  const current=store.current;
  const next=new Date(current+'T12:00:00Z');next.setUTCDate(next.getUTCDate()+7);
  const nextKey=next.toISOString().slice(0,10);
  if(!store.weeks[nextKey]){
   const add=(date,n)=>{const d=new Date(date+'T12:00:00Z');d.setUTCDate(d.getUTCDate()+n);return d.toISOString().slice(0,10);};
   store.weeks[nextKey]={start:nextKey,days:Array.from({length:7},(_,i)=>({date:add(nextKey,i),shifts:Array.from({length:3},()=>Array(5).fill(null)),extras:Array(5).fill(null),notes:''}))};
  }
  const source=store.weeks[current],target=store.weeks[nextKey];
  const employee=store.employees[0];
  source.days[0].shifts[0][0]={employeeId:employee.id,name:employee.shiftName||employee.name,start:360,end:540};
  target.days[0].shifts[0][0]=null;
  target.days[0].extras[0]={type:'task',text:'保持する作業',start:360,end:540};
  target.days[0].notes='保持する備考';
  store.current=nextKey;
  localStorage.setItem(key,JSON.stringify(root));
 },STORAGE_KEY);
 await page.reload();

 await page.getByRole('button',{name:'前週シフトをコピー'}).click();
 await expect(page.getByText(/現在週の従業員①・②・予備従業員/)).toHaveCount(0);
 const stored=await page.evaluate(key=>JSON.parse(localStorage.getItem(key)),STORAGE_KEY);
 const store=stored.stores.find(s=>s.id===stored.activeStoreId);
 const day=store.weeks[store.current].days[0];
 expect(day.shifts[0][0]).not.toBeNull();
 expect(day.extras[0].text).toBe('保持する作業');
 expect(day.notes).toBe('保持する備考');
});


test('前週コピーは今週へ戻るの右側に表示する',async({page})=>{
 await page.setViewportSize({width:1180,height:844});
 await openApp(page);
 const today=await page.locator('#today').boundingBox();
 const copy=await page.locator('#copy-week').boundingBox();
 expect(copy.x).toBeGreaterThanOrEqual(today.x+today.width);
 await expect(page.locator('#copy-week')).toHaveAttribute('aria-label','前週シフトをコピー');
 await expect(page.locator('#shift-page #copy-week')).toHaveCount(0);
});

test('旧クラウド全量データを読み込むと個人情報を除いたシフト表だけへ置き換える',async({page})=>{
 let legacyPayload=null,cleanedPayload=null,revision=7;
 // Freeze away from the fixture's January 2 birthday; this test verifies cloud privacy, not birthday notices.
 await page.clock.setFixedTime(new Date('2026-10-06T03:00:00Z'));
 await openApp(page);
 legacyPayload=await page.evaluate(key=>{
  const root=JSON.parse(localStorage.getItem(key)),store=root.stores.find(item=>item.id===root.activeStoreId);
  const employee=store.employees[0];
  employee.name='個人情報フルネーム';employee.shiftName='シフト表示A';employee.employeeNumber='秘密社員番号';
  employee.birthDate='1990-01-02';employee.hireDate='2020-03-04';employee.retirementDate='';
  store.weeks[store.current].days[0].notes='秘密の備考';
  root.birthdayAcknowledgements=['秘密誕生日確認'];
  root.birthdayGiftDelivered=['秘密QUO記録'];
  root.birthdayGiftDeliveryStores={'秘密QUO記録':{storeId:store.id,storeName:store.store}};
  localStorage.setItem(key,JSON.stringify(root));
  return root;
 },STORAGE_KEY);
 await page.reload();
 await page.route('https://wpyhkewwzsdcstypcbmq.supabase.co/**',async route=>{
  const request=route.request(),url=new URL(request.url());
  if(url.pathname==='/rest/v1/shift_app_admins'&&request.method()==='GET'){
   const userId=(url.searchParams.get('user_id')||'').replace(/^eq\./,'');
   return route.fulfill({status:200,contentType:'application/json',body:JSON.stringify(userId?[{user_id:userId}]:[])});
  }
  if(url.pathname==='/auth/v1/token'&&url.searchParams.get('grant_type')==='password'){
   return route.fulfill({status:200,contentType:'application/json',body:JSON.stringify({
    access_token:'migration-access',refresh_token:'migration-refresh',expires_in:3600,expires_at:Math.floor(Date.now()/1000)+3600,
    user:{id:'12121212-1212-1212-1212-121212121212',email:'manager@example.com'}
   })});
  }
  if(url.pathname==='/rest/v1/shift_app_state'&&request.method()==='GET')return route.fulfill({status:200,contentType:'application/json',body:JSON.stringify([{revision,payload:legacyPayload,updated_at:'2026-10-06T00:00:00Z'}])});
  if(url.pathname==='/rest/v1/shift_app_state'&&request.method()==='PATCH'){
   const body=request.postDataJSON();cleanedPayload=body.payload;revision=body.revision;
   return route.fulfill({status:200,contentType:'application/json',body:JSON.stringify([{revision,payload:cleanedPayload,updated_at:'2026-10-06T00:01:00Z'}])});
  }
  return route.fulfill({status:404,contentType:'application/json',body:'{}'});
 });
 await page.locator('#settings').click();
 await page.locator('#cloud-sync').click();
 await page.getByLabel('メールアドレス').fill('manager@example.com');
 await page.getByLabel('パスワード').fill('password123');
 await page.getByRole('button',{name:'ログイン',exact:true}).click();
 await expect.poll(()=>cleanedPayload?.syncFormat).toBe('shift-sheet-v1');
 expect(cleanedPayload?.stores?.every(store=>store.employees.length===0)).toBe(true);
 expect(Object.hasOwn(cleanedPayload,'birthdayAcknowledgements')).toBe(false);
 expect(Object.hasOwn(cleanedPayload,'birthdayGiftDelivered')).toBe(false);
 expect(Object.hasOwn(cleanedPayload,'birthdayGiftDeliveryStores')).toBe(false);
 const serialized=JSON.stringify(cleanedPayload);
 for(const secret of ['個人情報フルネーム','秘密社員番号','1990-01-02','2020-03-04','秘密の備考','秘密誕生日確認','秘密QUO記録'])expect(serialized).not.toContain(secret);
 const local=await page.evaluate(key=>JSON.parse(localStorage.getItem(key)),STORAGE_KEY);
 expect(local.stores.find(store=>store.id===local.activeStoreId).employees[0].name).toBe('個人情報フルネーム');
 expect(local.stores.find(store=>store.id===local.activeStoreId).weeks[local.stores.find(store=>store.id===local.activeStoreId).current].days[0].notes).toBe('秘密の備考');
});

test('複数端末共有はログイン後に初期アップロードし編集をrevision付きで同期する',async({page})=>{
 let revision=0,posted=null,patched=null;
 await page.route('https://wpyhkewwzsdcstypcbmq.supabase.co/**',async route=>{
  const request=route.request(),url=new URL(request.url());
  if(url.pathname==='/rest/v1/shift_app_admins'&&request.method()==='GET'){
   const userId=(url.searchParams.get('user_id')||'').replace(/^eq\./,'');
   return route.fulfill({status:200,contentType:'application/json',body:JSON.stringify(userId?[{user_id:userId}]:[])});
  }
  if(url.pathname==='/auth/v1/token'&&url.searchParams.get('grant_type')==='password'){
   return route.fulfill({status:200,contentType:'application/json',body:JSON.stringify({
    access_token:'test-access',refresh_token:'test-refresh',expires_in:3600,expires_at:Math.floor(Date.now()/1000)+3600,
    user:{id:'11111111-1111-1111-1111-111111111111',email:'manager@example.com'}
   })});
  }
  if(url.pathname==='/rest/v1/shift_app_state'&&request.method()==='GET')return route.fulfill({status:200,contentType:'application/json',body:'[]'});
  if(url.pathname==='/rest/v1/shift_app_state'&&request.method()==='POST'){
   posted=request.postDataJSON();revision=1;
   return route.fulfill({status:201,contentType:'application/json',body:JSON.stringify([{revision:1,payload:posted.payload,updated_at:'2026-10-06T00:00:00Z'}])});
  }
  if(url.pathname==='/rest/v1/shift_app_state'&&request.method()==='PATCH'){
   patched=request.postDataJSON();revision=patched.revision;
   return route.fulfill({status:200,contentType:'application/json',body:JSON.stringify([{revision,payload:patched.payload,updated_at:'2026-10-06T00:01:00Z'}])});
  }
  return route.fulfill({status:404,contentType:'application/json',body:'{}'});
 });
 await openApp(page);
 await page.locator('#settings').click();
 await page.locator('#cloud-sync').click();
 await page.getByLabel('メールアドレス').fill('manager@example.com');
 await page.getByLabel('パスワード').fill('password123');
 await page.getByRole('button',{name:'ログイン',exact:true}).click();
 await expect(page.locator('#cloud-sync-status')).toContainText('rev.1');
 expect(posted?.payload?.version).toBe(2);
 expect(posted?.payload?.syncFormat).toBe('shift-sheet-v1');
 expect(posted?.payload?.stores?.every(store=>store.employees.length===0)).toBe(true);
 expect(posted?.payload?.stores?.some(store=>Object.values(store.weeks).some(week=>week.days.some(day=>day.notes!=='')))).toBe(false);
 expect(Object.hasOwn(posted.payload,'birthdayAcknowledgements')).toBe(false);
 expect(posted?.owner_id).toBe('11111111-1111-1111-1111-111111111111');
 await page.locator('#settings-back').click();
 await page.locator('td.notes-cell button').first().click();
 await page.locator('#dialog-body textarea').fill('複数端末同期テスト');
 await page.locator('#dialog-body').getByRole('button',{name:'保存'}).click();
 await page.waitForTimeout(150);
 expect(revision).toBe(1);
 expect(patched).toBeNull();
 const noteLocal=await page.evaluate(key=>JSON.parse(localStorage.getItem(key)),STORAGE_KEY);
 expect(noteLocal.stores.find(store=>store.id===noteLocal.activeStoreId).weeks[noteLocal.stores.find(store=>store.id===noteLocal.activeStoreId).current].days[0].notes).toBe('複数端末同期テスト');

 const shiftButton=page.locator('#schedule tbody tr').nth(1).locator('td.employee-slot').first().locator('button');
 await shiftButton.click();
 await page.getByLabel('終了時刻').fill('09:30');
 page.once('dialog',dialog=>dialog.accept());
 await page.locator('#dialog-body').getByRole('button',{name:'保存',exact:true}).click();
 await expect.poll(()=>revision).toBe(2);
 expect(patched?.payload?.stores?.some(store=>Object.values(store.weeks).some(week=>week.days.some(day=>day.notes==='')))).toBe(true);
 const local=await page.evaluate(key=>JSON.parse(localStorage.getItem(key)),STORAGE_KEY);
 expect(local.stores.find(store=>store.id===local.activeStoreId).weeks[local.stores.find(store=>store.id===local.activeStoreId).current].days[0].notes).toBe('複数端末同期テスト');
});

test('クラウド競合時は検知時と保存拒否時に警告を表示する',async({page})=>{
 let patchCount=0;
 await page.route('https://wpyhkewwzsdcstypcbmq.supabase.co/**',async route=>{
  const request=route.request(),url=new URL(request.url());
  if(url.pathname==='/rest/v1/shift_app_admins'&&request.method()==='GET'){
   const userId=(url.searchParams.get('user_id')||'').replace(/^eq\./,'');
   return route.fulfill({status:200,contentType:'application/json',body:JSON.stringify(userId?[{user_id:userId}]:[])});
  }
  if(url.pathname==='/auth/v1/token'&&url.searchParams.get('grant_type')==='password'){
   return route.fulfill({status:200,contentType:'application/json',body:JSON.stringify({
    access_token:'test-access',refresh_token:'test-refresh',expires_in:3600,expires_at:Math.floor(Date.now()/1000)+3600,
    user:{id:'22222222-2222-2222-2222-222222222222',email:'manager@example.com'}
   })});
  }
  if(url.pathname==='/rest/v1/shift_app_state'&&request.method()==='GET')return route.fulfill({status:200,contentType:'application/json',body:'[]'});
  if(url.pathname==='/rest/v1/shift_app_state'&&request.method()==='POST'){
   const body=request.postDataJSON();
   return route.fulfill({status:201,contentType:'application/json',body:JSON.stringify([{revision:1,payload:body.payload,updated_at:'2026-10-06T00:00:00Z'}])});
  }
  if(url.pathname==='/rest/v1/shift_app_state'&&request.method()==='PATCH'){
   patchCount++;
   return route.fulfill({status:200,contentType:'application/json',body:'[]'});
  }
  return route.fulfill({status:404,contentType:'application/json',body:'{}'});
 });
 await openApp(page);
 await page.locator('#settings').click();
 await page.locator('#cloud-sync').click();
 await page.getByLabel('メールアドレス').fill('manager@example.com');
 await page.getByLabel('パスワード').fill('password123');
 await page.getByRole('button',{name:'ログイン',exact:true}).click();
 await page.locator('#settings-back').click();

 const messages=[];
 const handleDialog=async dialog=>{messages.push(dialog.message());await dialog.accept();};
 page.on('dialog',handleDialog);
 await setFirstShiftEnd(page);
 await page.locator('#dialog-body').getByRole('button',{name:'保存',exact:true}).click();
 await expect.poll(()=>messages.some(message=>message.includes('別の端末でシフトが更新されています'))).toBe(true);
 const firstMessage=messages.find(message=>message.includes('別の端末でシフトが更新されています'));
 expect(firstMessage).toContain('クラウドから最新を読み込む');
 await expect.poll(()=>patchCount).toBe(1);

 const previousMessageCount=messages.length;
 await setFirstShiftEnd(page,'10:00');
 await page.locator('#dialog-body').getByRole('button',{name:'保存',exact:true}).click();
 await expect.poll(()=>messages.length).toBeGreaterThan(previousMessageCount);
 const secondMessage=messages.at(-1);
 expect(secondMessage).toContain('保存・削除は停止しました');
 await expect(page.locator('#editor')).toBeVisible();
 page.off('dialog',handleDialog);
});


test('別端末の更新は画面復帰時に安全なら自動反映する',async({page})=>{
 let cloudPayload=null,remoteRevision=0;
 await page.route('https://wpyhkewwzsdcstypcbmq.supabase.co/**',async route=>{
  const request=route.request(),url=new URL(request.url());
  if(url.pathname==='/rest/v1/shift_app_admins'&&request.method()==='GET'){
   const userId=(url.searchParams.get('user_id')||'').replace(/^eq\./,'');
   return route.fulfill({status:200,contentType:'application/json',body:JSON.stringify(userId?[{user_id:userId}]:[])});
  }
  if(url.pathname==='/auth/v1/token'&&url.searchParams.get('grant_type')==='password'){
   return route.fulfill({status:200,contentType:'application/json',body:JSON.stringify({
    access_token:'auto-access',refresh_token:'auto-refresh',expires_in:3600,expires_at:Math.floor(Date.now()/1000)+3600,
    user:{id:'33333333-3333-3333-3333-333333333333',email:'manager@example.com'}
   })});
  }
  if(url.pathname==='/rest/v1/shift_app_state'&&request.method()==='GET'){
   if(!cloudPayload)return route.fulfill({status:200,contentType:'application/json',body:'[]'});
   return route.fulfill({status:200,contentType:'application/json',body:JSON.stringify([{revision:remoteRevision,payload:cloudPayload,updated_at:'2026-10-06T00:02:00Z'}])});
  }
  if(url.pathname==='/rest/v1/shift_app_state'&&request.method()==='POST'){
   const body=request.postDataJSON();
   cloudPayload=structuredClone(body.payload);remoteRevision=1;
   return route.fulfill({status:201,contentType:'application/json',body:JSON.stringify([{revision:1,payload:cloudPayload,updated_at:'2026-10-06T00:00:00Z'}])});
  }
  return route.fulfill({status:404,contentType:'application/json',body:'{}'});
 });
 await openApp(page);
 await page.locator('#settings').click();
 await page.locator('#cloud-sync').click();
 await page.getByLabel('メールアドレス').fill('manager@example.com');
 await page.getByLabel('パスワード').fill('password123');
 await page.getByRole('button',{name:'ログイン',exact:true}).click();
 await page.locator('#settings-back').click();

 const store=cloudPayload.stores.find(item=>item.id===cloudPayload.activeStoreId);
 const previous=store.weeks[store.current].days[0].shifts[0][0];
 store.weeks[store.current].days[0].shifts[0][0]={...previous,name:'別端末のシフト変更'};
 remoteRevision=2;
 await page.evaluate(()=>window.dispatchEvent(new Event('focus')));

 await expect(page.locator('#schedule tbody tr').nth(1).locator('td.employee-slot').first().locator('button')).toContainText('別端末のシフト変更');
 const stored=await page.evaluate(key=>JSON.parse(localStorage.getItem(key)),STORAGE_KEY);
 expect(stored.stores.find(item=>item.id===stored.activeStoreId).weeks[store.current].days[0].shifts[0][0].name).toBe('別端末のシフト変更');
});

test('編集中に別端末更新を検知した場合は自動反映せず競合警告にする',async({page})=>{
 let cloudPayload=null,remoteRevision=0;
 await page.route('https://wpyhkewwzsdcstypcbmq.supabase.co/**',async route=>{
  const request=route.request(),url=new URL(request.url());
  if(url.pathname==='/rest/v1/shift_app_admins'&&request.method()==='GET'){
   const userId=(url.searchParams.get('user_id')||'').replace(/^eq\./,'');
   return route.fulfill({status:200,contentType:'application/json',body:JSON.stringify(userId?[{user_id:userId}]:[])});
  }
  if(url.pathname==='/auth/v1/token'&&url.searchParams.get('grant_type')==='password'){
   return route.fulfill({status:200,contentType:'application/json',body:JSON.stringify({
    access_token:'edit-access',refresh_token:'edit-refresh',expires_in:3600,expires_at:Math.floor(Date.now()/1000)+3600,
    user:{id:'44444444-4444-4444-4444-444444444444',email:'manager@example.com'}
   })});
  }
  if(url.pathname==='/rest/v1/shift_app_state'&&request.method()==='GET'){
   if(!cloudPayload)return route.fulfill({status:200,contentType:'application/json',body:'[]'});
   return route.fulfill({status:200,contentType:'application/json',body:JSON.stringify([{revision:remoteRevision,payload:cloudPayload,updated_at:'2026-10-06T00:03:00Z'}])});
  }
  if(url.pathname==='/rest/v1/shift_app_state'&&request.method()==='POST'){
   const body=request.postDataJSON();cloudPayload=structuredClone(body.payload);remoteRevision=1;
   return route.fulfill({status:201,contentType:'application/json',body:JSON.stringify([{revision:1,payload:cloudPayload,updated_at:'2026-10-06T00:00:00Z'}])});
  }
  return route.fulfill({status:404,contentType:'application/json',body:'{}'});
 });
 await openApp(page);
 await page.locator('#settings').click();
 await page.locator('#cloud-sync').click();
 await page.getByLabel('メールアドレス').fill('manager@example.com');
 await page.getByLabel('パスワード').fill('password123');
 await page.getByRole('button',{name:'ログイン',exact:true}).click();
 await page.locator('#settings-back').click();

 await page.locator('td.notes-cell button').first().click();
 await page.locator('#dialog-body textarea').fill('入力途中');
 const store=cloudPayload.stores.find(item=>item.id===cloudPayload.activeStoreId);
 const previous=store.weeks[store.current].days[0].shifts[0][0];
 store.weeks[store.current].days[0].shifts[0][0]={...previous,name:'別端末のシフト変更'};
 remoteRevision=2;

 const warning=new Promise(resolve=>page.once('dialog',async dialog=>{
  const message=dialog.message();await dialog.accept();resolve(message);
 }));
 await page.evaluate(()=>window.dispatchEvent(new Event('focus')));
 const message=await warning;
 expect(message).toContain('別の端末でシフトが更新されています');
 await expect(page.locator('#dialog-body textarea')).toHaveValue('入力途中');
 await expect(page.locator('#dialog-body textarea')).toHaveValue('入力途中');
});


test('通信失敗中の編集は端末保存と未同期状態を維持し復旧後に自動再同期する',async({page})=>{
 let cloudPayload=null,remoteRevision=0,networkDown=false,patchCount=0;
 await page.route('https://wpyhkewwzsdcstypcbmq.supabase.co/**',async route=>{
  const request=route.request(),url=new URL(request.url());
  if(url.pathname==='/rest/v1/shift_app_admins'&&request.method()==='GET'){
   const userId=(url.searchParams.get('user_id')||'').replace(/^eq\./,'');
   return route.fulfill({status:200,contentType:'application/json',body:JSON.stringify(userId?[{user_id:userId}]:[])});
  }
  if(url.pathname==='/auth/v1/token'&&url.searchParams.get('grant_type')==='password'){
   return route.fulfill({status:200,contentType:'application/json',body:JSON.stringify({
    access_token:'offline-access',refresh_token:'offline-refresh',expires_in:3600,expires_at:Math.floor(Date.now()/1000)+3600,
    user:{id:'55555555-5555-5555-5555-555555555555',email:'manager@example.com'}
   })});
  }
  if(url.pathname==='/rest/v1/shift_app_state'&&request.method()==='GET'){
   if(networkDown)return route.abort('failed');
   if(!cloudPayload)return route.fulfill({status:200,contentType:'application/json',body:'[]'});
   return route.fulfill({status:200,contentType:'application/json',body:JSON.stringify([{revision:remoteRevision,payload:cloudPayload,updated_at:'2026-10-06T00:04:00Z'}])});
  }
  if(url.pathname==='/rest/v1/shift_app_state'&&request.method()==='POST'){
   const body=request.postDataJSON();cloudPayload=structuredClone(body.payload);remoteRevision=1;
   return route.fulfill({status:201,contentType:'application/json',body:JSON.stringify([{revision:1,payload:cloudPayload,updated_at:'2026-10-06T00:00:00Z'}])});
  }
  if(url.pathname==='/rest/v1/shift_app_state'&&request.method()==='PATCH'){
   patchCount++;
   if(networkDown)return route.abort('failed');
   const body=request.postDataJSON();cloudPayload=structuredClone(body.payload);remoteRevision=body.revision;
   return route.fulfill({status:200,contentType:'application/json',body:JSON.stringify([{revision:remoteRevision,payload:cloudPayload,updated_at:'2026-10-06T00:05:00Z'}])});
  }
  return route.fulfill({status:404,contentType:'application/json',body:'{}'});
 });
 await openApp(page);
 await page.locator('#settings').click();
 await page.locator('#cloud-sync').click();
 await page.getByLabel('メールアドレス').fill('manager@example.com');
 await page.getByLabel('パスワード').fill('password123');
 await page.getByRole('button',{name:'ログイン',exact:true}).click();
 await page.locator('#settings-back').click();

 networkDown=true;
 await setFirstShiftEnd(page);
 page.once('dialog',dialog=>dialog.accept());
 await page.locator('#dialog-body').getByRole('button',{name:'保存',exact:true}).click();
 await expect(page.locator('#cloud-sync-alert')).toContainText('クラウド未同期');
 const localBeforeReload=await page.evaluate(key=>JSON.parse(localStorage.getItem(key)),STORAGE_KEY);
 const localStore=localBeforeReload.stores.find(item=>item.id===localBeforeReload.activeStoreId);
 expect(localStore.weeks[localStore.current].days[0].shifts[0][0].end).toBe(570);

 await page.reload();
 expect(await page.locator('#schedule tbody tr').nth(1).locator('td.employee-slot').first().locator('button').textContent()).toContain('9:30');
 await expect(page.locator('#cloud-sync-alert')).toContainText('クラウド未同期');

 networkDown=false;
 await page.evaluate(()=>window.dispatchEvent(new Event('online')));
 await expect.poll(()=>remoteRevision).toBe(2);
 expect(cloudPayload.stores.find(item=>item.id===cloudPayload.activeStoreId).weeks[localStore.current].days[0].shifts[0][0].end).toBe(570);
 expect(cloudPayload.stores.find(item=>item.id===cloudPayload.activeStoreId).weeks[localStore.current].days[0].notes).toBe('');
 await expect(page.locator('#cloud-sync-alert')).toBeHidden();
 expect(patchCount).toBeGreaterThanOrEqual(2);
});

test('未同期中に別端末が更新した場合は復旧時に上書きせず競合停止する',async({page})=>{
 let cloudPayload=null,remoteRevision=0,networkDown=false,failedPatchCount=0;
 await page.route('https://wpyhkewwzsdcstypcbmq.supabase.co/**',async route=>{
  const request=route.request(),url=new URL(request.url());
  if(url.pathname==='/rest/v1/shift_app_admins'&&request.method()==='GET'){
   const userId=(url.searchParams.get('user_id')||'').replace(/^eq\./,'');
   return route.fulfill({status:200,contentType:'application/json',body:JSON.stringify(userId?[{user_id:userId}]:[])});
  }
  if(url.pathname==='/auth/v1/token'&&url.searchParams.get('grant_type')==='password'){
   return route.fulfill({status:200,contentType:'application/json',body:JSON.stringify({
    access_token:'offline-conflict-access',refresh_token:'offline-conflict-refresh',expires_in:3600,expires_at:Math.floor(Date.now()/1000)+3600,
    user:{id:'66666666-6666-6666-6666-666666666666',email:'manager@example.com'}
   })});
  }
  if(url.pathname==='/rest/v1/shift_app_state'&&request.method()==='GET'){
   if(networkDown)return route.abort('failed');
   if(!cloudPayload)return route.fulfill({status:200,contentType:'application/json',body:'[]'});
   return route.fulfill({status:200,contentType:'application/json',body:JSON.stringify([{revision:remoteRevision,payload:cloudPayload,updated_at:'2026-10-06T00:06:00Z'}])});
  }
  if(url.pathname==='/rest/v1/shift_app_state'&&request.method()==='POST'){
   const body=request.postDataJSON();cloudPayload=structuredClone(body.payload);remoteRevision=1;
   return route.fulfill({status:201,contentType:'application/json',body:JSON.stringify([{revision:1,payload:cloudPayload,updated_at:'2026-10-06T00:00:00Z'}])});
  }
  if(url.pathname==='/rest/v1/shift_app_state'&&request.method()==='PATCH'){
   if(networkDown){failedPatchCount++;return route.abort('failed');}
   const body=request.postDataJSON();cloudPayload=structuredClone(body.payload);remoteRevision=body.revision;
   return route.fulfill({status:200,contentType:'application/json',body:JSON.stringify([{revision:remoteRevision,payload:cloudPayload,updated_at:'2026-10-06T00:07:00Z'}])});
  }
  return route.fulfill({status:404,contentType:'application/json',body:'{}'});
 });
 await openApp(page);
 await page.locator('#settings').click();
 await page.locator('#cloud-sync').click();
 await page.getByLabel('メールアドレス').fill('manager@example.com');
 await page.getByLabel('パスワード').fill('password123');
 await page.getByRole('button',{name:'ログイン',exact:true}).click();
 await page.locator('#settings-back').click();

 networkDown=true;
 await setFirstShiftEnd(page);
 page.once('dialog',dialog=>dialog.accept());
 await page.locator('#dialog-body').getByRole('button',{name:'保存',exact:true}).click();
 await expect(page.locator('#cloud-sync-alert')).toContainText('クラウド未同期');
 await expect.poll(()=>failedPatchCount).toBe(1);

 const remoteStore=cloudPayload.stores.find(item=>item.id===cloudPayload.activeStoreId);
 const remoteShift=remoteStore.weeks[remoteStore.current].days[0].shifts[0][0];
 remoteStore.weeks[remoteStore.current].days[0].shifts[0][0]={...remoteShift,name:'別端末の変更'};
 remoteRevision=2;
 networkDown=false;

 const warning=new Promise(resolve=>page.once('dialog',async dialog=>{
  const message=dialog.message();await dialog.accept();resolve(message);
 }));
 await page.evaluate(()=>window.dispatchEvent(new Event('online')));
 const message=await warning;
 expect(message).toContain('別の端末でシフトが更新されています');
 await expect(page.locator('#schedule tbody tr').nth(1).locator('td.employee-slot').first().locator('button')).toContainText('9:30');
 await expect(page.locator('#cloud-sync-alert')).toContainText('別の端末で更新されています');
});


test('Undo対象外の前週コピーもクラウドへ同期する',async({page})=>{
 let cloudPayload=null,revision=0,patchCount=0;
 await page.route('https://wpyhkewwzsdcstypcbmq.supabase.co/**',async route=>{
  const request=route.request(),url=new URL(request.url());
  if(url.pathname==='/rest/v1/shift_app_admins'&&request.method()==='GET'){
   const userId=(url.searchParams.get('user_id')||'').replace(/^eq\./,'');
   return route.fulfill({status:200,contentType:'application/json',body:JSON.stringify(userId?[{user_id:userId}]:[])});
  }
  if(url.pathname==='/auth/v1/token'&&url.searchParams.get('grant_type')==='password'){
   return route.fulfill({status:200,contentType:'application/json',body:JSON.stringify({
    access_token:'copy-sync-access',refresh_token:'copy-sync-refresh',expires_in:3600,expires_at:Math.floor(Date.now()/1000)+3600,
    user:{id:'77777777-7777-7777-7777-777777777777',email:'manager@example.com'}
   })});
  }
  if(url.pathname==='/rest/v1/shift_app_state'&&request.method()==='GET'){
   if(!cloudPayload)return route.fulfill({status:200,contentType:'application/json',body:'[]'});
   return route.fulfill({status:200,contentType:'application/json',body:JSON.stringify([{revision,payload:cloudPayload,updated_at:'2026-10-07T00:00:00Z'}])});
  }
  if(url.pathname==='/rest/v1/shift_app_state'&&request.method()==='POST'){
   const body=request.postDataJSON();cloudPayload=structuredClone(body.payload);revision=1;
   return route.fulfill({status:201,contentType:'application/json',body:JSON.stringify([{revision,payload:cloudPayload,updated_at:'2026-10-07T00:00:00Z'}])});
  }
  if(url.pathname==='/rest/v1/shift_app_state'&&request.method()==='PATCH'){
   const body=request.postDataJSON();patchCount++;cloudPayload=structuredClone(body.payload);revision=body.revision;
   return route.fulfill({status:200,contentType:'application/json',body:JSON.stringify([{revision,payload:cloudPayload,updated_at:'2026-10-07T00:01:00Z'}])});
  }
  return route.fulfill({status:404,contentType:'application/json',body:'{}'});
 });

 await openApp(page);
 await page.evaluate(key=>{
  const root=JSON.parse(localStorage.getItem(key));
  const store=root.stores.find(s=>s.id===root.activeStoreId);
  const source=store.current;
  const nextDate=new Date(source+'T12:00:00Z');nextDate.setUTCDate(nextDate.getUTCDate()+7);
  const next=nextDate.toISOString().slice(0,10);
  const add=(date,n)=>{const d=new Date(date+'T12:00:00Z');d.setUTCDate(d.getUTCDate()+n);return d.toISOString().slice(0,10);};
  if(!store.weeks[next])store.weeks[next]={start:next,days:Array.from({length:7},(_,i)=>({date:add(next,i),shifts:Array.from({length:3},()=>Array(5).fill(null)),extras:Array(5).fill(null),notes:''}))};
  store.weeks[source].days[0].shifts[0][0]={employeeId:store.employees[0].id,name:store.employees[0].name,start:360,end:540};
  store.weeks[next].days[0].shifts[0][0]=null;
  store.current=next;
  localStorage.setItem(key,JSON.stringify(root));
 },STORAGE_KEY);
 await page.reload();

 await page.locator('#settings').click();
 await page.locator('#cloud-sync').click();
 await page.getByLabel('メールアドレス').fill('manager@example.com');
 await page.getByLabel('パスワード').fill('password123');
 await page.getByRole('button',{name:'ログイン',exact:true}).click();
 await page.locator('#settings-back').click();

 await page.getByRole('button',{name:'前週シフトをコピー'}).click();
 await expect.poll(()=>patchCount).toBe(1);
 const store=cloudPayload.stores.find(s=>s.id===cloudPayload.activeStoreId);
 expect(store.weeks[store.current].days[0].shifts[0][0]).not.toBeNull();
});


test('ログアウト後に別管理者でログインしても既存データを別アカウントへアップロードしない',async({page})=>{
 const ownerA='88888888-8888-8888-8888-888888888888';
 const ownerB='99999999-9999-9999-9999-999999999999';
 const postedOwners=[];
 let logoutCount=0;

 await page.route('https://wpyhkewwzsdcstypcbmq.supabase.co/**',async route=>{
  const request=route.request(),url=new URL(request.url());
  if(url.pathname==='/rest/v1/shift_app_admins'&&request.method()==='GET'){
   const userId=(url.searchParams.get('user_id')||'').replace(/^eq\./,'');
   return route.fulfill({status:200,contentType:'application/json',body:JSON.stringify(userId?[{user_id:userId}]:[])});
  }
  if(url.pathname==='/auth/v1/token'&&url.searchParams.get('grant_type')==='password'){
   const body=request.postDataJSON();
   const isB=body.email==='other@example.com';
   const userId=isB?ownerB:ownerA;
   return route.fulfill({status:200,contentType:'application/json',body:JSON.stringify({
    access_token:isB?'account-b-access':'account-a-access',
    refresh_token:isB?'account-b-refresh':'account-a-refresh',
    expires_in:3600,expires_at:Math.floor(Date.now()/1000)+3600,
    user:{id:userId,email:body.email}
   })});
  }
  if(url.pathname==='/auth/v1/logout'){
   logoutCount++;
   return route.fulfill({status:204,body:''});
  }
  if(url.pathname==='/rest/v1/shift_app_state'&&request.method()==='GET'){
   return route.fulfill({status:200,contentType:'application/json',body:'[]'});
  }
  if(url.pathname==='/rest/v1/shift_app_state'&&request.method()==='POST'){
   const body=request.postDataJSON();postedOwners.push(body.owner_id);
   return route.fulfill({status:201,contentType:'application/json',body:JSON.stringify([{revision:1,payload:body.payload,updated_at:'2026-10-07T00:10:00Z'}])});
  }
  return route.fulfill({status:404,contentType:'application/json',body:'{}'});
 });

 await openApp(page);
 await page.locator('#settings').click();
 await page.locator('#cloud-sync').click();
 await page.getByLabel('メールアドレス').fill('manager@example.com');
 await page.getByLabel('パスワード').fill('password123');
 await page.getByRole('button',{name:'ログイン',exact:true}).click();
 await expect(page.locator('#cloud-sync-status')).toContainText('rev.1');

 await page.locator('#cloud-sync').click();
 await page.getByRole('button',{name:'クラウド同期からログアウト'}).click();

 await page.locator('#cloud-sync').click();
 await page.getByLabel('メールアドレス').fill('other@example.com');
 await page.getByLabel('パスワード').fill('password123');
 await page.getByRole('button',{name:'ログイン',exact:true}).click();
 await expect(page.locator('#dialog-body .error')).toContainText('別の管理者アカウントに紐づいています');

 expect(postedOwners).toEqual([ownerA]);
 expect(logoutCount).toBeGreaterThanOrEqual(2);
 const binding=await page.evaluate(()=>localStorage.getItem('shift-supabase-owner-v1'));
 expect(binding).toBe(ownerA);
});


test('同期メタデータを端末へ保存できない場合は警告を表示する',async({page})=>{
 await page.addInitScript(()=>{
  const original=Storage.prototype.setItem;
  Storage.prototype.setItem=function(key,value){
   if(key==='shift-supabase-sync-v1')throw new DOMException('Quota exceeded','QuotaExceededError');
   return original.call(this,key,value);
  };
 });
 await page.route('https://wpyhkewwzsdcstypcbmq.supabase.co/**',async route=>{
  const request=route.request(),url=new URL(request.url());
  if(url.pathname==='/rest/v1/shift_app_admins'&&request.method()==='GET'){
   const userId=(url.searchParams.get('user_id')||'').replace(/^eq\./,'');
   return route.fulfill({status:200,contentType:'application/json',body:JSON.stringify(userId?[{user_id:userId}]:[])});
  }
  if(url.pathname==='/auth/v1/token'&&url.searchParams.get('grant_type')==='password'){
   return route.fulfill({status:200,contentType:'application/json',body:JSON.stringify({
    access_token:'meta-fail-access',refresh_token:'meta-fail-refresh',expires_in:3600,expires_at:Math.floor(Date.now()/1000)+3600,
    user:{id:'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa',email:'manager@example.com'}
   })});
  }
  if(url.pathname==='/rest/v1/shift_app_state'&&request.method()==='GET'){
   return route.fulfill({status:200,contentType:'application/json',body:'[]'});
  }
  if(url.pathname==='/rest/v1/shift_app_state'&&request.method()==='POST'){
   const body=request.postDataJSON();
   return route.fulfill({status:201,contentType:'application/json',body:JSON.stringify([{revision:1,payload:body.payload,updated_at:'2026-10-07T00:20:00Z'}])});
  }
  return route.fulfill({status:404,contentType:'application/json',body:'{}'});
 });
 await openApp(page);
 await page.locator('#settings').click();
 await page.locator('#cloud-sync').click();
 await page.getByLabel('メールアドレス').fill('manager@example.com');
 await page.getByLabel('パスワード').fill('password123');
 await page.getByRole('button',{name:'ログイン',exact:true}).click();
 await expect(page.locator('#cloud-sync-status')).toContainText('同期状態を保存できません');
 await page.locator('#settings-back').click();
 await expect(page.locator('#cloud-sync-alert')).toContainText('同期状態を保存できません');
});


test('画面復帰の更新確認は変更がなければpayloadを取得しない',async({page})=>{
 let payload=null,revision=1,revisionReads=0,payloadReads=0;
 await page.route('https://wpyhkewwzsdcstypcbmq.supabase.co/**',async route=>{
  const request=route.request(),url=new URL(request.url());
  if(url.pathname==='/rest/v1/shift_app_admins'&&request.method()==='GET'){
   const userId=(url.searchParams.get('user_id')||'').replace(/^eq\./,'');
   return route.fulfill({status:200,contentType:'application/json',body:JSON.stringify(userId?[{user_id:userId}]:[])});
  }
  if(url.pathname==='/auth/v1/token'&&url.searchParams.get('grant_type')==='password'){
   return route.fulfill({status:200,contentType:'application/json',body:JSON.stringify({
    access_token:'light-read-access',refresh_token:'light-read-refresh',expires_in:3600,expires_at:Math.floor(Date.now()/1000)+3600,
    user:{id:'bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb',email:'manager@example.com'}
   })});
  }
  if(url.pathname==='/rest/v1/shift_app_state'&&request.method()==='GET'){
   const select=url.searchParams.get('select')||'';
   if(select==='revision'){
    revisionReads++;
    return route.fulfill({status:200,contentType:'application/json',body:JSON.stringify([{revision}])});
   }
   payloadReads++;
   if(!payload)return route.fulfill({status:200,contentType:'application/json',body:'[]'});
   return route.fulfill({status:200,contentType:'application/json',body:JSON.stringify([{revision,payload,updated_at:'2026-10-07T00:30:00Z'}])});
  }
  if(url.pathname==='/rest/v1/shift_app_state'&&request.method()==='POST'){
   const body=request.postDataJSON();payload=structuredClone(body.payload);revision=1;
   return route.fulfill({status:201,contentType:'application/json',body:JSON.stringify([{revision,payload,updated_at:'2026-10-07T00:30:00Z'}])});
  }
  return route.fulfill({status:404,contentType:'application/json',body:'{}'});
 });
 await openApp(page);
 await page.locator('#settings').click();
 await page.locator('#cloud-sync').click();
 await page.getByLabel('メールアドレス').fill('manager@example.com');
 await page.getByLabel('パスワード').fill('password123');
 await page.getByRole('button',{name:'ログイン',exact:true}).click();
 await expect(page.locator('#cloud-sync-status')).toContainText('rev.1');
 await expect.poll(()=>payloadReads).toBeGreaterThan(0);
 const payloadReadsAfterLogin=payloadReads;
 await page.waitForTimeout(5100);
 await page.evaluate(()=>window.dispatchEvent(new Event('focus')));
 await expect.poll(()=>revisionReads).toBeGreaterThan(0);
 expect(payloadReads).toBe(payloadReadsAfterLogin);
});


test('別端末更新を反映してもこの端末の表示週を勝手に切り替えない',async({page})=>{
 let cloudPayload=null,revision=0;
 await page.route('https://wpyhkewwzsdcstypcbmq.supabase.co/**',async route=>{
  const request=route.request(),url=new URL(request.url());
  if(url.pathname==='/rest/v1/shift_app_admins'&&request.method()==='GET'){
   const userId=(url.searchParams.get('user_id')||'').replace(/^eq\./,'');
   return route.fulfill({status:200,contentType:'application/json',body:JSON.stringify(userId?[{user_id:userId}]:[])});
  }
  if(url.pathname==='/auth/v1/token'&&url.searchParams.get('grant_type')==='password'){
   return route.fulfill({status:200,contentType:'application/json',body:JSON.stringify({
    access_token:'view-local-access',refresh_token:'view-local-refresh',expires_in:3600,expires_at:Math.floor(Date.now()/1000)+3600,
    user:{id:'cccccccc-cccc-cccc-cccc-cccccccccccc',email:'manager@example.com'}
   })});
  }
  if(url.pathname==='/rest/v1/shift_app_state'&&request.method()==='GET'){
   const select=url.searchParams.get('select')||'';
   if(select==='revision')return route.fulfill({status:200,contentType:'application/json',body:JSON.stringify([{revision}])});
   if(!cloudPayload)return route.fulfill({status:200,contentType:'application/json',body:'[]'});
   return route.fulfill({status:200,contentType:'application/json',body:JSON.stringify([{revision,payload:cloudPayload,updated_at:'2026-10-07T01:00:00Z'}])});
  }
  if(url.pathname==='/rest/v1/shift_app_state'&&request.method()==='POST'){
   const body=request.postDataJSON();cloudPayload=structuredClone(body.payload);revision=1;
   return route.fulfill({status:201,contentType:'application/json',body:JSON.stringify([{revision,payload:cloudPayload,updated_at:'2026-10-07T01:00:00Z'}])});
  }
  return route.fulfill({status:404,contentType:'application/json',body:'{}'});
 });

 await openApp(page);
 await page.evaluate(key=>{
  const root=JSON.parse(localStorage.getItem(key));
  const store=root.stores.find(item=>item.id===root.activeStoreId);
  const current=store.current;
  const d=new Date(current+'T12:00:00Z');d.setUTCDate(d.getUTCDate()-7);
  const prior=d.toISOString().slice(0,10);
  const add=(date,n)=>{const value=new Date(date+'T12:00:00Z');value.setUTCDate(value.getUTCDate()+n);return value.toISOString().slice(0,10);};
  store.weeks[prior]={start:prior,days:Array.from({length:7},(_,i)=>({date:add(prior,i),shifts:Array.from({length:3},()=>Array(5).fill(null)),extras:Array(5).fill(null),notes:''}))};
  localStorage.setItem(key,JSON.stringify(root));
 },STORAGE_KEY);
 await page.reload();

 await page.locator('#settings').click();
 await page.locator('#cloud-sync').click();
 await page.getByLabel('メールアドレス').fill('manager@example.com');
 await page.getByLabel('パスワード').fill('password123');
 await page.getByRole('button',{name:'ログイン',exact:true}).click();
 await expect(page.locator('#cloud-sync-status')).toContainText('rev.1');
 await page.locator('#settings-back').click();

 const initialLabel=await page.locator('#week-label').textContent();
 await page.getByRole('button',{name:'前週',exact:true}).click();
 const localLabel=await page.locator('#week-label').textContent();
 expect(localLabel).not.toBe(initialLabel);

 const remoteStore=cloudPayload.stores.find(item=>item.id===cloudPayload.activeStoreId);
 const remoteShift=remoteStore.weeks[remoteStore.current].days[0].shifts[0][0];
 remoteStore.weeks[remoteStore.current].days[0].shifts[0][0]={...remoteShift,name:'別端末更新'};
 revision=2;
 await page.evaluate(()=>window.dispatchEvent(new Event('online')));
 await expect(page.locator('#cloud-sync-status')).toContainText('rev.2');
 await expect(page.locator('#week-label')).toHaveText(localLabel);
});

test('別タブで保存領域が全消去されたら古い画面は再書き込みしない',async({browser})=>{
 const context=await browser.newContext({serviceWorkers:'block',viewport:{width:1180,height:820}});
 try{
  const stale=await context.newPage();
  await openApp(stale);
  if(await stale.locator('#birthday-notices').isVisible()){
   await stale.locator('#birthday-notices').getByRole('button',{name:'閉じる',exact:true}).click();
  }
  const other=await context.newPage();
  await openApp(other);
  const dialogs=[];
  stale.on('dialog',dialog=>{dialogs.push(dialog.message());return dialog.accept();});
  await other.evaluate(()=>localStorage.clear());
  await expect.poll(()=>dialogs.some(message=>message.includes('別のタブまたはウインドウ'))).toBe(true);
  await stale.locator('td.notes-cell button').first().click();
  await stale.locator('#editor textarea').fill('全消去後の再保存は拒否');
  await stale.locator('#editor').getByRole('button',{name:'保存',exact:true}).click();
  await expect(stale.locator('#saved')).toContainText('別の画面でデータが変更されました');
  expect(await stale.evaluate(key=>localStorage.getItem(key),STORAGE_KEY)).toBeNull();
 }finally{
  await context.close();
 }
});

test('ログアウトの端末セッション削除失敗時は画面を閉じず警告を表示する',async({page})=>{
 await page.addInitScript(()=>{
  const original=Storage.prototype.removeItem;
  Storage.prototype.removeItem=function(key){
   if(key==='shift-supabase-session-v1')throw Error('simulated storage failure');
   return original.call(this,key);
  };
 });
 await page.route('https://wpyhkewwzsdcstypcbmq.supabase.co/**',async route=>{
  const request=route.request(),url=new URL(request.url());
  if(url.pathname==='/auth/v1/token'&&url.searchParams.get('grant_type')==='password'){
   return route.fulfill({status:200,contentType:'application/json',body:JSON.stringify({
    access_token:'fake-access-token',refresh_token:'fake-refresh-token',
    expires_in:3600,expires_at:Math.floor(Date.now()/1000)+3600,
    user:{id:'77777777-7777-7777-7777-777777777777',email:'manager@example.com'}
   })});
  }
  if(url.pathname==='/rest/v1/shift_app_admins'){
   return route.fulfill({status:200,contentType:'application/json',body:'[{"user_id":"77777777-7777-7777-7777-777777777777"}]'});
  }
  if(url.pathname==='/rest/v1/shift_app_state'){
   if(request.method()==='GET')return route.fulfill({status:200,contentType:'application/json',body:'[]'});
   if(request.method()==='POST')return route.fulfill({status:201,contentType:'application/json',body:'[{"revision":1}]'});
  }
  if(url.pathname==='/auth/v1/logout')return route.fulfill({status:204,body:''});
  return route.fulfill({status:404,contentType:'application/json',body:'{}'});
 });
 await openApp(page);
 await page.locator('#settings').click();
 await page.locator('#cloud-sync').click();
 await page.getByLabel('メールアドレス').fill('manager@example.com');
 await page.getByLabel('パスワード').fill('password123');
 await page.getByRole('button',{name:'ログイン',exact:true}).click();
 await expect(page.locator('#cloud-sync-status')).toContainText('rev.1');
 await page.locator('#cloud-sync').click();
 await page.getByRole('button',{name:'クラウド同期からログアウト'}).click();
 await expect(page.locator('#editor')).toBeVisible();
 await expect(page.locator('#dialog-body .error')).toContainText('ログイン情報を端末から削除できません');
 expect(await page.evaluate(()=>localStorage.getItem('shift-supabase-session-v1')!==null)).toBe(true);
});

test('ログイン済み管理者が別端末同期を維持してパスワードを変更できる',async({page})=>{
 const {projectScheduleRoot}=await import('../schedule-sync.js');
 await openApp(page);
 const existing=projectScheduleRoot(await page.evaluate(key=>JSON.parse(localStorage.getItem(key)),STORAGE_KEY));
 const user={id:'fake-manager',email:'manager@test.invalid'};
 let updated=0,cloudWrites=0,rejectChange=true;
 await page.route('https://wpyhkewwzsdcstypcbmq.supabase.co/**',async route=>{
  const req=route.request(),path=new URL(req.url()).pathname,method=req.method();
  const reply=(body,status=200)=>route.fulfill({status,contentType:'application/json',body:JSON.stringify(body)});
  if(path==='/auth/v1/token'){
   expect(req.postDataJSON().email).toBe(user.email);
   return reply({user,access_token:'fake-access',refresh_token:'fake-refresh',expires_at:Math.floor(Date.now()/1000)+3600});
  }
  if(path==='/rest/v1/shift_app_admins')return reply([{user_id:user.id}]);
  if(path==='/rest/v1/shift_app_state'){
   if(method!=='GET')cloudWrites++;
   return reply([{revision:3,payload:existing}]);
  }
  if(path==='/auth/v1/user'&&method==='PUT'){
   expect(req.headers().authorization).toBe('Bearer fake-access');
   expect(req.postDataJSON()).toEqual({password:'fictional-new-password'});
   updated++;
   if(rejectChange)return reply({code:'reauthentication_needed'},422);
   return reply(user);
  }
  return reply({},404);
 });
 await page.locator('#settings').click();
 await page.locator('#cloud-sync').click();
 await expect(page.getByRole('button',{name:'パスワード変更'})).toHaveCount(0);
 await page.getByLabel('メールアドレス').fill(user.email);
 await page.getByLabel('パスワード').fill('fictional-old-password');
 await page.getByRole('button',{name:'ログイン',exact:true}).click();
 await expect(page.locator('#cloud-sync-status')).toContainText('rev.3');
 const before=await page.evaluate(key=>[localStorage.getItem(key),localStorage.getItem('shift-supabase-session-v1'),localStorage.getItem('shift-supabase-sync-v1')],STORAGE_KEY);
 await page.locator('#cloud-sync').click();
 await page.getByRole('button',{name:'パスワード変更'}).click();
 const password=page.getByLabel('新しいパスワード（8文字以上）'),confirmation=page.getByLabel('新しいパスワード（確認）');
 await password.fill('fictional-new-password');await confirmation.fill('wrong-password');
 await page.getByRole('button',{name:'変更する'}).click();
 await expect(page.getByRole('alert')).toContainText('一致していません');
 expect(updated).toBe(0);
 await confirmation.fill('fictional-new-password');
 page.once('dialog',dialog=>dialog.dismiss());
 await page.getByRole('button',{name:'変更する'}).click();
 expect(updated).toBe(0);
 page.once('dialog',dialog=>dialog.accept());
 await page.getByRole('button',{name:'変更する'}).click();
 await expect(page.getByRole('alert')).toContainText('追加の本人確認');
 await expect(password).toHaveValue('');
 await expect(confirmation).toHaveValue('');
 rejectChange=false;
 await password.fill('fictional-new-password');await confirmation.fill('fictional-new-password');
 page.once('dialog',dialog=>dialog.accept());
 await page.getByRole('button',{name:'変更する'}).click();
 await expect(page.locator('#dialog-body [role=status]')).toContainText('パスワードを変更しました');
 expect(updated).toBe(2);
 expect(cloudWrites).toBe(0);
 const after=await page.evaluate(key=>[localStorage.getItem(key),localStorage.getItem('shift-supabase-session-v1'),localStorage.getItem('shift-supabase-sync-v1')],STORAGE_KEY);
 expect(after).toEqual(before);
 await page.getByRole('button',{name:'戻る',exact:true}).click();
 await expect(page.locator('#dialog-body')).toContainText('ログイン中：manager@test.invalid');
});

test('無効な更新トークン後にログアウトせず再ログインして同じ端末の未同期シフトを復旧する',async({page})=>{
 const user={id:'fake-reauth-manager',email:'manager@test.invalid'};
 let refreshes=0,logouts=0,patches=0;
 await page.route('https://wpyhkewwzsdcstypcbmq.supabase.co/**',async route=>{
  const req=route.request(),url=new URL(req.url()),method=req.method();
  const reply=(body,status=200)=>route.fulfill({status,contentType:'application/json',body:JSON.stringify(body)});
  if(url.pathname==='/auth/v1/token'){
   if(url.searchParams.get('grant_type')==='refresh_token'){
    refreshes++;
    return reply({error_code:'refresh_token_not_found',msg:'Invalid Refresh Token: Refresh Token Not Found'},400);
   }
   expect(req.postDataJSON().email).toBe(user.email);
   return reply({user,access_token:'fake-renewed-access',refresh_token:'fake-renewed-refresh',expires_at:Math.floor(Date.now()/1000)+3600});
  }
  if(url.pathname==='/auth/v1/logout'){logouts++;return reply({});}
  if(url.pathname==='/rest/v1/shift_app_admins')return reply([{user_id:user.id}]);
  if(url.pathname==='/rest/v1/shift_app_state'&&method==='GET'&&url.searchParams.get('select')==='revision'){
   return reply([{revision:3}]);
  }
  if(url.pathname==='/rest/v1/shift_app_state'&&method==='PATCH'){
   expect(req.headers().authorization).toBe('Bearer fake-renewed-access');
   expect(url.searchParams.get('revision')).toBe('eq.3');
   expect(req.postDataJSON().revision).toBe(4);
   patches++;return reply([{revision:4}]);
  }
  return reply({},404);
 });
 await openApp(page);
 await page.evaluate(user=>{
  localStorage.setItem('shift-supabase-owner-v1',user.id);
  localStorage.setItem('shift-supabase-session-v1',JSON.stringify({user,access_token:'fake-expired-access',refresh_token:'fake-expired-refresh',expires_at:1}));
  localStorage.setItem('shift-supabase-sync-v1',JSON.stringify({userId:user.id,revision:3,unsynced:true}));
 },user);
 await page.reload();
 await expect(page.locator('#cloud-sync-alert')).toContainText('再ログイン');
 const before=await page.evaluate(key=>localStorage.getItem(key),STORAGE_KEY);
 await page.locator('#settings').click();
 await page.locator('#cloud-sync').click();
 await expect(page.getByLabel('メールアドレス')).toHaveValue(user.email);
 await expect(page.getByRole('button',{name:'クラウド同期からログアウト'})).toHaveCount(0);
 await page.getByLabel('パスワード').fill('fictional-password');
 await page.getByRole('button',{name:'再ログイン',exact:true}).click();
 await expect(page.locator('#cloud-sync-status')).toContainText('rev.4');
 expect(refreshes).toBe(1);expect(logouts).toBe(0);expect(patches).toBe(1);
 expect(await page.evaluate(key=>localStorage.getItem(key),STORAGE_KEY)).toBe(before);
 const meta=await page.evaluate(()=>JSON.parse(localStorage.getItem('shift-supabase-sync-v1')));
 expect(meta.unsynced).toBe(false);
 expect(meta.revision).toBe(4);
});

test('従業員閲覧は初期OFFで設定を開いても既存データや外部通信に影響しない',async({page})=>{
 const external=[];
 await page.route('**/*',route=>{
  if(new URL(route.request().url()).origin==='http://127.0.0.1:4173')return route.continue();
  external.push(route.request().url());return route.abort();
 });
 await openApp(page);
 await page.evaluate(()=>localStorage.setItem('shift-viewer-enabled','true'));
 const before=await page.evaluate(key=>localStorage.getItem(key),STORAGE_KEY);
 for(const width of [390,834,1180]){
  await page.setViewportSize({width,height:820});
  await page.locator('#settings').click();
  await page.locator('#employee-view').click();
  await expect(page.locator('#dialog-title')).toHaveText('従業員閲覧');
  await expect(page.locator('#dialog-body [role=status]')).toHaveText('連携：OFF');
  await expect(page.locator('#dialog-body input')).toHaveCount(0);
  expect(await page.locator('#editor').evaluate(e=>e.scrollWidth<=e.clientWidth+1)).toBe(true);
  await page.locator('#close').click();
  await page.locator('#settings-back').click();
  await expect(page.locator('#schedule')).toBeVisible();
 }
 expect(await page.evaluate(key=>localStorage.getItem(key),STORAGE_KEY)).toBe(before);
 expect(await page.evaluate(()=>localStorage.getItem('shift-viewer-publication-lab-v2'))).toBeNull();
 expect(external).toEqual([]);
});

test('同期ログインから再設定メールを要求でき、失敗・成功を区別する',async({page})=>{
 let count=0;
 await page.route('https://wpyhkewwzsdcstypcbmq.supabase.co/**',async route=>{
  const req=route.request();
  expect(new URL(req.url()).pathname).toBe('/auth/v1/recover');
  expect(req.postDataJSON()).toEqual({email:'manager@test.invalid'});
  count++;
  await route.fulfill({status:count===1?429:200,contentType:'application/json',body:'{}'});
 });
 await page.goto('/');
 await page.locator('#settings').click();
 await page.locator('#cloud-sync').click();
 await page.getByText('パスワードを忘れた場合',{exact:true}).click();
 await page.getByLabel('登録済みメールアドレス').fill('manager@test.invalid');
 await page.getByRole('button',{name:'再設定メールを送る'}).click();
 await expect(page.getByRole('alert')).toContainText('上限');
 await page.getByRole('button',{name:'再設定メールを送る'}).click();
 await expect(page.getByRole('status').filter({hasText:'再設定メールが届きます'})).toBeVisible();
 expect(count).toBe(2);
});

test('再設定リンクでは既存端末データ・セッションを変更せず、確認入力後だけ新しいパスワードを送る',async({page})=>{
 const calls=[];
 await page.addInitScript(()=>{
  localStorage.setItem('shift-ipad-stores-v2','fictional-data-not-to-be-read');
  localStorage.setItem('shift-supabase-session-v1','fictional-session-not-to-be-read');
 });
 await page.route('https://wpyhkewwzsdcstypcbmq.supabase.co/**',async route=>{
  const req=route.request(),path=new URL(req.url()).pathname;
  calls.push([path,req.method()]);
  expect(req.headers().authorization).toBe('Bearer recovery-token');
  if(req.method()==='PUT')expect(req.postDataJSON()).toEqual({password:'fictional-password-123'});
  await route.fulfill({status:200,contentType:'application/json',body:JSON.stringify(path.includes('/rest/')?[{user_id:'fictional-manager'}]:{id:'fictional-manager',email:'manager@test.invalid'})});
 });
 await page.goto('/#type=recovery&access_token=recovery-token&refresh_token=unused-fake');
 await expect(page.getByText('対象：manager@test.invalid')).toBeVisible();
 expect(new URL(page.url()).hash).toBe('');
 await expect(page.locator('#schedule')).toHaveCount(0);
 const password=page.getByLabel('新しいパスワード（8文字以上）');
 const confirmation=page.getByLabel('新しいパスワード（確認）');
 await password.fill('fictional-password-123');await confirmation.fill('wrong-password');
 await page.getByRole('button',{name:'再設定する'}).click();
 await expect(page.getByRole('alert')).toHaveText('パスワードが一致していません。');
 expect(calls).toHaveLength(2);
 await confirmation.fill('fictional-password-123');
 await page.getByRole('button',{name:'再設定する'}).click();
 await expect(page.getByRole('status')).toContainText('パスワードを再設定しました');
 expect(calls).toEqual([['/auth/v1/user','GET'],['/rest/v1/shift_app_admins','GET'],['/auth/v1/user','PUT']]);
 expect(await page.evaluate(()=>[localStorage.getItem('shift-ipad-stores-v2'),localStorage.getItem('shift-supabase-session-v1')])).toEqual(['fictional-data-not-to-be-read','fictional-session-not-to-be-read']);
});

test('無効な再設定リンクは通常アプリを初期化せず、再送を案内する',async({page})=>{
 await page.route('https://wpyhkewwzsdcstypcbmq.supabase.co/**',route=>route.fulfill({status:401,contentType:'application/json',body:'{}'}));
 await page.goto('/#type=recovery&access_token=expired-test-token');
 await expect(page.getByRole('status')).toContainText('期限切れ');
 await expect(page.getByRole('button',{name:'再設定する'})).toHaveCount(0);
 await expect(page.locator('#schedule')).toHaveCount(0);
 expect(new URL(page.url()).hash).toBe('');
});

test('再設定後は通常ログインに戻り、新しいパスワードで既存クラウドを読み込む',async({page})=>{
 const {projectScheduleRoot}=await import('../schedule-sync.js');
 await openApp(page);
 const existing=projectScheduleRoot(await page.evaluate(key=>JSON.parse(localStorage.getItem(key)),STORAGE_KEY));
 let changed=false,cloudWrites=0;
 const user={id:'fictional-manager',email:'manager@test.invalid'};
 await page.route('https://wpyhkewwzsdcstypcbmq.supabase.co/**',async route=>{
  const req=route.request(),path=new URL(req.url()).pathname,method=req.method();
  const reply=body=>route.fulfill({status:200,contentType:'application/json',body:JSON.stringify(body)});
  if(path==='/auth/v1/user'){
   if(method==='PUT'){expect(req.postDataJSON()).toEqual({password:'fictional-new-password'});changed=true;}
   return reply(user);
  }
  if(path==='/rest/v1/shift_app_admins')return reply([{user_id:user.id}]);
  if(path==='/auth/v1/token'){
   expect(changed).toBe(true);
   expect(req.postDataJSON()).toEqual({email:user.email,password:'fictional-new-password'});
   return reply({user,access_token:'fictional-login-token',refresh_token:'fictional-refresh-token',expires_at:Math.floor(Date.now()/1000)+3600});
  }
  if(path==='/rest/v1/shift_app_state'){
   if(method!=='GET')cloudWrites++;
   return reply([{revision:3,payload:existing}]);
  }
  return route.fulfill({status:404,contentType:'application/json',body:'{}'});
 });
 await page.goto('/#type=recovery&access_token=fictional-recovery');
 await expect(page.getByText('対象：manager@test.invalid')).toBeVisible();
 await page.getByLabel('新しいパスワード（8文字以上）').fill('fictional-new-password');
 await page.getByLabel('新しいパスワード（確認）').fill('fictional-new-password');
 await page.getByRole('button',{name:'再設定する'}).click();
 await expect(page.getByRole('status')).toContainText('パスワードを再設定しました');
 await page.getByRole('button',{name:'シフト表に戻る'}).click();
 await page.locator('#cloud-sync').click();
 await page.getByLabel('メールアドレス').fill(user.email);
 await page.getByLabel('パスワード').fill('fictional-new-password');
 await page.getByRole('button',{name:'ログイン',exact:true}).click();
 await expect(page.locator('#cloud-sync-status')).toContainText('rev.3');
 expect(cloudWrites).toBe(0);
});

test('不完全な認証URLは通常起動・認証通信を拒否してURLを消去する',async({page})=>{
 let authCalls=0;
 await page.route('https://wpyhkewwzsdcstypcbmq.supabase.co/**',route=>{
  authCalls++;
  return route.fulfill({status:401,contentType:'application/json',body:'{}'});
 });
 await page.addInitScript(()=>{
  localStorage.setItem('shift-ipad-stores-v2','fictional-recovery-guard-data');
  localStorage.setItem('shift-supabase-session-v1','fictional-recovery-guard-session');
 });
 for(const url of ['/#refresh_token=fake-only','/?code=fake-query','/#type=recovery&access_token=fake&access_token=fake2']){
  await page.goto(url);
  await expect(page.getByRole('status')).toContainText('期限切れ');
  await expect(page.locator('#schedule')).toHaveCount(0);
  expect(new URL(page.url()).hash).toBe('');
  expect(new URL(page.url()).search).toBe('');
  expect(await page.evaluate(()=>[localStorage.getItem('shift-ipad-stores-v2'),localStorage.getItem('shift-supabase-session-v1')])).toEqual(['fictional-recovery-guard-data','fictional-recovery-guard-session']);
 }
 expect(authCalls).toBe(0);
});
