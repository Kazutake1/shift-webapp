import {test,expect} from '@playwright/test';

test('Service Workerのキャッシュ・更新・controllerchange・オフライン起動を確認する',async({page,context})=>{
 await page.goto('/');
 await expect(page.locator('#schedule')).toBeVisible();
 await page.evaluate(()=>navigator.serviceWorker.ready.then(()=>true));
 await page.waitForFunction(()=>Boolean(navigator.serviceWorker.controller));

 const cacheState=await page.evaluate(async()=>{
  const keys=await caches.keys();
  const current=keys.find(key=>key.startsWith('shift-ipad-step1-shell-'));
  const requests=current?await (await caches.open(current)).keys():[];
  return {keys,urls:requests.map(request=>request.url)};
 });
 expect(cacheState.keys.filter(key=>key.startsWith('shift-ipad-step1-shell-'))).toHaveLength(1);
 expect(cacheState.keys.find(key=>key.startsWith('shift-ipad-step1-shell-'))).toMatch(/^shift-ipad-step1-shell-v\d+$/);
 expect(cacheState.urls.some(url=>url.endsWith('/index.html'))).toBe(true);
 expect(cacheState.urls.some(url=>url.endsWith('/app.js'))).toBe(true);

 await page.goto('/tests/sw-harness.html');
 await page.waitForFunction(()=>Boolean(navigator.serviceWorker.controller));
 const updatedScript=await page.evaluate(async()=>new Promise((resolve,reject)=>{
  const timer=setTimeout(()=>reject(new Error('controllerchange timeout')),10000);
  navigator.serviceWorker.addEventListener('controllerchange',()=>{
   clearTimeout(timer);
   resolve(navigator.serviceWorker.controller?.scriptURL||'');
  },{once:true});
  navigator.serviceWorker.register('../sw.js?e2e-update=1',{scope:'/',updateViaCache:'none'}).catch(error=>{
   clearTimeout(timer);
   reject(error);
  });
 }));
 expect(updatedScript).toContain('sw.js?e2e-update=1');

 await page.goto('/');
 await expect(page.locator('#schedule')).toBeVisible();
 // The app re-registers the canonical worker after the temporary update worker.
 // Wait for that controller transition to finish before testing an offline reload.
 await page.waitForFunction(()=>navigator.serviceWorker.controller?.scriptURL.endsWith('/sw.js'));
 await context.setOffline(true);
 await page.reload({waitUntil:'domcontentloaded'});
 await expect(page.locator('#schedule')).toBeVisible();
 await expect(page.locator('#store')).toBeVisible();
 const controller=await page.evaluate(()=>navigator.serviceWorker.controller?.scriptURL||'');
 expect(controller).toMatch(/\/sw\.js(?:\?.*)?$/);
 await context.setOffline(false);
});

test('模擬v191のキャッシュ更新後は再設定リンクを通常起動せず処理する',async({page})=>{
 const calls=[];
 await page.route('https://wpyhkewwzsdcstypcbmq.supabase.co/**',async route=>{
  calls.push([new URL(route.request().url()).pathname,route.request().method()]);
  await route.fulfill({status:401,contentType:'application/json',body:'{}'});
 });
 // Test installs a synthetic legacy worker under the real app scope.
 // This reproduces the old navigation/cache rule, not the entire old app.
 await page.goto('/tests/sw-harness.html');
 await page.evaluate(()=>navigator.serviceWorker.register('/sw-legacy-recovery.fixture.js',{scope:'/',updateViaCache:'none'}));
 await page.waitForFunction(()=>navigator.serviceWorker.controller?.scriptURL.endsWith('/sw-legacy-recovery.fixture.js'));
 await page.evaluate(()=>{
  localStorage.setItem('shift-ipad-stores-v2','synthetic-legacy-data');
  localStorage.setItem('shift-supabase-session-v1','synthetic-legacy-session');
 });
 const hash='#type=recovery&access_token=synthetic-old-link';
 await page.goto('/'+hash);
 await expect(page.locator('#legacy-shell')).toBeVisible();
 await page.waitForFunction(()=>window.legacyReady===true);
 // The old shell cannot interpret a recovery link. The fragment is still present.
 expect(new URL(page.url()).hash).toBe(hash);
 expect(calls).toHaveLength(0);
 // Equivalent to the old app's register/update call; the fixture reloads on controllerchange.
 await page.evaluate(()=>{void navigator.serviceWorker.register('/sw.js',{scope:'/',updateViaCache:'none'});});
 await expect(page.getByRole('status')).toContainText('期限切れ',{timeout:20000});
 await expect(page.locator('#legacy-shell')).toHaveCount(0);
 await expect(page.locator('#schedule')).toHaveCount(0);
 expect(new URL(page.url()).hash).toBe('');
 expect(calls).toEqual([['/auth/v1/user','GET']]);
 expect(await page.evaluate(()=>[localStorage.getItem('shift-ipad-stores-v2'),localStorage.getItem('shift-supabase-session-v1')])).toEqual(['synthetic-legacy-data','synthetic-legacy-session']);
 expect(await page.evaluate(async()=>await caches.keys())).not.toContain('shift-ipad-step1-shell-v191');
});
