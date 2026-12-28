// Test-only simulation of v191's cache-first navigation and reload on controllerchange.
// Deliberately synthetic: no real application data, configuration or Auth communication.
const CACHE='shift-ipad-step1-shell-v191';
self.addEventListener('install',e=>e.waitUntil(caches.open(CACHE).then(async cache=>{
 await cache.put('./index.html',new Response('<!doctype html><html lang="ja"><body><main id="legacy-shell">旧版</main><script src="/app.js"></script></body></html>',{headers:{'Content-Type':'text/html'}}));
 await cache.put('./app.js',new Response("navigator.serviceWorker.addEventListener('controllerchange',()=>location.reload());window.legacyReady=true;",{headers:{'Content-Type':'application/javascript'}}));
 await self.skipWaiting();
})));
self.addEventListener('activate',e=>e.waitUntil(self.clients.claim()));
self.addEventListener('fetch',e=>{
 if(e.request.method!=='GET'||new URL(e.request.url).origin!==location.origin)return;
 e.respondWith(caches.open(CACHE).then(async c=>{
  if(e.request.mode==='navigate')return (await c.match('./index.html'))||fetch(e.request);
  return (await c.match(e.request))||fetch(e.request);
 }));
});
