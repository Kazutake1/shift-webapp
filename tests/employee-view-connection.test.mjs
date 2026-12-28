import test from 'node:test';
import assert from 'node:assert/strict';
import {verifyPilotPublisher,pilotPublisherId,pilotCode,pilotConnectionMessage} from '../employee-view-connection.js';
const response=(value,ok=true)=>({ok,json:async()=>value});
const member={name:'projects/shift-viewer-jp-8ee046/databases/(default)/documents/stores/pilot-01/members/test-uid',fields:{active:{booleanValue:true},role:{stringValue:'publisher'},validAfter:{integerValue:'0'}}};
const config=response({projectId:'shift-viewer-jp-8ee046',apiKey:'FictionalWebConfigKey123456789'});
function fake({configuration=config,auth=response({idToken:'fictional-token',localId:'test-uid',refreshToken:'discard'}),data=response(member)}={}){
 const calls=[];return {calls,fetchImpl:async(u,opts)=>{calls.push({u,opts});return calls.length===1?configuration:calls.length===2?auth:data}};
}
test('公開担当のみ接続確認、店舗名・シフト・保存データは送信しない',async()=>{
 const f=fake();assert.equal(await verifyPilotPublisher({password:'fictional-password',fetchImpl:f.fetchImpl,storeName:'非公開店舗',sourceStore:'private-id'}),true);
 assert.equal(f.calls.length,3);assert.match(f.calls[0].u,/client-config\.json$/);assert.deepEqual(JSON.parse(f.calls[1].opts.body),{email:pilotPublisherId,password:'fictional-password',returnSecureToken:true});
 assert.equal(f.calls[2].opts.method,'GET');assert.match(f.calls[2].u,new RegExp('/stores/'+pilotCode+'/members/test-uid$'));
 assert.equal(f.calls[2].opts.headers.Authorization,'Bearer fictional-token');
 assert.doesNotMatch(JSON.stringify(f.calls),/非公開店舗|private-id|discard/);
 assert.ok(f.calls.every(c=>c.opts.cache==='no-store'&&c.opts.credentials==='omit'&&c.opts.redirect==='error'));
 assert.deepEqual(f.calls.map(c=>c.opts.referrerPolicy),['no-referrer','strict-origin','no-referrer']);
});
test('認証失敗・権限不足・無効・別店舗の応答を拒否',async()=>{
 for(const options of [
  {configuration:response({},false)},{configuration:response({projectId:'different-project',apiKey:'FictionalWebConfigKey123456789'})},{auth:response({},false)},{auth:response({localId:'../../bad',idToken:'fictional-token'})},
  {data:response(member,false)},{data:response({...member,name:member.name.replace('pilot-01','other-store')})},
  {data:response({...member,fields:{...member.fields,role:{stringValue:'employee'}}})},
  {data:response({...member,fields:{...member.fields,active:{booleanValue:false}}})}
 ]){const f=fake(options);await assert.rejects(verifyPilotPublisher({password:'fictional-password',fetchImpl:f.fetchImpl}),/接続できません/);assert.ok(f.calls.length<=3);}
});
test('短いパスワード・通信中断時には追加通信しない',async()=>{
 const f=fake();await assert.rejects(verifyPilotPublisher({password:'short',fetchImpl:f.fetchImpl}));assert.equal(f.calls.length,0);
 const c=new AbortController();c.abort();await assert.rejects(verifyPilotPublisher({password:'fictional-password',signal:c.signal,fetchImpl:f.fetchImpl}));assert.equal(f.calls.length,0);
});

test('接続失敗の段階を区別し、生の応答や認証情報を出さない',async()=>{
 const raw='DO-NOT-DISPLAY-PRIVATE-RESPONSE';
 for(const [options,expected] of [
  [{configuration:response(null)},'config'],
  [{auth:{ok:false,status:503,json:async()=>({error:{message:raw}})}},'network'],
  [{configuration:{ok:false,status:404,json:async()=>({message:raw})}},'config'],
  [{auth:{ok:false,status:403,json:async()=>({error:{message:raw,details:[{reason:'API_KEY_HTTP_REFERRER_BLOCKED'}]}})}},'config'],
  [{auth:{ok:false,status:400,json:async()=>({error:{message:'INVALID_LOGIN_CREDENTIALS'}})}},'credentials'],
  [{auth:{ok:false,status:400,json:async()=>({error:{message:raw}})}},'auth'],
  [{data:{ok:false,status:403,json:async()=>({message:raw})}},'membership'],
  [{data:{ok:false,status:503,json:async()=>({message:raw})}},'network'],
 ]){
  const f=fake(options);
  await assert.rejects(verifyPilotPublisher({password:'fictional-password',fetchImpl:f.fetchImpl}),e=>{
   assert.equal(e.code,expected);assert.equal(pilotConnectionMessage(e),e.message);
   assert.doesNotMatch(e.message,/DO-NOT-DISPLAY|fictional-password/);return true;
  });
 }
 await assert.rejects(verifyPilotPublisher({password:'fictional-password',fetchImpl:async()=>{throw Error(raw)}}),e=>e.code==='network'&&!e.message.includes(raw));
 assert.doesNotMatch(pilotConnectionMessage(Error(raw)),/DO-NOT-DISPLAY/);
});
