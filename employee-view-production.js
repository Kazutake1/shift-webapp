import {createViewerCoordinatorV3} from './employee-view-coordinator.js';
import {projectAcceptedWeek} from './employee-view-projection.js';
import {allowedWeeks,weekEnds} from './employee-view-week.js';
import {createGridPublisher} from './employee-view-sender.js';
import {openPilotPublisherSession,pilotCode} from './employee-view-connection.js';
const fixedRoot='projects/shift-viewer-jp-8ee046/databases/(default)/documents';
const id=/^[a-zA-Z0-9_-]{1,128}$/;
function productionPlan(event,mappings,now){
 const [m]=mappings;
 if(mappings.length!==1||m.owner!==event.owner||m.viewerStore!==pilotCode||
   !Array.isArray(event.payload?.stores)||!event.payload.stores.some(s=>s.id===m.sourceStore))throw Error('公開対象店舗を確認できません。');
 return allowedWeeks(now).map(week=>({...projectAcceptedWeek(event,m.sourceStore,week),viewerStore:m.viewerStore,visibleUntil:weekEnds(week)}));
}
// Disabled release cannot create a session, read source data or contact Firebase.
// Future activation requires explicit source-owner/store binding in the release
// config and a successful normal publisher login; no automatic/self-issued role.
export function createProductionEmployeeView({config,cloud,getSelectedStore,storage,report=()=>{},now=()=>new Date(),fetchImpl=globalThis.fetch,schedule=queueMicrotask}={}){
 if(config?.enabled!==true)return Object.freeze({enabled:false,connected:()=>false,onAcceptedSchedule:null,onStatus:()=>{},disconnect:()=>{},retry:async()=> 'disabled',connect:async()=>{throw Error('連携はOFFです。')}});
 if(config.mode!=='production'||!Array.isArray(config.mappings)||config.mappings.length!==1)throw Error('公開対象店舗を確認できません。');
 const source=config.mappings[0];
 if(source?.viewerStore!==pilotCode||!id.test(source.owner||'')||!id.test(source.sourceStore||''))throw Error('公開対象店舗を確認できません。');
 const m=Object.freeze({owner:source.owner,sourceStore:source.sourceStore,viewerStore:pilotCode});
 let session=null,coordinator=null,gen=0,queued=false,running=false,again=false,paused=false;
 const identity=()=>cloud.getPublicationOwner()===m.owner&&getSelectedStore()===m.sourceStore&&cloud.getStatus().signedIn===true&&cloud.getStatus().enabled===true&&cloud.getStatus().reauthRequired!==true;
 const stable=()=>{const s=cloud.getStatus();return identity()&&s.unsynced===false&&s.conflicted===false&&s.pendingSaves===0&&!s.syncMetaWriteFailed&&!s.sessionStorageWriteFailed;};
 const alive=g=>gen===g&&session?.available()===true&&stable();
 function disconnect(){gen++;session?.close();session=null;coordinator=null;queued=false;again=false;paused=false;}
 function onStatus(){
  if(!session)return;
  if(!identity()||!session.available()){disconnect();return;}
  if(!stable()){if(!paused){paused=true;session.pause();}return;}
  if(paused){paused=false;queue();return;}
  const s=coordinator?.status();if(s?.pending||s?.maintenancePending)queue();
 }
 function queue(){
  if(!session||!stable())return;
  if(running){again=true;return;}if(queued)return;queued=true;const g=gen;
  schedule(async()=>{if(g!==gen)return;queued=false;await retry();});
 }
 async function retry(){
  if(!session||!stable())return 'pending';
  if(running){again=true;return 'pending';}const g=gen,c=coordinator;
  if(!c||!alive(g))return 'pending';
  running=true;
  try{return await c.retry();}
  finally{running=false;if(!session?.available())disconnect();if(again){again=false;queue();}}
 }
 async function connect({password,signal}={}){
  if(running)throw Error('送信処理の終了を待ってください。');
  disconnect();const g=gen;if(!stable())throw Error('対象店舗の同期状態を確認してください。');
  const auth=await openPilotPublisherSession({password,signal,fetchImpl,now:()=>now().getTime(),ready:()=>gen===g&&stable()});
  if(gen!==g||!stable()||signal?.aborted){auth.close();throw Error('接続確認が中断されました。');}
  session=auth;
  try{
   const publisher=createGridPublisher({store:pilotCode,rootName:fixedRoot,request:(...args)=>{if(!alive(g))throw Error('送信を停止しました。');return auth.request(...args);},now});
   coordinator=createViewerCoordinatorV3({storage,storageKey:'shift-viewer-production-pending-v1',owner:m.owner,mappings:[m],plan:productionPlan,now,
    readAccepted:async()=>{if(!alive(g))return null;const r=await cloud.getAcceptedScheduleForPublication();return alive(g)&&r?.owner===m.owner?r:null;},
    publish:async job=>{if(!alive(g))throw Error('送信を停止しました。');return publisher.publish(job);},
    cleanup:async store=>{if(!alive(g))throw Error('整理を停止しました。');return publisher.cleanup(store);},
    report:(kind,data)=>{if(gen===g)report(kind,typeof data==='number'?undefined:data);}
   });
  }catch{disconnect();throw Error('閲覧用連携の設定を確認してください。');}
  queue();return true;
 }
 return Object.freeze({enabled:true,connect,disconnect,retry,onStatus,
  connected:()=>session?.available()===true&&identity(),
  onAcceptedSchedule:e=>{if(session&&identity()&&coordinator?.accepted(e))queue();}});
}
