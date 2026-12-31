// Publication protocol. A scoped authenticated transport is injected; no
// account creation, privileges, API key or persistent token exists here.
import {makeParts,sameGridPart,GRID_SCHEMA} from './employee-view-grid.js';
import {allowedWeeks,weekEnds} from './employee-view-week.js';
const fail=()=>{throw Error('閲覧用シフトの送信を完了できません。')};
const only=(o,keys)=>o&&typeof o==='object'&&!Array.isArray(o)&&Object.keys(o).length===keys.length&&keys.every(k=>Object.hasOwn(o,k));
const id=/^[a-zA-Z0-9_-]{1,128}$/;
function encode(v){
 if(v===null)return {nullValue:null};if(v instanceof Date&&Number.isFinite(v.getTime()))return {timestampValue:v.toISOString()};
 if(Array.isArray(v))return {arrayValue:{values:v.map(encode)}};
 if(typeof v==='string')return {stringValue:v};if(typeof v==='boolean')return {booleanValue:v};
 if(Number.isSafeInteger(v))return {integerValue:String(v)};
 if(v&&typeof v==='object')return {mapValue:{fields:fields(v)}};fail();
}
const fields=v=>Object.fromEntries(Object.entries(v).map(([k,x])=>[k,encode(x)]));
function decode(x){
 if(!x||typeof x!=='object')fail();
 if('nullValue'in x)return null;if('stringValue'in x)return x.stringValue;if('booleanValue'in x)return x.booleanValue;
 if('integerValue'in x){const n=Number(x.integerValue);if(!Number.isSafeInteger(n))fail();return n;}
 if('timestampValue'in x){const d=new Date(x.timestampValue);if(!Number.isFinite(d.getTime()))fail();return d;}
 if('arrayValue'in x)return (x.arrayValue.values||[]).map(decode);
 if('mapValue'in x)return decodeFields(x.mapValue.fields||{});fail();
}
const decodeFields=x=>Object.fromEntries(Object.entries(x).map(([k,v])=>[k,decode(v)]));
const doc=(r,name)=>{if(r.status!==200||r.data?.name!==name||!r.data.fields)fail();return decodeFields(r.data.fields);};
const ok=(r)=>{if(r.status!==200)fail();return r.data;};
const manifestEqual=(a,b)=>a.schema===b.schema&&a.week===b.week&&a.revision===b.revision&&a.visible===b.visible&&a.visibleUntil?.getTime()===b.visibleUntil.getTime();
export function createGridPublisher({store,rootName,request,now=()=>new Date()}){
 if(!id.test(store)||!/^projects\/[a-zA-Z0-9_-]+\/databases\/\(default\)\/documents$/.test(rootName)||typeof request!=='function')fail();
 const storePath='stores/'+store,paths=(w,r)=>({manifest:storePath+'/weeksV3/'+w,index:storePath+'/publicationIndex/'+w+'_'+r,base:storePath+'/weeksV3/'+w+'/versions/'+r});
 const get=path=>request('GET','/'+path);
 const commit=(writes)=>request('POST',':commit',{writes});
 const write=(path,data,{exists=false,stamp=false,mask}={})=>commit([{update:{name:rootName+'/'+path,fields:fields(data)},currentDocument:{exists},...(mask?{updateMask:{fieldPaths:mask}}:{}),...(stamp?{updateTransforms:[{fieldPath:'updatedAt',setToServerValue:'REQUEST_TIME'}]}:{})}]);
 const remove=path=>commit([{delete:rootName+'/'+path,currentDocument:{exists:true}}]);
 function validateMarker(m,w,r){
  if(!only(m,['week','revision','schema','expiresAt','cleaned','purging'])||m.week!==w||m.revision!==r||m.schema!==GRID_SCHEMA||
   typeof m.cleaned!=='boolean'||typeof m.purging!=='boolean'||m.expiresAt?.getTime()!==weekEnds(w).getTime())fail();
 }
 function validateManifest(m,w){
  if(!only(m,['week','revision','schema','visible','visibleUntil','updatedAt'])||m.week!==w||m.schema!==GRID_SCHEMA||
   !Number.isSafeInteger(m.revision)||m.revision<1||typeof m.visible!=='boolean'||m.visibleUntil?.getTime()!==weekEnds(w).getTime()||!(m.updatedAt instanceof Date))fail();
 }
 async function publish(j){
  // Validate the entire logical payload before the first authenticated call.
  if(!only(j,['week','revision','schema','visible','days','viewerStore','visibleUntil'])||j.viewerStore!==store||
    !allowedWeeks(now()).includes(j.week)||j.visibleUntil?.getTime()!==weekEnds(j.week).getTime())fail();
  const parts=makeParts(j),q=paths(j.week,j.revision),m={week:j.week,revision:j.revision,schema:GRID_SCHEMA,visible:j.visible,visibleUntil:j.visibleUntil};
  const mr=await get(q.manifest);
  if(mr.status===200){
   const old=doc(mr,rootName+'/'+q.manifest);validateManifest(old,j.week);
   if(old.revision>j.revision)fail();
   if(old.revision===j.revision){
    if(!manifestEqual(old,m))fail();
    // Do not report a mismatching same-revision payload as successful.
    if(j.visible)for(const part of parts){const path=q.base+'/parts/'+part.part;if(!sameGridPart(doc(await get(path),rootName+'/'+path),part))fail();}
    return 'unchanged';
   }
  }else if(mr.status!==404)fail();
  if(j.visible){
   const marker={week:j.week,revision:j.revision,schema:GRID_SCHEMA,expiresAt:j.visibleUntil,cleaned:false,purging:false};
   const ir=await get(q.index);
   if(ir.status===404)ok(await write(q.index,marker));
   else{const old=doc(ir,rootName+'/'+q.index);validateMarker(old,j.week,j.revision);if(old.cleaned||old.purging)fail();}
   for(const part of parts){
    const path=q.base+'/parts/'+part.part,pr=await get(path);
    if(pr.status===404)ok(await write(path,part));
    else if(!sameGridPart(doc(pr,rootName+'/'+path),part))fail();
   }
   for(let g=0;g<4;g++){
    const path=q.base+'/checks/'+g,cr=await get(path),check={revision:j.revision,schema:GRID_SCHEMA};
    if(cr.status===404)ok(await write(path,check));
    else{const old=doc(cr,rootName+'/'+path);if(!only(old,['revision','schema'])||old.revision!==check.revision||old.schema!==check.schema)fail();}
   }
  }
  if(!allowedWeeks(now()).includes(j.week)||j.visibleUntil<=now())fail();
  ok(await write(q.manifest,m,{exists:mr.status===200,stamp:true}));
  return 'published';
 }
 async function cleanup(s){
  if(s!==store)fail();
  let cleaned=0,pending=0,cursor=null,pages=0;
  do{
   if(++pages>20)return {cleaned,pending:pending+1}; // bounded maintenance per retry
   const q={from:[{collectionId:'publicationIndex'}],where:{fieldFilter:{field:{fieldPath:'cleaned'},op:'EQUAL',value:{booleanValue:false}}},orderBy:[{field:{fieldPath:'__name__'},direction:'ASCENDING'}],limit:100,...(cursor?{startAt:{values:[{referenceValue:cursor}],before:false}}:{})};
   const list=await request('POST','/'+storePath+':runQuery',{structuredQuery:q});
   if(list.status!==200||!Array.isArray(list.data))return {cleaned,pending:pending+1};
   const docs=list.data.filter(x=>x.document).map(x=>x.document);
   for(const d of docs){
    try{
     const prefix=rootName+'/'+storePath+'/publicationIndex/',i=decodeFields(d.fields);
     if(!d.name?.startsWith(prefix)||!/^\d{4}-\d{2}-\d{2}_\d+$/.test(d.name.slice(prefix.length))||
       d.name!==prefix+i.week+'_'+i.revision||!Number.isSafeInteger(i.revision)||i.revision<1)fail();
     validateMarker(i,i.week,i.revision);if(i.cleaned)fail();
     const x=paths(i.week,i.revision),mr=await get(x.manifest);
     if(mr.status===200)validateManifest(doc(mr,rootName+'/'+x.manifest),i.week);else if(mr.status!==404)fail();
     const current=mr.status===200?doc(mr,rootName+'/'+x.manifest):null;
     if(!(current&&current.revision>i.revision)&&i.expiresAt>now())continue;
     if(!i.purging)ok(await write(x.index,{purging:true},{exists:true,mask:['purging']}));
     for(const loc of [...Array.from({length:28},(_,j)=>'/parts/'+Math.floor(j/4)+'-'+j%4),...Array.from({length:4},(_,g)=>'/checks/'+g)]){
      const path=x.base+loc,r=await get(path);if(r.status===200)ok(await remove(path));else if(r.status!==404)fail();
     }
     ok(await write(x.index,{cleaned:true},{exists:true,mask:['cleaned']}));cleaned++;
    }catch{pending++;}
   }
   cursor=docs.length===100?docs.at(-1).name:null;
  }while(cursor);
  return {cleaned,pending};
 }
 return Object.freeze({publish,cleanup});
}
