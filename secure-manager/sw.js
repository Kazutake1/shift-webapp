const CACHE_PREFIX='shift-ipad-step1-shell-';
const CACHE=CACHE_PREFIX+'encrypted-sync-auth-candidate-v11';
const FILES=['./','./index.html','./style.css','./app.js','./shift-aggregation.js','./encrypted-vault.js','./biometric-prf.js','./biometric-settings.js',
 './encrypted-auth.js','./secure-session.js','./secure-bootstrap.js','./sync-journal.js','./sync-differences.js','./secure-sync-controller.js','./print-pdf.js','./backup-dialog.js','./employee-dialog.js','./employee-identity.js','./store-dialog.js','./state-manager.js','./week-finalization.js','./cloud-sync.js','./employee-view-config.js','./employee-view-bridge.js','./employee-view-coordinator.js','./employee-view-queue.js','./employee-view-projection.js','./employee-view-week.js','./schedule-sync.js','./supabase-config.js','./model.js','./stores.js','./crypto-backup.js','./birthdays.js','./birthday-ui.js','./holidays.js','./manifest.webmanifest','./icon.svg','./icon-180.png','./icon-192.png','./icon-512.png'];
self.addEventListener('install',e=>e.waitUntil(caches.open(CACHE).then(c=>c.addAll(FILES)).then(()=>self.skipWaiting())));
self.addEventListener('activate',e=>e.waitUntil(Promise.all([
 caches.keys().then(keys=>Promise.all(keys.filter(key=>key.startsWith(CACHE_PREFIX)&&key!==CACHE).map(key=>caches.delete(key)))),
 self.clients.claim()
])));
// 同じ版の画面と処理をまとめて使い、通信切断や更新途中の混在を防ぐ。
self.addEventListener('fetch',e=>{
 if(e.request.method!=='GET'||new URL(e.request.url).origin!==location.origin)return;
 e.respondWith(caches.open(CACHE).then(async c=>{
  if(e.request.mode==='navigate'){
   // Cloudflare Pages redirects /index.html to /. Returning a cached redirected
   // response for a navigation with redirect mode 'manual' fails offline.
   const root=await c.match('./');
   if(root?.ok&&!root.redirected)return root;
   const index=await c.match('./index.html');
   if(index?.ok&&!index.redirected)return index;
   return fetch(e.request);
  }
  return (await c.match(e.request))||fetch(e.request);
 }));
});
