import {localEncoder,windows,dimensions,modelId,idleMs} from './semantic-encoder.mjs';

export const semanticContext=Symbol('local search');
const threshold=.35;
const topK=20;

function dot(a,b){
 let score=0;
 for(let j=0;j<dimensions;j++)score+=a[j]*b[j];
 return score;
}

export function semanticText(row){
 if(row.kind==='note'||row.kind==='email')return row.body.trim();
 return JSON.parse(row.messages).filter(m=>m.role==='user'||m.role==='assistant')
  .map(m=>String(m.text||'').trim()).filter(Boolean).join('\n');
}

// Persistent cache in the archive DB. Delete/replace triggers share the source transaction, including rollbacks.
// The revision join also protects readers when another connection changes the archive.
export class SemanticIndex{
 constructor(store,encoder){
  this.db=store.db;
  this.encoder=encoder;
  this.state='building';
  this.store=store;
  store.transaction(()=>{
   this.db.exec(`CREATE TABLE IF NOT EXISTS semantic_cache(
    id TEXT PRIMARY KEY,revision TEXT NOT NULL,model TEXT NOT NULL,
    head BLOB CHECK(length(head)=1536),tail BLOB CHECK(length(tail)=1536));
    CREATE TRIGGER IF NOT EXISTS semantic_drop AFTER DELETE ON sources
     BEGIN DELETE FROM semantic_cache WHERE id=OLD.id; END;
    CREATE TRIGGER IF NOT EXISTS semantic_change AFTER UPDATE OF revision ON sources
     WHEN OLD.revision<>NEW.revision BEGIN DELETE FROM semantic_cache WHERE id=OLD.id; END;`);
   this.db.prepare('DELETE FROM semantic_cache WHERE model<>?').run(modelId);
  });
  this.stats=this.db.prepare('SELECT count(*) processed,count(head) AS "indexed",count(tail) tails FROM semantic_cache WHERE model=?');
  this.hasVectors=this.db.prepare('SELECT 1 FROM semantic_cache WHERE model=? AND head IS NOT NULL LIMIT 1');
  this.cursor=0;
  this.changes=this.db.prepare('SELECT total_changes() AS local, data_version AS external FROM pragma_data_version');
  this.missing=this.db.prepare(`SELECT s.rowid AS cursor,s.id,s.revision,s.kind,v.body,v.messages
   FROM sources s JOIN versions v ON v.source_id=s.id AND v.revision=s.revision
   WHERE s.rowid>? AND NOT EXISTS(SELECT 1 FROM semantic_cache c WHERE c.id=s.id AND c.revision=s.revision AND c.model=?)
   ORDER BY s.rowid LIMIT 8`);
  this.write=this.db.prepare('INSERT OR REPLACE INTO semantic_cache SELECT id,revision,?,?,? FROM sources WHERE id=? AND revision=?');
  this.scan=this.db.prepare("SELECT c.id,c.head,c.tail,m.category FROM semantic_cache c JOIN sources s ON s.id=c.id AND s.revision=c.revision LEFT JOIN mail_categories m ON s.provider='email' AND m.source_id=c.id WHERE c.model=? AND c.head IS NOT NULL");
 }
 status(){
  const {processed,indexed,tails}=this.stats.get(modelId);
  return {state:this.state,model:modelId,worker_running:Boolean(this.encoder.running),idle_seconds:(this.encoder.idleMs??idleMs)/1000,processed,indexed,vector_bytes:(indexed+tails)*dimensions*4};
 }
 async batch(){
  if(this.state==='closed'||this.state==='unavailable')return false;
  const changes=this.changes.get();
  if(this.state==='ready'&&this.last.local===changes.local&&this.last.external===changes.external)return false;
  let rows=this.missing.all(this.cursor,modelId);
  if(!rows.length){
   // A previous row may have changed while the worker was encoding a later batch.
   this.cursor=0;
   this.db.exec('DELETE FROM semantic_cache WHERE NOT EXISTS(SELECT 1 FROM sources s WHERE s.id=semantic_cache.id AND s.revision=semantic_cache.revision)');
   rows=this.missing.all(0,modelId);
   if(!rows.length){this.state='ready';this.last=changes;return false;}
  }
  this.cursor=rows.at(-1).cursor;
  this.state='building';
  const inputs=[];
  const jobs=rows.map(row=>{
   const text=semanticText(row);
   const indices=text?windows(text).map(w=>inputs.push(w)-1):[];
   return {id:row.id,revision:row.revision,indices};
  });
  const vectors=inputs.length?await this.encoder.encode(inputs):[];
  if(this.state==='closed')return false;
  this.store.transaction(()=>{
   for(const {id,revision,indices} of jobs){
    const [head,tail]=indices.map(i=>vectors[i]);
    this.write.run(modelId,head?new Uint8Array(head.buffer,head.byteOffset,head.byteLength):null,
     tail?new Uint8Array(tail.buffer,tail.byteOffset,tail.byteLength):null,id,revision);
   }
  });
  return true;
 }
 start(){
  const step=async()=>{
   try{
    const more=await this.batch();
    if(this.state!=='closed'&&this.state!=='unavailable')this.timer=setTimeout(step,more?10:5000).unref();
   }catch{
    if(this.state!=='closed'){this.state='unavailable';this.encoder.close();}
   }
  };
  void step();
 }
 close(){
  if(this.state==='closed')return;
  clearTimeout(this.timer);this.state='closed';this.encoder.close();
 }
 matches(query,allowed,service,mode){
  const best=[];
  for(const row of this.scan.iterate(modelId)){
   if(row.category&&(service==='exclude'||(row.category==='code'&&service!=='only')))continue;
   if(!row.category&&service==='only')continue;
   if(!allowed(row.id))continue;
   const cosine=bytes=>dot(query,new Float32Array(bytes.buffer,bytes.byteOffset,dimensions));
   const head=cosine(row.head),tail=row.tail?cosine(row.tail):-Infinity;
   const similarity=Math.max(head,tail);
   if(similarity<threshold&&mode!=='hybrid')continue;
   const weight=similarity*(row.category ? .3 : 1);
   if(best.length===topK&&weight<best.at(-1).weight)continue;
   best.push({id:row.id,similarity,weight,rerankOnly:similarity<threshold,window:tail>head?'tail':'head'});
   best.sort((a,b)=>b.weight-a.weight||a.id.localeCompare(b.id));
   if(best.length>topK)best.pop();
  }
  return best;
 }
}

export function startSemanticIndex(store){
 const dir=process.env.BRAIN_SEMANTIC_DIR;
 if(!dir)return null;
 const encoder=localEncoder(dir);
 try{
  const index=new SemanticIndex(store,encoder);
  index.start();
  return index;
 }catch{
  encoder.close();
  return null;
 }
}

// Never accept a query vector or an index handle supplied over HTTP.
export async function prepareSearch(index,query,options){
 const {mode}=options;
 if(!['semantic','hybrid'].includes(mode))return options;
 if(typeof query!=='string'||query.length<2||query.length>512||!/\p{L}|\p{N}/u.test(query))throw Error('Invalid search query');
 const fallback=reason=>({...options,mode:'question',[semanticContext]:{requested:mode,reason}});
 if(query.includes('"')||query.includes(' || '))return fallback('literal');
 if(!index||index.state==='closed'||index.state==='unavailable')return fallback('unavailable');
 if(!index.hasVectors.get(modelId))return fallback(index.state==='ready'?'empty':'building');
 try{
  const [vector]=await index.encoder.encode([query]);
  return {...options,mode:'question',[semanticContext]:{requested:mode,index,vector}};
 }catch{return fallback('unavailable');}
}

// Reciprocal rank fusion, 1-based, equal channel weights. Never compare BM25 and cosine directly.
export function fuse(lexical,dense,mode){
 const scores=new Map();
 if(mode==='hybrid')lexical.slice(0,topK).forEach(({d},i)=>scores.set(d.id,1/(i+1)));
 dense.forEach(({id,weight},i)=>scores.set(id,mode==='semantic'?weight:(scores.get(id)||0)+1/(i+1)));
 return scores;
}
