import {DatabaseSync} from 'node:sqlite';
import {DEFAULT_DB} from '../store.mjs';
import {collectDots,readThreads,importDot} from '../connectors/dots.mjs';

const [mode,file,connectorId='chatgpt',snapshot,id,name]=process.argv.slice(2);
try{
 if(mode==='list' && file){
  for(const t of readThreads(file))console.log(JSON.stringify({id:t.conversation_id??t.id,title:t.title,updated:t.update_time}));
 }else if(mode==='preview'){
  const filename=file||process.env.BRAIN_DB||DEFAULT_DB;
  const db=new DatabaseSync(filename,{readOnly:true});
  try{
   const c=db.prepare("SELECT id,provider,enabled,config FROM source_connectors WHERE id=? AND provider='chatgpt'").get(connectorId);
   if(!c?.enabled)throw Error('disabled');
   c.config=JSON.parse(c.config);
   let report;
   if(snapshot){
    const matches=readThreads(snapshot).filter(t=>(t.conversation_id??t.id)===id);
    if(matches.length!==1)throw Error('selection');
    const state=importDot({filename,db},matches[0],{account:c.config.account||'personal',name,preview:true});
    report={preview:true,state};
   }else report=collectDots({filename,db},c,{preview:true});
   console.log(JSON.stringify(report??{status:'no-selection'},null,2));
   if(report?.errors?.length)process.exitCode=1;
  }finally{db.close();}
 }else{
  console.error('node tools/dots.mjs list <file.json> | preview [brain.sqlite] [connector-id] [file.json thread-id name]');
  process.exitCode=2;
 }
}catch(e){
 console.error(e.message==='disabled'?'ChatGPT connector missing or disabled':'Cannot read database or unsupported input file');
 process.exitCode=1;
}
