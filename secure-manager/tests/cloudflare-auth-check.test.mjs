import test from 'node:test';
import assert from 'node:assert/strict';
import {checkScopedAuth} from '../scripts/cloudflare-auth-check.mjs';
const env={CLOUDFLARE_ACCOUNT_ID:'a'.repeat(32),CLOUDFLARE_API_TOKEN:'fictional-only-test-value'};
const active={success:true,result:{status:'active',id:'never-print-this'}};
const res=(status,data={})=>({status,ok:status===200,json:async()=>data});
function fixture(responses,opts={}){
 const calls=[],logs=[];
 const run=()=>checkScopedAuth({env,report:x=>logs.push(x),fetchImpl:async(url,options)=>{calls.push({url,options});const r=responses.shift();if(!r)throw Error('unavailable never-print-this');return r;},...opts});
 return {run,calls,logs};
}
test('active token, scoped target endpoints only, never report token or account',async()=>{
 const f=fixture([res(200,active),res(200),res(200)]);
 assert.equal(await f.run(),true);
 assert.deepEqual(f.calls.map(x=>x.url.split(env.CLOUDFLARE_ACCOUNT_ID)[1]),['/tokens/verify','/workers/scripts/shift-manager-jp/settings','/workers/services/shift-manager-jp']);
 for(const c of f.calls){assert.equal(c.options.method,'GET');assert.equal(c.options.redirect,'error');assert.equal(c.options.headers.Authorization,'Bearer '+env.CLOUDFLARE_API_TOKEN);}
 assert.doesNotMatch(f.logs.join(' '),/fictional-only|never-print-this|a{32}/);
});
test('invalid format and missing values stop before network',async()=>{
 for(const bad of [{},{...env,CLOUDFLARE_ACCOUNT_ID:'not-an-account'},{...env,CLOUDFLARE_API_TOKEN:'bad token'}]){
  const f=fixture([],{env:bad});assert.equal(await f.run(),false);assert.equal(f.calls.length,0);
 }
});
test('inactive or unverified token stops before Worker endpoints',async()=>{
 for(const response of [res(401,{errors:[{code:10000,message:'never-print-this'}]}),res(200,{success:true,result:{status:'disabled'}}),res(200,{})]){
  const f=fixture([response,res(401)]);assert.equal(await f.run(),false);assert.equal(f.calls.length,2);assert.doesNotMatch(f.logs.join(' '),/never-print-this/);
 }
});
test('active token with scoped endpoint denied is diagnosed without returning response data',async()=>{
 const f=fixture([res(200,active),res(401,{errors:[{code:10000,message:'never-print-this'}]}),res(403,{errors:[{code:10000,message:'never-print-this'}]}),res(200)]);
 assert.equal(await f.run(),false);assert.equal(f.calls.length,4);
 assert.match(f.logs.join(' '),/active.*settings: HTTP 401 codes 10000.*service: HTTP 403 codes 10000/);
 assert.doesNotMatch(f.logs.join(' '),/never-print-this/);
});
test('network failure cannot publish and never prints thrown request data',async()=>{
 const f=fixture([]);assert.equal(await f.run(),false);assert.equal(f.calls.length,2);assert.doesNotMatch(f.logs.join(' '),/never-print-this/);
});

test('account verification rejection checks official user token endpoint, not unrelated resources',async()=>{
 const f=fixture([res(401,{errors:[{code:1000}]}),res(200,active),res(200),res(200)]);
 assert.equal(await f.run(),true);assert.equal(f.calls.length,4);
 assert.equal(f.calls[1].url,'https://api.cloudflare.com/client/v4/user/tokens/verify');
 assert.match(f.logs.join(' '),/Account token: HTTP 401 not verified codes 1000.*User token: HTTP 200 active/);
});
test('modern endpoint is diagnostic only and never bypasses rejected legacy preflight',async()=>{
 const f=fixture([res(200,active),res(401),res(401),res(200)]);
 assert.equal(await f.run(),false);assert.equal(f.calls[3].url.endsWith('/workers/workers/shift-manager-jp'),true);
 assert.match(f.logs.join(' '),/Target Worker modern API: HTTP 200/);
});
