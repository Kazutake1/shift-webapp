export const GRID_SCHEMA='row-grid-v1';
const fail=()=>{throw Error('週間シフトの表示形式が不正です');};
const only=(x,keys)=>x&&typeof x==='object'&&!Array.isArray(x)&&Object.keys(x).length===keys.length&&keys.every(k=>Object.hasOwn(x,k));
const bounded=(x,max,min=0)=>typeof x==='string'&&x.length>=min&&x.length<=max&&!/[\x00-\x1f\x7f]/.test(x);
const kindFor=row=>row===3?'予備':row===4?'研修':'勤務';
export function validateRow(r,expectedRow){
 if(!only(r,['slot','row','kind','name','start','end'])||!Number.isInteger(r.row)||r.row<1||r.row>4||r.row!==expectedRow||r.kind!==kindFor(r.row)||!Number.isInteger(r.slot)||r.slot<0||r.slot>4||!bounded(r.name,20,1)||r.name.trim()!==r.name||!Number.isInteger(r.start)||!Number.isInteger(r.end)||r.start<360||r.end>1800||r.start>=r.end)fail();
 return r;
}
export function validateFixed(fixedSlots){
 if(!Array.isArray(fixedSlots)||fixedSlots.length!==5||!Array.from(fixedSlots).every(x=>bounded(x,64)))fail();
 return fixedSlots;
}
function validateCell(cell){
 if(cell===null)return;
 if(!only(cell,['name','start','end'])||!bounded(cell.name,20,1)||cell.name.trim()!==cell.name||
    !Number.isInteger(cell.start)||!Number.isInteger(cell.end)||cell.start<360||cell.end>1800||cell.start>=cell.end)fail();
}
export function validatePart(p,id,revision){
 const match=/^([0-6])-([0-3])$/.exec(id),index=match&&Number(match[2]);
 if(!match||!Number.isSafeInteger(revision)||revision<1||!only(p,index===0?['part','revision','schema','cells','fixedSlots']:['part','revision','schema','cells'])||p.part!==id||p.revision!==revision||p.schema!==GRID_SCHEMA||!Array.isArray(p.cells)||p.cells.length!==5)fail();
 for(const cell of p.cells)validateCell(cell);
 if(index===0)validateFixed(p.fixedSlots);
 return p;
}
export function makeParts(job){
 if(job.schema!==GRID_SCHEMA||!Number.isSafeInteger(job.revision)||job.revision<1||typeof job.visible!=='boolean'||!Array.isArray(job.days)||job.days.length!==(job.visible?7:0))fail();
 return Array.from(job.days).flatMap((day,i)=>{
  if(!only(day,['day','rows','fixedSlots'])||day.day!==String(i)||!Array.isArray(day.rows)||day.rows.length>20)fail();
  validateFixed(day.fixedSlots);
  const seen=new Set();
  for(const r of day.rows){
   validateRow(r,r?.row);
   const k=r.row+':'+r.slot;
   if(seen.has(k))fail();seen.add(k);
  }
  return Array.from({length:4},(_,index)=>{
   const id=i+'-'+index;
   const cells=Array(5).fill(null);
   for(const r of day.rows.filter(r=>r.row===index+1))cells[r.slot]={name:r.name,start:r.start,end:r.end};
   return validatePart({part:id,revision:job.revision,schema:GRID_SCHEMA,cells,...(index===0?{fixedSlots:[...day.fixedSlots]}:{})},id,job.revision);
  });
 });
}
export function reconstructDays(parts,revision){
 if(!Array.isArray(parts)||parts.length!==28)fail();
 return Array.from({length:7},(_,i)=>{
  const group=Array.from(parts.slice(i*4,i*4+4)).map((p,j)=>validatePart(p,i+'-'+j,revision));
  return {day:String(i),fixedSlots:[...group[0].fixedSlots],rows:group.flatMap((p,index)=>p.cells.flatMap((cell,slot)=>cell===null?[]:[{...cell,row:index+1,slot,kind:kindFor(index+1)}]))};
 });
}
export function sameGridPart(a,b){
 try{validatePart(a,b.part,b.revision);validatePart(b,b.part,b.revision)}catch{return false}
 const cellKey=c=>c===null?null:[c.name,c.start,c.end];
 return JSON.stringify(a.cells.map(cellKey))===JSON.stringify(b.cells.map(cellKey))&&JSON.stringify(a.fixedSlots)===JSON.stringify(b.fixedSlots);
}
