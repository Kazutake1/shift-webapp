import {createViewerCoordinatorV3} from './employee-view-coordinator.js';
// This integration candidate has no real Firebase configuration and is restricted to
// a single fictional owner. A production owner/store mapping is a separate approval.
export function createEmployeeViewBridge({config,cloud,storage,adapter,report=()=>{},now=()=>new Date(),schedule=queueMicrotask}){
 if(!config?.enabled)return {enabled:false,onAcceptedSchedule:null,onStatus:()=>{},retry:async()=> 'disabled',disconnect:()=>{}};
 if(config.mode!=='fixture'||config.owner!=='test-owner-only'||adapter?.mode!=='fixture'||!config.mappings?.length||
  config.mappings.some(m=>m.owner!==config.owner||!/^src-[ab]$/.test(m.sourceStore)||!/^demo-[ab]$/.test(m.viewerStore)))throw Error('独立検証のみ');
 let alive=true,queued=false,running=false,again=false;
 const ready=()=>{const s=cloud.getStatus();return alive&&s.signedIn&&s.enabled&&!s.reauthRequired&&!s.unsynced&&!s.conflicted&&s.pendingSaves===0;};
 const coordinator=createViewerCoordinatorV3({
  owner:config.owner,mappings:config.mappings,storage,now,
  readAccepted:async()=>{if(!ready())return null;const r=await cloud.getAcceptedScheduleForPublication();return ready()&&r?.owner===config.owner?r:null;},
  publish:async job=>{if(!ready())throw Error('同期状態が変化しました');return adapter.publish(job);},
  cleanup:async store=>{if(!ready())throw Error('同期状態が変化しました');return adapter.cleanup(store);},
  report:(kind,data)=>{if(alive)report(kind,data);}
 });
 function queue(){
  if(!alive)return;
  if(running){again=true;return;}
  if(queued)return;
  queued=true;schedule(async()=>{queued=false;if(!ready())return;await retry();});
 }
 async function retry(){
  if(!ready())return 'pending';
  if(running){again=true;return 'pending';}
  running=true;
  try{return await coordinator.retry();}finally{running=false;if(again){again=false;queue();}}
 }
 return {
  enabled:true,
  onAcceptedSchedule:event=>{if(alive&&coordinator.accepted(event))queue();},
  onStatus:()=>{if(ready()&&(coordinator.status().pending||coordinator.status().maintenancePending))queue();},
  retry,
  disconnect:()=>{alive=false;again=false;},
  status:()=>({enabled:alive,...coordinator.status()})
 };
}
