import {projectScheduleRoot} from './schedule-sync.js';
export const journalKey='shift-encrypted-sync-journal-v1';
const sorted=value=>Array.isArray(value)?value.map(sorted):value&&typeof value==='object'?Object.fromEntries(Object.keys(value).sort().map(k=>[k,sorted(value[k])])):value;
export const canonical=value=>JSON.stringify(sorted(value));
// Navigation state is device-local and does not create a sync change.
export function sharedCanonical(root){const projected=projectScheduleRoot(root);delete projected.activeStoreId;for(const store of projected.stores)delete store.current;return canonical(projected);}
export async function sharedDigest(root){const bytes=await crypto.subtle.digest('SHA-256',new TextEncoder().encode(sharedCanonical(root)));return Array.from(new Uint8Array(bytes),b=>b.toString(16).padStart(2,'0')).join('');}
const digest=v=>typeof v==='string'&&/^[0-9a-f]{64}$/.test(v);
const revision=v=>Number.isSafeInteger(v)&&v>=1;
export function validateJournal(v){if(!v||typeof v!=='object'||Array.isArray(v)||typeof v.owner!=='string'||!v.owner||v.owner.length>100||!revision(v.revision)||!digest(v.baseDigest)||!['clean','dirty','inflight','blocked'].includes(v.phase))throw Error('INVALID_SYNC_JOURNAL');const keys=['owner','revision','baseDigest','phase'];if(v.phase==='inflight'){keys.push('targetRevision','targetDigest');if(v.targetRevision!==v.revision+1||!digest(v.targetDigest))throw Error('INVALID_SYNC_JOURNAL');}if(Object.keys(v).sort().join('|')!==keys.sort().join('|'))throw Error('INVALID_SYNC_JOURNAL');return v;}
export function parseJournal(text){return text===null||text===undefined?null:validateJournal(JSON.parse(text));}
export function afterRootChange(oldRaw,nextRaw,journalText){const journal=parseJournal(journalText);if(!journal||journal.phase!=='clean')return journalText;if(sharedCanonical(JSON.parse(oldRaw))===sharedCanonical(JSON.parse(nextRaw)))return journalText;return JSON.stringify({...journal,phase:'dirty'});}
