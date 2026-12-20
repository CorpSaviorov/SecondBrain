import fs from 'node:fs';
import path from 'node:path';
import {chatgptRecord} from '../formats.mjs';
import {sourceKey} from '../store.mjs';
import {importPolicy} from '../record-deletion.mjs';

const check=(condition,code)=>{if(!condition)throw Error(code);};
const validId=id=>typeof id==='string' && /^[a-zA-Z0-9_-]{1,160}$/.test(id);
const maxBytes=64*1024*1024;
function readJson(file,limit=maxBytes){
 const before=fs.lstatSync(file);
 check(before.isFile() && before.size<=limit,'file-size-or-type');
 const bytes=fs.readFileSync(file);
 const after=fs.lstatSync(file);
 check(before.ino===after.ino && before.mtimeMs===after.mtimeMs && before.size===bytes.length,'file-changing');
 return JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(bytes));
}
export function readThreads(file){
 const raw=readJson(file);
 const threads=Array.isArray(raw)?raw:[raw];
 check(threads.length && threads.every(t=>t && validId(t.conversation_id??t.id)
  && (!t.id || !t.conversation_id || t.id===t.conversation_id)),'unknown-thread-format');
 return threads;
}
function prepare(raw,account,name){
 check(validId(raw.conversation_id??raw.id) && (!raw.id || !raw.conversation_id || raw.id===raw.conversation_id),'invalid-id');
 check(!raw.page_info || (raw.page_info.has_previous_page===false && !raw.page_info.has_next_page),'incomplete-pages');
 check(!raw._secondbrain?.partial && !raw.partial && !raw.coverage?.partial,'incomplete-pages');
 check(!raw.mapping || raw.current_node,'missing-active-branch');
 let entries=raw.messages;
 if(raw.mapping){
  entries=[];
  const visited=new Set();
  for(let key=raw.current_node;key;key=raw.mapping[key].parent){
   check(Object.hasOwn(raw.mapping,key) && !visited.has(key),'broken-branch');
   visited.add(key);
   if(raw.mapping[key].message)entries.push(raw.mapping[key].message);
  }
 }
 check(Array.isArray(entries) && entries.every(m=>m && ['user','assistant','system','tool'].includes(m.author?.role||m.role)
  && (!m.status || m.status==='finished_successfully' || m.status==='completed')),'unsupported-message');
 const record=chatgptRecord(raw,{account});
 const messages=record.messages;
 check(messages.length && messages.some(m=>m.role==='user' && m.text.trim()),'empty-conversation');
 check(messages.every(m=>validId(m.id) && typeof m.text==='string' && (m.text.trim() || !['user','assistant'].includes(m.role)) &&
   (!m.time || Number.isFinite(Date.parse(m.time)))),'invalid-message');
 check(Number.isFinite(Date.parse(record.source_date)) && Date.parse(record.source_date)<=Date.now()+300000,'invalid-date');
 record.kind='dot';
 record.metadata.dot_name=name;
 record.coverage.dot_input='local-snapshot';
 return record;
}
const same=(a,b)=>a.id===b.id && a.role===b.role && a.text===b.text;
export function importDot(store,raw,{account,name,preview=false,incremental=false}){
 check(typeof account==='string' && account && typeof name==='string' && name.trim() && name.length<=100,'invalid-label');
 const record=prepare(raw,account,name);
 if(incremental)Object.assign(record.coverage,{dot_input:'dot-incremental',full_history_verified:false});
 const id=sourceKey('chatgpt',record.external_id,account);
 const run=()=>{
  const db=store.db;
  if(importPolicy(db,id))return 'protected';
  const old=db.prepare('SELECT s.kind,s.metadata,s.source_date,v.messages FROM sources s JOIN versions v ON v.source_id=s.id AND v.revision=s.revision WHERE s.id=?').get(id);
  if(old){
   if(Date.parse(old.source_date)>Date.parse(record.source_date))return 'stale';
   const previous=JSON.parse(old.messages);
   check(previous.every((m,i)=>record.messages[i] && same(m,record.messages[i])),'history-conflict');
   if(previous.length===record.messages.length){
    if(old.kind==='dot' && JSON.parse(old.metadata).dot_name===name)return 'unchanged';
    if(!preview)db.prepare("UPDATE sources SET kind='dot',metadata=json_set(metadata,'$.dot_name',?) WHERE id=?").run(name,id);
    return 'labelled';
   }
   check(Date.parse(old.source_date)<Date.parse(record.source_date),'date-conflict');
  }
  // Message IDs are only compared inside one ChatGPT account. Never merge by title or text.
  const collision=db.prepare(`SELECT 1 FROM sources s JOIN versions v ON v.source_id=s.id AND v.revision=s.revision
   JOIN json_each(v.messages) m WHERE s.provider='chatgpt' AND s.account=? AND s.id<>?
   AND json_extract(m.value,'$.id') IN (SELECT value FROM json_each(?)) LIMIT 1`)
   .get(account,id,JSON.stringify(record.messages.map(m=>m.id)));
  check(!collision,'overlap-with-another-chat');
  if(!preview)store.ingest(record,{transport:'dot-local-snapshot'});
  return old?'extended':'created';
 };
 return preview||store.db.isTransaction?run():store.transaction(run);
}
export function collectDots(store,connector,{preview=false,isEnabled=()=>true}={}){
 if(!connector.enabled || connector.provider!=='chatgpt' || !validId(connector.id) || store.filename===':memory:')return null;
 const root=path.join(path.dirname(store.filename),'dots',connector.id);
 const manifest=path.join(root,'selection.json');
 if(!fs.existsSync(manifest))return null;
 const report={changed:0,counts:{},errors:[]};
 const issue=(e,index)=>report.errors.push({scope:'dots',index,error:/^[a-z-]+$/.test(e.message)?e.message:'unreadable-snapshot'});
 try{
  check(!fs.lstatSync(path.dirname(root)).isSymbolicLink() && !fs.lstatSync(root).isSymbolicLink(),'linked-directory');
  const {account,threads}=readJson(manifest,65536);
  check(account===(connector.config.account||'personal'),'account-mismatch');
  check(Array.isArray(threads) && threads.length>0 && threads.length<=100 &&
   new Set(threads.map(t=>t.id)).size===threads.length,'invalid-selection');
  const groups=new Map();
  threads.forEach(({file,id,name},index)=>{
   check(validId(id) && typeof file==='string' && /^[a-z0-9_-][a-z0-9_.-]{0,150}\.json$/i.test(file),'invalid-selection');
   if(!groups.has(file))groups.set(file,[]);
   groups.get(file).push({index,id,name});
  });
  for(const [file,items] of groups){
   if(!isEnabled())break;
   let list;
   try{list=readThreads(path.join(root,file));}catch(e){issue(e,items[0].index);continue;}
   for(const {index,id,name} of items){
    if(!isEnabled())break;
    try{
     const found=list.filter(t=>(t.conversation_id??t.id)===id);
     check(found.length===1,'missing-or-ambiguous-thread');
     const state=importDot(store,found[0],{account,name,preview});
     report.counts[state]=(report.counts[state]||0)+1;
     if(['created','extended','labelled'].includes(state))report.changed++;
    }catch(e){issue(e,index);}
   }
  }
 }catch(e){issue(e,null);}
 return report;
}
