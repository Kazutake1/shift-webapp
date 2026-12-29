import {pathToFileURL} from 'node:url';

const base='https://api.cloudflare.com/client/v4';
const worker='shift-manager-jp';
export async function checkScopedAuth({env=process.env,fetchImpl=fetch,report=console.log}={}){
 const account=env.CLOUDFLARE_ACCOUNT_ID;
 const token=env.CLOUDFLARE_API_TOKEN;
 if(!/^[a-f0-9]{32}$/i.test(account??'')||typeof token!=='string'||!token||/\s/.test(token)){
  report('Scoped credential format invalid or missing.');return false;
 }
 async function get(path,label,verify=false){
  try{
   const response=await fetchImpl(base+path,{method:'GET',headers:{Authorization:'Bearer '+token},redirect:'error',signal:AbortSignal.timeout(15000)});
   if(response.ok&&!verify){
    await response.body?.cancel();
    report(label+': HTTP '+response.status);return true;
   }
   const data=await response.json().catch(()=>null);
   const codes=Array.isArray(data?.errors)?data.errors.map(e=>e?.code).filter(Number.isSafeInteger).slice(0,5):[];
   const active=verify&&response.ok&&data?.success===true&&data?.result?.status==='active';
   report(label+': HTTP '+response.status+(verify?(active?' active':' not verified'):'')+(codes.length?' codes '+codes.join(','):''));
   return active;
  }catch{report(label+': request unavailable');return false;}
 }
 const accountPath='/accounts/'+account;
 const verified=await get(accountPath+'/tokens/verify','Account token',true)||
  await get('/user/tokens/verify','User token',true);
 if(!verified)return false;
 const settings=await get(accountPath+'/workers/scripts/'+worker+'/settings','Target Worker settings');
 const service=await get(accountPath+'/workers/services/'+worker,'Target Worker service');
 if(!settings||!service)await get(accountPath+'/workers/workers/'+worker,'Target Worker modern API');
 return settings&&service;
}

if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href){
 if(!await checkScopedAuth())process.exitCode=1;
}
