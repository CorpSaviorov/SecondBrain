import {DatabaseSync} from 'node:sqlite';
import {pathToFileURL} from 'node:url';
import fs from 'node:fs';

import {importDot} from '../connectors/dots.mjs';
import {sourceKey,BrainStore,DEFAULT_DB} from '../store.mjs';

const requireTrue=(ok,code)=>{if(!ok)throw Error(code)};
const valid=id=>/^Sentinel_[0-9a-f]{32}$/.test(id);
export function cursor(db,thread,name='Dot'){
 requireTrue(typeof thread==='string' && /^[a-f0-9]{32}$/.test(thread),'bad-thread');
 const c=db.prepare("SELECT enabled,config FROM source_connectors WHERE id='chatgpt' AND provider='chatgpt'").get();
 requireTrue(c?.enabled,'connector-disabled');
 const account=JSON.parse(c.config).account||'personal';
 const id=sourceKey('chatgpt',thread,account);
 requireTrue(!db.prepare('SELECT id FROM forgotten_records WHERE id=? UNION SELECT id FROM record_redactions WHERE id=?').get(id,id),'protected');
 const old=db.prepare('SELECT s.kind,s.metadata,s.source_date,v.messages FROM sources s JOIN versions v ON v.source_id=s.id AND v.revision=s.revision WHERE s.id=?').get(id);
 requireTrue(!old || (old.kind==='dot' && JSON.parse(old.metadata).dot_name===name),'different-source');
 const prior=old?JSON.parse(old.messages):[];
 return {prior,old,account,after:prior.at(-1)?.id??null};
}
export function appendDot(store,packet,{preview=false,name='Dot'}={}){
 const {thread,messages,after}=packet;
 requireTrue(typeof thread==='string' && /^[a-f0-9]{32}$/.test(thread),'bad-thread');
 requireTrue(Array.isArray(messages) && messages.length>0 && messages.length<=100,'bad-batch');
 requireTrue(new Set(messages.map(m=>m.id)).size===messages.length,'duplicate-message');
 for(const m of messages){
  requireTrue(typeof m.id==='string' && valid(m.id) && ['user','assistant'].includes(m.role) &&
   typeof m.text==='string' && m.text.trim() && typeof m.time==='string' &&
   /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(\.\d{1,6})?(Z|\+00:00)$/.test(m.time) &&
   Number.isFinite(Date.parse(m.time)) && Date.parse(m.time)<=Date.now()+300000,'bad-message');
 }
 const run=()=>{
  const {prior,old,account}=cursor(store.db,thread,name);
  let i=after==null?0:prior.findIndex(m=>m.id===after)+1;
  requireTrue(after==null||i>0,'missing-cursor');
  const merged=prior.slice();
  for(const {id,role,text,time} of messages){
   if(i<prior.length){
    const p=prior[i];
    requireTrue(p.id===id && p.role===role && p.text===text && p.time===time,'history-conflict');
   }else{
    requireTrue(!prior.some(m=>m.id===id),'out-of-order');
    merged.push({id,role,text,time});
   }
   i++;
  }
  const last=merged.at(-1);
  const updated=new Date(Math.max(...messages.map(m=>Date.parse(m.time)),old?Date.parse(old.source_date)+Number(merged.length>prior.length):0)).toISOString();
  const state=importDot(store,{conversation_id:thread,title:name+' · Dots',messages:merged,update_time:updated},{account,name,preview,incremental:true});
  requireTrue(['created','extended','unchanged'].includes(state),'not-saved');
  return {state,preview,added:merged.length-prior.length,total:merged.length,after:last.id};
 };
 return preview?run():store.transaction(run);
}
if(process.argv[1] && import.meta.url===pathToFileURL(process.argv[1]).href){
 let s;
 try{
  const mode=process.argv[2];
  requireTrue(['check','save','test','cursor'].includes(mode),'choose-mode');
  let input='';
  process.stdin.setEncoding('utf8');
  if(mode!=='cursor')for await(const part of process.stdin){input+=part;requireTrue(input.length<2000000,'batch-too-large')}
  const packet=mode==='cursor'?null:JSON.parse(input.replace(/^\uFEFF/,''));
  const filename=process.env.BRAIN_DB||DEFAULT_DB;
  const name=process.env.BRAIN_DOT_NAME||'Dot';
  if(mode!=='test')requireTrue(fs.existsSync(filename),'database-not-found');
  if(mode==='test'){
   s=new BrainStore(':memory:');
   s.db.exec("CREATE TABLE source_connectors(id,provider,enabled,config);INSERT INTO source_connectors VALUES('chatgpt','chatgpt',1,'{}')");
   console.log(JSON.stringify({first:appendDot(s,packet),repeat:appendDot(s,packet),testOnly:true}));
  }else if(mode==='cursor'){
   const db=new DatabaseSync(filename,{readOnly:true});s={db};
   const {prior,after}=cursor(db,process.argv[3],name);
   console.log(JSON.stringify({after,total:prior.length}));
  }else{
   const db=new DatabaseSync(filename,{readOnly:true});
   s={db};
   const check=appendDot(s,packet,{preview:true,name});
   if(mode==='check')console.log(JSON.stringify(check));
   else{
    db.close();s=null;
    s=new BrainStore(filename);
    console.log(JSON.stringify(appendDot(s,packet,{name})));
   }
  }
 }catch(e){console.error(/^[a-z-]+$/.test(e.message)?e.message:'input-or-storage-error');process.exitCode=1}
 finally{s?.db.close()}
}
