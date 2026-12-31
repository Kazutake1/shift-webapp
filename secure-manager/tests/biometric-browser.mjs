import assert from 'node:assert/strict';
import {chromium,webkit} from 'playwright';
import http from 'node:http';
import fs from 'node:fs/promises';
import path from 'node:path';
import {webcrypto as c} from 'node:crypto';
const te=new TextEncoder(),b64=b=>Buffer.from(b).toString('base64url'),buf=v=>Buffer.from(v,'base64url');
const pass='fake-vault-passphrase-only';
const baseDir=path.resolve('dist'),headers={};
for(const line of (await fs.readFile(path.join(baseDir,'_headers'),'utf8')).split('\n')){const m=line.match(/^\s+([^:]+):\s*(.*)$/);if(m)headers[m[1]]=m[2];}
const mime={'.html':'text/html; charset=utf-8','.js':'text/javascript; charset=utf-8','.css':'text/css; charset=utf-8','.png':'image/png','.svg':'image/svg+xml','.webmanifest':'application/manifest+json'};
let delivered=0,serverBlocked=false;
const server=http.createServer(async(req,res)=>{if(serverBlocked){res.destroy();return;}try{const u=new URL(req.url,'http://localhost');const file=path.resolve(baseDir,'.'+(u.pathname==='/'?'/index.html':u.pathname));if(!file.startsWith(baseDir+'/')||!Object.hasOwn(mime,path.extname(file)))throw Error('outside');const b=await fs.readFile(file);delivered++;res.writeHead(200,{'Content-Type':mime[path.extname(file)],...headers});res.end(b);}catch{res.writeHead(404);res.end();}});
await new Promise((resolve,reject)=>{server.once('error',reject);server.listen(0,'127.0.0.1',resolve);});
const base='http://localhost:'+server.address().port;
function der(raw){const a=new Uint8Array(raw);const int=x=>{let p=0;while(p<x.length-1&&x[p]===0)p++;x=x.slice(p);if(x[0]&0x80)x=Uint8Array.from([0,...x]);return Uint8Array.from([2,x.length,...x]);};const z=[...int(a.slice(0,32)),...int(a.slice(32))];return Uint8Array.from([0x30,z.length,...z]);}
function fixtureAuth(){
 const keys=new Map(),calls=[];let mode='normal',hold=null;
 const mock=async(_source,p)=>{
  calls.push({kind:p.kind,uv:p.uv,attachment:p.attachment,prfRequested:p.prfRequested,allowed:p.allowed,rpId:p.rpId});
  assert.equal(p.uv,'required');assert.equal(p.rpId,'localhost');assert.equal(p.prfRequested,true);
  if(mode==='cancel')return {error:'NotAllowedError'};
  if(mode==='error')return {error:'UnknownError'};
  if(hold){const h=hold;hold=null;h.started();await h.promise;}
  const auth=new Uint8Array(37);auth.set(new Uint8Array(await c.subtle.digest('SHA-256',te.encode(mode==='wrong-rp'?'wrong.invalid':p.rpId))));auth[32]=mode==='no-uv'?1:5;
  const client=te.encode(JSON.stringify({type:'webauthn.'+p.kind,origin:mode==='wrong-origin'?'https://other.invalid':base,challenge:mode==='wrong-challenge'?b64(c.getRandomValues(new Uint8Array(32))):p.challenge,crossOrigin:false}));
  if(p.kind==='create'){
   assert.equal(p.attachment,'platform');const id=b64(c.getRandomValues(new Uint8Array(32))),pair=await c.subtle.generateKey({name:'ECDSA',namedCurve:'P-256'},true,['sign','verify']);
   const secret=c.getRandomValues(new Uint8Array(32));const spki=await c.subtle.exportKey('spki',pair.publicKey);keys.set(id,{pair,secret});
   return {id,client:b64(client),auth:b64(auth),spki:b64(spki),enabled:mode!=='unsupported-create'};
  }
  const id=p.allowed[0],k=keys.get(id);if(!k)return {error:'NotAllowedError'};
  const hash=new Uint8Array(await c.subtle.digest('SHA-256',client)),data=new Uint8Array([...auth,...hash]);let sig=der(await c.subtle.sign({name:'ECDSA',hash:'SHA-256'},k.pair.privateKey,data));
  if(mode==='wrong-signature')sig[sig.length-1]^=1;
  const hmac=await c.subtle.importKey('raw',k.secret,{name:'HMAC',hash:'SHA-256'},false,['sign']);let prf=new Uint8Array(await c.subtle.sign('HMAC',hmac,buf(p.input)));
  if(mode==='different-prf')prf[1]^=1;
  return {id:mode==='wrong-credential'?b64(c.getRandomValues(new Uint8Array(32))):id,client:b64(client),auth:b64(auth),sig:b64(sig),prf:mode==='unsupported-get'?null:b64(prf)};
 };
 return {mock,calls,available:()=>mode!=='platform-unavailable',setMode:m=>mode=m,holdNext(){let started,release;const arrived=new Promise(r=>started=r),promise=new Promise(r=>release=r);hold={started,promise};return {arrived,release};}};
}
async function patchBrowser(ctx,fake){
 await ctx.exposeBinding('__fixtureAuth',fake.mock);await ctx.exposeBinding('__fixtureCapability',()=>fake.available());
 await ctx.addInitScript(()=>{
  const enc=v=>btoa(String.fromCharCode(...new Uint8Array(v))).replace(/\+/g,'-').replace(/\//g,'_').replace(/=+$/,'');
  const dec=s=>Uint8Array.from(atob(s.replace(/-/g,'+').replace(/_/g,'/')),x=>x.charCodeAt(0)).buffer;
  const invoke=async(kind,{publicKey:p,signal})=>{
   const result=await window.__fixtureAuth({kind,rpId:kind==='create'?p.rp.id:p.rpId,uv:kind==='create'?p.authenticatorSelection.userVerification:p.userVerification,attachment:p.authenticatorSelection?.authenticatorAttachment,prfRequested:!!p.extensions?.prf,challenge:enc(p.challenge),allowed:(p.allowCredentials||[]).map(c=>enc(c.id)),input:p.extensions?.prf?.eval?.first?enc(p.extensions.prf.eval.first):null});
   if(signal?.aborted)throw new DOMException('cancelled','AbortError');
   if(result.error)throw new DOMException('fictional',result.error);
   return {type:'public-key',id:result.id,rawId:dec(result.id),authenticatorAttachment:'platform',
    response:{clientDataJSON:dec(result.client),authenticatorData:dec(result.auth),getAuthenticatorData:()=>dec(result.auth),getPublicKey:()=>dec(result.spki),getPublicKeyAlgorithm:()=>-7,signature:result.sig?dec(result.sig):undefined},
    getClientExtensionResults:()=>({prf:kind==='create'?{enabled:result.enabled}:result.prf?{results:{first:dec(result.prf)}}:{}})};
  };
  Object.defineProperty(navigator,'credentials',{value:{create:args=>invoke('create',args),get:args=>invoke('get',args)},configurable:true});
  if(!window.PublicKeyCredential)Object.defineProperty(window,'PublicKeyCredential',{value:class{},configurable:true});
  Object.defineProperty(PublicKeyCredential,'isUserVerifyingPlatformAuthenticatorAvailable',{value:()=>window.__fixtureCapability(),configurable:true});
 });
}

let n=0;
function ok(name){n++;console.log('PASS',name);}
const failText='本人確認で解除できませんでした。登録済みのパスフレーズで解除できます。';
const registerFail='登録できません。パスフレーズでの解除は維持されます。';
async function unlocked(p){await p.locator('#vault-gate').waitFor({state:'hidden'});await p.waitForFunction(()=>!document.body.classList.contains('vault-pending'));await p.locator('.appbar').waitFor({state:'visible'});}
async function passwd(p,word=pass){await p.waitForFunction(()=>document.querySelector('#vault-gate')?.dataset.biometricCheck==='done');if(await p.locator('#vault-passphrase-option').isVisible())await p.locator('#vault-passphrase-option').click();await p.locator('#vault-gate input').fill(word);await p.locator('#vault-passphrase-unlock').click();}
async function unlockPass(p,word=pass){await passwd(p,word);await unlocked(p);}
async function settings(p){if(!await p.locator('#settings-page').isVisible())await p.locator('#settings').click();}
async function panel(p){await settings(p);await p.locator('#vault-biometric').click();await p.locator('#editor .device-unlock-panel').waitFor({state:'visible'});}
async function prep(p){await p.locator('#editor').getByLabel('端末暗号化パスフレーズ',{exact:true}).fill(pass);await p.getByRole('button',{name:'登録準備',exact:true}).click();await p.getByRole('button',{name:'パスキーを登録',exact:true}).waitFor();}
async function register(p){await prep(p);await p.getByRole('button',{name:'パスキーを登録',exact:true}).click();await p.getByRole('button',{name:'本人確認して登録完了',exact:true}).waitFor();await p.getByRole('button',{name:'本人確認して登録完了',exact:true}).click();await p.getByText('解除登録済み',{exact:true}).waitFor();}
async function closePanel(p){if(await p.locator('#editor').isVisible())await p.locator('#editor #close').click();}
async function lock(p){await closePanel(p);await settings(p);await p.locator('#vault-lock').click();await p.locator('#vault-gate').waitFor({state:'visible'});}
async function bio(p){await p.locator('#vault-biometric-unlock').waitFor({state:'visible'});await p.locator('#vault-biometric-unlock').click();await unlocked(p);}
async function meta(p){return p.evaluate(async()=>{const {readRecord,readBiometricRecord}=await import('./encrypted-vault.js');const norm=r=>r?{...r,salt:[...r.salt],iv:[...r.iv],ciphertext:[...new Uint8Array(r.ciphertext)]}:null;return {active:norm(await readRecord()),previous:norm(await readRecord('previous')),bio:await readBiometricRecord(),local:Object.keys(localStorage),session:Object.keys(sessionStorage)};});}
async function privateData(p){return p.evaluate(async pass=>{const {openVault}=await import('./encrypted-vault.js'),{storageKey}=await import('./stores.js'),{authRecordKey}=await import('./encrypted-auth.js');const v=await openVault(pass),values=v.values;const state=JSON.parse(values[storageKey]),result={store:state.stores[0].store,note:state.stores[0].weeks[state.stores[0].current].days[0].notes,auth:values[authRecordKey]??null};v.close();return result;},pass);}
async function putBio(p,value){await p.evaluate(async value=>{const {vaultDatabaseName}=await import('./encrypted-vault.js');await new Promise((resolve,reject)=>{const open=indexedDB.open(vaultDatabaseName);open.onsuccess=()=>{const db=open.result,tx=db.transaction('records','readwrite'),store=tx.objectStore('records');value===null?store.delete('device-unlock-prf-v1'):store.put(value,'device-unlock-prf-v1');tx.oncomplete=()=>{db.close();resolve();};tx.onabort=tx.onerror=()=>{db.close();reject(Error('fixture write'));};};open.onerror=()=>reject(open.error);});},value);}
async function seedExisting(p){
 // Independent reproduction of the unchanged v195 encryption envelope.
 await p.evaluate(async pass=>{
  const {vaultDatabaseName}=await import('./encrypted-vault.js'),{storageKey,migrate}=await import('./stores.js'),{initialState,ensureWeek}=await import('./model.js'),{authRecordKey}=await import('./encrypted-auth.js');
  const s=initialState(),old=s.current,next='2099-01-12';ensureWeek(s,next);s.current=next;delete s.weeks[old];s.store='架空の既存店';s.weeks[next].days[0].notes='架空の非公開備考';const root=migrate(s),values={[storageKey]:JSON.stringify(root),[authRecordKey]:JSON.stringify({owner:'fixture-owner',phase:'signed-out'})};
  const fmt='shift-manager-encrypted-candidate-v1',enc=new TextEncoder(),salt=crypto.getRandomValues(new Uint8Array(16)),iv=crypto.getRandomValues(new Uint8Array(12)),revision=7;
  const p=await crypto.subtle.importKey('raw',enc.encode(pass),'PBKDF2',false,['deriveKey']);const key=await crypto.subtle.deriveKey({name:'PBKDF2',hash:'SHA-256',salt,iterations:600000},p,{name:'AES-GCM',length:256},false,['encrypt']);
  const ciphertext=await crypto.subtle.encrypt({name:'AES-GCM',iv,additionalData:enc.encode(fmt+':'+revision)},key,enc.encode(JSON.stringify(values)));
  await new Promise((resolve,reject)=>{const req=indexedDB.open(vaultDatabaseName);req.onsuccess=()=>{const db=req.result,tx=db.transaction('records','readwrite');tx.objectStore('records').put({format:fmt,revision,salt,iv,ciphertext},'active');tx.oncomplete=()=>{db.close();resolve();};tx.onerror=()=>{db.close();reject(tx.error);};};});
  await caches.open('shift-ipad-step1-shell-encrypted-sync-auth-candidate-v4');await caches.open('unrelated-fixture');
 },pass);await p.reload();
}
async function edit(p){if(await p.locator('#settings-page').isVisible())await p.locator('#settings-back').click();await p.locator('#schedule td.notes-cell button').first().click();await p.locator('#editor textarea').fill('架空変更後の備考');p.once('dialog',dialog=>dialog.accept());await p.locator('#editor').getByRole('button',{name:'保存',exact:true}).click();await p.locator('#editor').waitFor({state:'hidden'});await unlocked(p);}
async function status(p,text){await p.getByText(text,{exact:true}).waitFor();}
async function trial(browser,name,mode){
 const context=await browser.newContext({serviceWorkers:'allow',viewport:{width:834,height:1194}});
 let external=0;await context.route('**/*',r=>{if(new URL(r.request().url()).origin!==base){external++;return r.abort();}return r.continue();});
 const fake=fixtureAuth();if(mode==='mock')await patchBrowser(context,fake);
 const p=await context.newPage();let cdp,authenticatorId;const test=s=>ok(name+' '+mode+': '+s);
 try{
  if(mode==='native'){
   cdp=await context.newCDPSession(p);await cdp.send('WebAuthn.enable',{enableUI:false});
   ({authenticatorId}=await cdp.send('WebAuthn.addVirtualAuthenticator',{options:{protocol:'ctap2',ctap2Version:'ctap2_1',transport:'internal',hasResidentKey:true,hasUserVerification:true,isUserVerified:true,automaticPresenceSimulation:true,hasPrf:true,hasHmacSecret:true}}));
  }
  await p.goto(base);await p.locator('#vault-gate').waitFor();assert.equal(await p.locator('#vault-biometric-unlock').isVisible(),false);assert.equal(await p.locator('.appbar').isVisible(),false);
  await seedExisting(p);await unlockPass(p);const initial=await privateData(p);assert.equal(initial.store,'架空の既存店');assert.equal(initial.note,'架空の非公開備考');assert.deepEqual(JSON.parse(initial.auth),{owner:'fixture-owner',phase:'signed-out'});test('old encrypted envelope and existing private/auth data read by unchanged password');
  await p.waitForFunction(()=>navigator.serviceWorker.controller!==null);await p.waitForFunction(async()=> (await caches.keys()).includes('shift-ipad-step1-shell-encrypted-sync-auth-candidate-v11'));
  const keys=await p.evaluate(()=>caches.keys());assert.ok(!keys.includes('shift-ipad-step1-shell-encrypted-sync-auth-candidate-v4')&&keys.includes('unrelated-fixture'));
  const assets=await p.evaluate(async()=>{const c=await caches.open('shift-ipad-step1-shell-encrypted-sync-auth-candidate-v11');return (await c.keys()).map(r=>new URL(r.url).pathname);});assert.ok(assets.includes('/biometric-prf.js')&&assets.includes('/biometric-settings.js')&&assets.includes('/shift-aggregation.js')&&assets.includes('/sync-differences.js'));test('old SW cache evicted, unrelated cache preserved; new modules cached');
  await panel(p);await p.getByRole('button',{name:'登録準備',exact:true}).waitFor();
  const before=await meta(p);
  await p.locator('#editor').getByLabel('端末暗号化パスフレーズ',{exact:true}).fill('fake-wrong-passphrase');
  await p.getByRole('button',{name:'登録準備',exact:true}).click();await status(p,registerFail);assert.equal((await meta(p)).bio,null);assert.deepEqual((await meta(p)).active,before.active);test('wrong phrase registration refused');
  if(mode==='mock'){
   fake.setMode('unsupported-create');await prep(p);await p.getByRole('button',{name:'パスキーを登録',exact:true}).click();await status(p,registerFail);assert.equal((await meta(p)).bio,null);test('PRF not supported at registration');
   fake.setMode('normal');await prep(p);await p.getByRole('button',{name:'パスキーを登録',exact:true}).click();await p.getByRole('button',{name:'本人確認して登録完了',exact:true}).waitFor();fake.setMode('unsupported-get');await p.getByRole('button',{name:'本人確認して登録完了',exact:true}).click();await status(p,registerFail);assert.equal((await meta(p)).bio,null);test('PRF not supported at assertion');
   fake.setMode('normal');await prep(p);const held=fake.holdNext(),clicked=p.getByRole('button',{name:'パスキーを登録',exact:true}).click();await held.arrived;
   await p.locator('#editor #close').click();held.release();await clicked;await p.locator('#editor').waitFor({state:'hidden'});assert.equal((await meta(p)).bio,null);test('closing existing modal cancels in-flight registration');
   await panel(p);await p.getByRole('button',{name:'登録準備',exact:true}).waitFor();
   await prep(p);await p.getByRole('button',{name:'中止',exact:true}).click();await status(p,'登録を中止しました。');assert.equal((await meta(p)).bio,null);test('explicit registration cancellation');
  }
  if(mode==='mock'){
   // The actual transaction must reject an abort and leave prior bytes alone.
   const transactionAbort=await p.evaluate(async pass=>{const {prepareRegistration}=await import('./biometric-prf.js');const r=await prepareRegistration(pass);await r.create();try{await r.confirm({abort:true});return false;}catch{return true;}},pass);
   assert.equal(transactionAbort,true);assert.deepEqual(await meta(p),before);test('registration transaction abort preserves all records');
   const stale=await p.evaluate(async pass=>{const {prepareRegistration}=await import('./biometric-prf.js'),{openVault}=await import('./encrypted-vault.js');const r=await prepareRegistration(pass);await r.create();const v=await openVault(pass);await v.save(v.values);v.close();try{await r.confirm();return false;}catch{return true;}},pass);
   assert.equal(stale,true);assert.equal((await meta(p)).bio,null);test('stale active revision rejects registration CAS');
   await p.reload();await unlockPass(p);await panel(p);await p.getByRole('button',{name:'登録準備',exact:true}).waitFor();
  }
  const registrationBefore=await meta(p);
  await register(p);const after=await meta(p);assert.deepEqual(after.active,registrationBefore.active);assert.deepEqual(after.previous,registrationBefore.previous);assert.deepEqual(after.local,registrationBefore.local);assert.deepEqual(after.session,registrationBefore.session);assert.deepEqual(Object.keys(after.bio).sort(),['id','iv','origin','prfInput','rpId','spki','vaultSalt','version','wrappedKey'].sort());assert.ok(!JSON.stringify(after.bio).includes(pass)&&!JSON.stringify(after.bio).includes('架空の既存店'));test('registration stores auxiliary ciphertext only, old active/previous byte-identical');
  await lock(p);await p.locator('#vault-biometric-unlock').waitFor();assert.equal(await p.locator('#vault-gate input').isVisible(),false);assert.equal(await p.locator('#vault-passphrase-option').isVisible(),true);assert.equal(await p.locator('#vault-gate-message').isVisible(),false);assert.equal(await p.locator('#vault-gate-message').textContent(),'');assert.equal(await p.locator('#vault-biometric-unlock').evaluate(el=>getComputedStyle(el).backgroundColor),'rgb(33, 117, 78)');const bb=await p.locator('#vault-biometric-unlock').boundingBox();assert.ok(bb.height>=44&&bb.width>=44);test('registered gate, prominent biometric and password option, 44pt button');
  if(mode==='mock'){
   const ipad=await context.newPage();
   try{
    await ipad.addInitScript(()=>Object.defineProperty(navigator,'userAgent',{configurable:true,get:()=> 'iPad Safari'}));
    await ipad.goto(base);await ipad.locator('#vault-biometric-unlock').waitFor();
    assert.equal(await ipad.locator('#vault-biometric-unlock').textContent(),'Face IDで解除');
    assert.equal(await ipad.locator('#vault-passphrase-option').isVisible(),true);
    assert.equal(await ipad.locator('#vault-gate-message').isVisible(),false);
    assert.equal(await ipad.locator('#vault-gate-message').textContent(),'');
    for(const width of [320,390,834,1194]){
     await ipad.setViewportSize({width,height:834});
     assert.ok(await ipad.locator('#vault-gate').evaluate(e=>e.scrollWidth<=e.clientWidth+1));
     assert.ok((await ipad.locator('#vault-biometric-unlock').boundingBox()).height>=44);
    }
    fake.setMode('cancel');await ipad.locator('#vault-biometric-unlock').click();
    await status(ipad,'Face IDで解除できませんでした。登録済みのパスフレーズで解除できます。');
    await ipad.waitForFunction(()=>document.querySelector('#vault-gate')?.dataset.biometricCheck==='done');
    assert.equal(await ipad.locator('#vault-biometric-unlock').textContent(),'Face IDで再試行');
    assert.equal(await ipad.locator('#vault-passphrase-unlock').evaluate(e=>getComputedStyle(e).color),'rgb(255, 255, 255)');
    assert.equal(await ipad.locator('#vault-passphrase-unlock').evaluate(e=>getComputedStyle(e).backgroundColor),'rgb(33, 117, 78)');
    assert.equal(await ipad.locator('#vault-passphrase').isVisible(),true);
    assert.equal(await ipad.locator('.appbar').isVisible(),false);
    await ipad.setViewportSize({width:320,height:568});
    assert.ok(await ipad.locator('#vault-gate').evaluate(e=>e.scrollWidth<=e.clientWidth+1));
    assert.ok((await ipad.locator('#vault-passphrase-unlock').boundingBox()).height>=44);
    test('iPad normal and failed Face ID clear CTA, passphrase fallback, responsive layout');
   }finally{fake.setMode('normal');await ipad.close();}
  }
  await bio(p);assert.deepEqual(await privateData(p),initial);test('PRF unlock preserves private/auth data');
  await edit(p);assert.equal((await privateData(p)).note,'架空変更後の備考');await lock(p);await unlockPass(p);assert.equal((await privateData(p)).note,'架空変更後の備考');test('biometric session durable edit readable by old password');
  serverBlocked=true;if(name!=='webkit')await context.setOffline(true);
  const deliveredBefore=delivered;await lock(p);await bio(p);assert.equal((await privateData(p)).note,'架空変更後の備考');assert.equal(delivered,deliveredBefore);test('offline (WebKit origin unreachable) lock/reload + PRF preserves data');
  await lock(p);await unlockPass(p);assert.equal((await privateData(p)).note,'架空変更後の備考');test('offline passphrase fallback');
  serverBlocked=false;await context.setOffline(false);
  if(mode==='mock'){
   // A previously registered but currently unsupported platform must keep
   // the password route available and hide the biometric shortcut.
   fake.setMode('platform-unavailable');await lock(p);await p.locator('#vault-gate').waitFor();await p.waitForTimeout(250);assert.equal(await p.locator('#vault-biometric-unlock').isVisible(),false);await unlockPass(p);
   await panel(p);await status(p,'この端末では本人確認による解除を利用できません。パスフレーズで解除してください。');await p.getByRole('button',{name:'解除登録を削除',exact:true}).waitFor();test('registered but unavailable platform hides shortcut, password and removal remain');
   await closePanel(p);fake.setMode('normal');await lock(p);
   for(const failure of ['cancel','error','unsupported-get','different-prf','wrong-credential','wrong-origin','wrong-rp','wrong-challenge','wrong-signature','no-uv']){
    fake.setMode(failure);await p.locator('#vault-biometric-unlock').click();await status(p,failText);assert.equal(await p.locator('.appbar').isVisible(),false);assert.equal(await p.locator('#vault-gate input').isVisible(),true);assert.equal(await p.locator('#vault-passphrase-unlock').evaluate(el=>getComputedStyle(el).backgroundColor),'rgb(33, 117, 78)');await p.locator('#vault-passphrase-reveal').click();assert.equal(await p.locator('#vault-passphrase').getAttribute('type'),'text');await p.locator('#vault-passphrase-reveal').click();assert.equal(await p.locator('#vault-passphrase').getAttribute('type'),'password');test('reject '+failure+' and password fallback');
    await p.reload();await p.locator('#vault-biometric-unlock').waitFor();
   }
   fake.setMode('normal');
   const savedBio=(await meta(p)).bio,bad={...savedBio,wrappedKey:savedBio.wrappedKey.replace(/^./,savedBio.wrappedKey[0]==='A'?'B':'A')};
   await putBio(p,bad);await p.reload();await p.locator('#vault-biometric-unlock').click();await status(p,failText);test('tampered wrapped key rejects');
   await putBio(p,{bad:'not usable'});await p.reload();await p.locator('#vault-gate').waitFor();await p.waitForTimeout(250);assert.equal(await p.locator('#vault-biometric-unlock').isVisible(),false);
   await unlockPass(p);await panel(p);await p.getByRole('button',{name:'解除登録を削除',exact:true}).waitFor();await p.locator('#editor').getByLabel('端末暗号化パスフレーズ',{exact:true}).fill(pass);await p.getByRole('button',{name:'解除登録を削除',exact:true}).click();await status(p,'この端末の解除登録を削除しました。');assert.equal((await meta(p)).bio,null);test('corrupt metadata hides biometric; password-confirmed deletion succeeds');
   await register(p);await lock(p);
   const held=fake.holdNext(),clicked=p.locator('#vault-biometric-unlock').click();await held.arrived;
   const other=await context.newPage();try{await other.goto(base);await other.evaluate(async pass=>{const {removeRegistration}=await import('./biometric-prf.js');await removeRegistration(pass);},pass);}finally{await other.close();}
   held.release();await clicked;await status(p,failText);assert.equal(await p.locator('.appbar').isVisible(),false);test('other-tab removal during pending assertion refuses unlock');
   await unlockPass(p);await panel(p);await register(p);test('re-register after local deletion');
  }else{await panel(p);}
  const beforeDelete=await meta(p);
  if(mode==='mock'){
   const abortDelete=await p.evaluate(async pass=>{const {removeRegistration}=await import('./biometric-prf.js');try{await removeRegistration(pass,{abort:true});return false;}catch{return true;}},pass);
   assert.equal(abortDelete,true);assert.deepEqual(await meta(p),beforeDelete);test('deletion transaction abort preserves all records');
  }
  await p.locator('#editor').getByLabel('端末暗号化パスフレーズ',{exact:true}).fill('fake-wrong-passphrase');
  await p.getByRole('button',{name:'解除登録を削除',exact:true}).click();await status(p,'削除できません。パスフレーズまたは保存状態を確認してください。');assert.ok((await meta(p)).bio);test('wrong password deletion rejected');
  await p.locator('#editor').getByLabel('端末暗号化パスフレーズ',{exact:true}).fill(pass);await p.getByRole('button',{name:'解除登録を削除',exact:true}).click();await status(p,'この端末の解除登録を削除しました。');const afterDelete=await meta(p);assert.equal(afterDelete.bio,null);assert.deepEqual(afterDelete.active,beforeDelete.active);assert.deepEqual(afterDelete.previous,beforeDelete.previous);test('correct password removes only auxiliary record');
  await lock(p);assert.equal(await p.locator('#vault-biometric-unlock').isVisible(),false);await unlockPass(p);assert.equal((await privateData(p)).note,'架空変更後の備考');test('after removal no gate shortcut, password recovers data');
  assert.equal(external,0);test('zero external requests');
 }finally{serverBlocked=false;if(cdp&&authenticatorId){await cdp.send('WebAuthn.removeVirtualAuthenticator',{authenticatorId});await cdp.send('WebAuthn.disable');}await context.close();}
}
try{
 for(const [name,engine] of Object.entries({chromium,webkit})){
  const browser=await engine.launch();
  try{await trial(browser,name,'mock');if(name==='chromium')await trial(browser,name,'native');}finally{await browser.close();}
 }
}finally{await new Promise(resolve=>server.close(resolve));}
console.log('TOTAL_PASS',n);
