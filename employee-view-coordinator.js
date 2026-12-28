import {createViewerCoordinator} from './employee-view-queue.js';
// Cleanup is separate from source save success. It always runs after an authoritative
// publication or already-current retry, including startup. Never persist shift rows.
export function createViewerCoordinatorV3({cleanup,report=()=>{},mappings,...options}){
 const core=createViewerCoordinator({...options,mappings,report});
 let busy=null,maintenancePending=false;
 function retry(){
  if(busy)return busy;
  busy=(async()=>{
   const result=await core.retry();
   if(result!=='published')return result;
   let cleaned=0,pending=0;
   for(const m of mappings){
    try{const r=await cleanup(m.viewerStore);cleaned+=r.cleaned;pending+=r.pending;}catch{pending++;}
   }
   maintenancePending=pending>0;
   report(pending?'cleanup-pending':'cleanup-complete',{cleaned,pending});
   return result;
  })().finally(()=>busy=null);
  return busy;
 }
 return {...core,retry,status:()=>({...core.status(),maintenanceBusy:!!busy,maintenancePending})};
}
