// Attachment text in search (user request 2026-11-18). Text of chat/mail attachments (PDF, DOCX, XLSX, PPTX, md, txt,
// html, json…) is extracted in a separate Python process (tools/extract_text.py, pypdf) so the server never blocks,
// shared by content, with an independent search entry for each attachment.
import {spawn} from 'node:child_process';
import {createHash} from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {bodyHash} from './lib/attachment-storage.mjs';
import {words,indexTerms} from './lib/lexical.mjs';
const SCRIPT=path.join(path.dirname(fileURLToPath(import.meta.url)),'tools','extract_text.py');
const SKIP=/\.(zip|7z|rar|exe|dll)$/i,MAX_BYTES=512*1024*1024,BATCH=10;
const SLOW=/\.(mp3|wav|ogg|m4a|aac|opus|flac|wma|mp4|mov|mkv|avi|m4v|webm)$/i;
const PROFILE_OPTIONS=['BRAIN_OCR_LANG','BRAIN_TESSDATA','BRAIN_WHISPER_MODEL','BRAIN_WHISPER_LANGUAGE','BRAIN_VIDEO_OCR_SECONDS'];
const FORMAT_ALIASES={'.jpeg':'.jpg','.tif':'.tiff','.htm':'.html','.docm':'.docx','.xlsm':'.xlsx','.pptm':'.pptx'};

function extractionProfile(name){
 const extension=path.extname(name||'').toLowerCase();
 return bodyHash(JSON.stringify([1,FORMAT_ALIASES[extension]??extension,...PROFILE_OPTIONS.map(option=>process.env[option]||'')]));
}

function sameFile(previous,current){
 return previous.dev===current.dev&&previous.ino===current.ino&&previous.size===current.size&&
  previous.mtimeMs===current.mtimeMs&&previous.ctimeMs===current.ctimeMs;
}

async function fileIdentity(item){
 if(/^[a-f0-9]{64}$/.test(item.sha256||''))return {file_hash:item.sha256};
 if(!item.path)return {};
 try{
  const before=await fs.promises.stat(item.path);
  if(!before.isFile()||before.size>MAX_BYTES)return {};
  const digest=createHash('sha256');
  for await(const bytes of fs.createReadStream(item.path))digest.update(bytes);
  if(!sameFile(before,await fs.promises.stat(item.path)))return {};
  return {file_hash:digest.digest('hex'),file_stat:before};
 }catch(error){if(['ENOENT','EACCES','EPERM'].includes(error.code))return {};throw error;}
}

export class AttachmentIndex{
 constructor(store,{python=(process.env.BRAIN_PYTHON||(process.platform==='win32'?'python':'python3')),runner=null}={}){
  this.store=store;this.python=python;this.runner=runner;this.running=null;
  this.inFlight=new Map();
  this.batchEntries=new WeakMap();
  this.findExtraction=store.db.prepare(`SELECT t.kind,b.text,t.retain_original FROM asset_text t
   JOIN asset_text_bodies b ON b.hash=t.body_hash
   WHERE t.file_hash=? AND t.extraction_profile=? AND t.error IS NULL AND t.body_hash IS NOT NULL LIMIT 1`);
 }
 pending(){return this.store.db.prepare('SELECT a.id,a.source_id,a.path,a.name,a.bytes FROM assets a LEFT JOIN asset_text t ON t.asset_id=a.id WHERE t.asset_id IS NULL AND a.path IS NOT NULL AND a.source_id IS NOT NULL').all().filter(a=>!SKIP.test(a.name||'')&&(a.bytes||0)<=MAX_BYTES&&fs.existsSync(a.path));}
 status(){const r=this.store.db.prepare("SELECT count(*) n,sum(chars>0) texts,coalesce(sum(chars),0) chars FROM asset_text").get();return {checked:r.n,with_text:r.texts||0,chars:r.chars,pending:this.pending().length,running:Boolean(this.running)};}
 async extract(items){
  const identities=await Promise.all(items.map(fileIdentity));
  const entries=new Set(),pending=[];
  this.batchEntries.set(items,entries);
  const rows=items.map((item,position)=>{
   const identity=identities[position],profile=extractionProfile(item.name);
   const result=row=>row&&{...row,...identity,id:item.id,extraction_profile:profile};
   if(!identity.file_hash){
    const task=Promise.withResolvers();
    pending.push({item,task});
    return task.promise.then(result);
   }
   const key=identity.file_hash+':'+profile;
   let entry=this.inFlight.get(key);
   if(!entry){
    const saved=this.findExtraction.get(identity.file_hash,profile);
    if(saved)return Promise.resolve(result(saved));
    const task=Promise.withResolvers();
    entry={key,task,users:0};
    this.inFlight.set(key,entry);
    pending.push({item,task});
   }
   if(!entries.has(entry)){entries.add(entry);entry.users++;}
   return entry.task.promise.then(result);
  });
  if(pending.length){
   this.runExtractor(pending.map(({item})=>item)).then(output=>{
    const byId=new Map(output.map(row=>[row.id,row]));
    for(const {item,task} of pending)task.resolve(byId.get(item.id));
   }).catch(error=>{for(const {task} of pending)task.reject(error);});
  }
  return (await Promise.all(rows)).filter(Boolean);
 }
 release(items){
  for(const entry of this.batchEntries.get(items)??[]){
   if(!--entry.users)this.inFlight.delete(entry.key);
  }
  this.batchEntries.delete(items);
 }
 runExtractor(items){if(this.runner)return Promise.resolve().then(()=>this.runner(items));return new Promise((resolve,reject)=>{const child=spawn(this.python,['-I',SCRIPT],{cwd:path.dirname(SCRIPT),windowsHide:true});let out='',err='';const timer=setTimeout(()=>child.kill(),(items.some(item=>SLOW.test(item.name))?90:15)*60*1000);
  child.stdout.setEncoding('utf8');child.stdout.on('data',d=>out+=d);child.stderr.on('data',d=>err+=d);child.on('error',e=>{clearTimeout(timer);reject(e);});
  child.on('close',code=>{clearTimeout(timer);const rows=out.split('\n').filter(Boolean).map(l=>{try{return JSON.parse(l);}catch{return null;}}).filter(Boolean);if(!rows.length&&code)reject(Error('Извлечение текста не удалось: '+err.slice(0,300)));else resolve(rows);});
  child.stdin.end(JSON.stringify(items.map(({id,path,name})=>({id,path,name}))));});}
 save(asset,row){const text=String(row?.text||''),now=new Date().toISOString(),db=this.store.db;
  if(row?.file_stat){
   try{if(!sameFile(row.file_stat,fs.statSync(asset.path)))return false;}
   catch(error){if(error.code==='ENOENT')return false;throw error;}
  }
  return this.store.transaction(()=>{if(!db.prepare('SELECT 1 FROM assets WHERE id=? AND source_id=?').get(asset.id,asset.source_id))return false;
   if(asset.textOnly){
    if(!text.trim()&&!asset.retainedPath)return false;
    const state=asset.retainedPath?'text-with-original':'text-only';
    const updated=db.prepare("UPDATE assets SET path=?,state=?,metadata=json_remove(json_set(metadata,'$.sha256',?,'$.storage',?),'$.failed_sha256','$.inline_text') WHERE id=? AND state='missing' AND path IS NULL")
      .run(asset.retainedPath??null,state,asset.sha256,asset.retainedPath?'canonical-assets':'text-only',asset.id);
    if(!updated.changes)return false;
   }
   const digest=text?bodyHash(text):null;
   if(digest)db.prepare('INSERT OR IGNORE INTO asset_text_bodies VALUES(?,?)').run(digest,text);
   db.prepare(`INSERT INTO asset_text(asset_id,source_id,kind,chars,text,error,extracted_at,body_hash,file_hash,extraction_profile,retain_original)
    VALUES(?,?,?,?,'',?,?,?,?,?,?) ON CONFLICT(asset_id) DO UPDATE SET kind=excluded.kind,chars=excluded.chars,
    text='',error=excluded.error,extracted_at=excluded.extracted_at,body_hash=excluded.body_hash,file_hash=excluded.file_hash,
    extraction_profile=excluded.extraction_profile,retain_original=excluded.retain_original`)
    .run(asset.id,asset.source_id,row?.kind||null,text.length,row?.error||null,now,digest,row?.file_hash??null,row?.extraction_profile??null,Number(Boolean(row?.retain_original)));
   db.prepare('DELETE FROM asset_terms WHERE asset_id=?').run(asset.id);if(!text&&!asset.retainedPath)return;
   const tf=new Map();for(const w of words(asset.name||''))for(const t of indexTerms(w))tf.set(t,(tf.get(t)||0)+3);for(const w of words(text))for(const t of indexTerms(w))tf.set(t,(tf.get(t)||0)+1);
   const put=db.prepare('INSERT INTO asset_terms VALUES(?,?,?,?)');for(const [t,n]of tf)put.run(t,asset.source_id,asset.id,Math.min(n,40));return true;});}
 async run({limit=Infinity}={}){if(this.running)return this.running;this.running=(async()=>{let done=0,withText=0;try{
   const todo=this.pending().slice(0,limit),ordinary=todo.filter(x=>!SLOW.test(x.name)),slow=todo.find(x=>SLOW.test(x.name));
   const batches=[];for(let i=0;i<ordinary.length;i+=BATCH)batches.push(ordinary.slice(i,i+BATCH));if(slow)batches.push([slow]);
   for(const batch of batches){
    try{
     const rows=new Map((await this.extract(batch)).map(r=>[r.id,r]));
     for(const a of batch){const r=rows.get(a.id)||{error:'Нет ответа извлекателя'};this.save(a,r);done++;if(r.text)withText++;}
    }finally{this.release(batch);}
   }
   return {checked:done,with_text:withText};}finally{this.running=null;}})();return this.running;}
 // For agents: one bounded window of an attachment's text.
 read(assetId,{offset=0,limit=3000}={}){const r=this.store.db.prepare('SELECT t.asset_id id,t.source_id,t.kind,t.chars,coalesce(b.text,t.text) text,t.error,a.name,a.path FROM asset_text t JOIN assets a ON a.id=t.asset_id LEFT JOIN asset_text_bodies b ON b.hash=t.body_hash WHERE t.asset_id=?').get(assetId);if(!r)return null;const from=Math.max(0,Number(offset)||0),size=Math.min(6000,Math.max(500,Number(limit)||3000)),body=r.text.slice(from,from+size);return {id:r.id,source_id:r.source_id,name:r.name,kind:r.kind,total_chars:r.chars,offset:from,body,next_offset:from+body.length<r.chars?from+body.length:null,...(r.error?{extraction_warning:r.error.slice(0,400)}:{}),original_available:Boolean(r.path)};}
 list(sourceId){return this.store.db.prepare('SELECT a.id,a.name,a.state,t.kind,t.error,coalesce(t.chars,0) chars FROM assets a LEFT JOIN asset_text t ON t.asset_id=a.id WHERE a.source_id=? ORDER BY a.name').all(sourceId);}
}
