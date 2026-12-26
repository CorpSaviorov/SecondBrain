import {proposals} from './fact-extraction.mjs';
import {turns} from './dialogue-evidence.mjs';
import {calls} from './atlas-calls.mjs';
import {mask} from './secrets.mjs';
import {hash,extract,packets,task,verified} from './atlas-extract.mjs';
export class Index{
 constructor(store,provider){
  this.store=store;this.db=store.db;this.provider=provider;
  this.db.exec(`CREATE TABLE IF NOT EXISTS atlas_docs(id TEXT PRIMARY KEY,rev TEXT NOT NULL,digest TEXT,parts INTEGER,done INTEGER DEFAULT 0);
   CREATE TABLE IF NOT EXISTS atlas_cache(id TEXT,token TEXT,json TEXT,PRIMARY KEY(id,token));
   CREATE TABLE IF NOT EXISTS atlas_items(uid TEXT PRIMARY KEY,id TEXT,rev TEXT,json TEXT);
   CREATE INDEX IF NOT EXISTS atlas_by_doc ON atlas_items(id);
   CREATE TABLE IF NOT EXISTS atlas_flags(uid TEXT PRIMARY KEY,json TEXT);
   CREATE TABLE IF NOT EXISTS atlas_links(child TEXT PRIMARY KEY,parent TEXT,kind TEXT);
   CREATE TABLE IF NOT EXISTS atlas_settings(name TEXT PRIMARY KEY,value TEXT);
   CREATE TRIGGER IF NOT EXISTS atlas_clear AFTER DELETE ON sources BEGIN
    DELETE FROM atlas_cache WHERE id=OLD.id;
    DELETE FROM atlas_flags WHERE uid IN (SELECT uid FROM atlas_items WHERE id=OLD.id);
    DELETE FROM atlas_items WHERE id=OLD.id;DELETE FROM atlas_docs WHERE id=OLD.id; END;
   CREATE TRIGGER IF NOT EXISTS atlas_change AFTER UPDATE OF revision ON sources WHEN NEW.revision<>OLD.revision BEGIN
    DELETE FROM atlas_items WHERE id=OLD.id;DELETE FROM atlas_docs WHERE id=OLD.id; END;`);
  this.hasRegistry=!!this.db.prepare("SELECT name FROM sqlite_master WHERE name='fact_work'").get();
  this.write=this.db.prepare('INSERT OR IGNORE INTO atlas_items VALUES(?,?,?,?)');
  this.next=this.db.prepare(`SELECT s.id,s.kind,s.revision rev FROM sources s LEFT JOIN atlas_docs d ON s.id=d.id WHERE d.id IS NULL OR d.rev<>s.revision ORDER BY s.kind='chat' DESC,s.source_date DESC LIMIT 1`);
 }
 pref(name,value){
  if(value!==undefined)this.db.prepare('INSERT OR REPLACE INTO atlas_settings VALUES(?,?)').run(name,String(value));
  return this.db.prepare('SELECT value FROM atlas_settings WHERE name=?').get(name)?.value;
 }
 save(row,items){
  for(const i of items){
   const uid=i.origin==='brief'?hash('brief-v2',row.id,row.rev,i):i.origin==='dialogue'?hash(row.id,'dialogue',i.quote,i.context,i.offset):hash(row.id,i.type,i.quote,i.type==='promise'?'':i.subject,i.type==='promise'?'':i.field,i.value);
   this.write.run(uid,row.id,row.rev,JSON.stringify(i));
  }
 }
 step(){
  const row=this.next.get();if(!row)return false;
  const chat=row.kind==='chat';
  const data=this.db.prepare('SELECT '+(chat?'messages':'body')+' data FROM versions WHERE source_id=? AND revision=?').get(row.id,row.rev)?.data;
  const messages=chat&&data?JSON.parse(data):[];
  const {items,lines:raw}=extract(messages);
  if(row.kind==='note')items.push(...calls(data));
  if(chat){
   for(const f of proposals(this.store,{id:row.id,revision:row.rev},[...turns(messages)])){
    items.push({type:f.subject==='self'?'profile':'fact',subject:f.subject,field:f.field,value:f.value,quote:f.evidence.quote,time:f.evidence.time,role:'user',origin:'card'});
   }
  }
  const lines=[...new Map(raw.map(l=>[l.text,l])).values()];
  const previous=new Map(this.db.prepare('SELECT token,json FROM atlas_cache WHERE id=?').all(row.id).map(x=>[x.token,x.json]));
  const retained=new Map();
  for(const l of lines){
   const token=hash(l.text);
   if(previous.has(token)){
    retained.set(token,previous.get(token));
    for(const i of JSON.parse(previous.get(token)))items.push({...i,quote:l.text,time:l.time});
   }
  }
  const text=chat?messages.map(m=>[m.role,m.text?.trim()]).filter(m=>m[1]):data?.trim();
  const digest=text&&text.length&&(chat||text.length>100)?hash(row.kind,text):null;
  this.store.transaction(()=>{
   this.db.prepare('DELETE FROM atlas_cache WHERE id=?').run(row.id);
   for(const [token,json] of retained)this.db.prepare('INSERT INTO atlas_cache VALUES(?,?,?)').run(row.id,token,json);
   this.db.prepare('INSERT OR REPLACE INTO atlas_docs(id,rev,digest,parts) VALUES(?,?,?,?)').run(row.id,row.rev,digest,packets(lines.filter(l=>!retained.has(hash(l.text)))).length);
   this.save(row,items);
  });return true;
 }
 status(){
  const d=this.db.prepare(`SELECT count(*) AS [indexed],(SELECT count(*) FROM sources) total,coalesce(sum(parts),0) parts,coalesce(sum(done),0) done,
   (SELECT count(*) FROM atlas_items) items,coalesce(sum(CASE WHEN parts>done AND NOT EXISTS(SELECT 1 FROM cards c WHERE c.source_id=atlas_docs.id AND c.revision=atlas_docs.rev AND (card_key='full' OR card_key LIKE 'part:%')) THEN parts-done ELSE 0 END),0) waiting FROM atlas_docs`).get();
  const eligible=d.parts-d.waiting;
  return {...d,eligible,enabled:this.pref('archive')==='on',working:!!this.active,error:this.error||'',retry:this.coolUntil||0};
 }
 async advance(){
  if(this.active||this.closed||this.pref('archive')!=='on'||this.coolUntil>Date.now())return;
  const row=this.db.prepare(`SELECT d.* FROM atlas_docs d JOIN sources s ON d.id=s.id AND d.rev=s.revision
   WHERE parts>done AND EXISTS(SELECT 1 FROM cards c WHERE c.source_id=d.id AND c.revision=d.rev AND (card_key='full' OR card_key LIKE 'part:%'))
   ORDER BY s.source_date DESC LIMIT 1`).get();
  if(!row)return;
  this.active=true;
  try{
   const messages=JSON.parse(this.db.prepare('SELECT messages FROM versions WHERE source_id=? AND revision=?').get(row.id,row.rev).messages);
   const skip=new Set(this.db.prepare('SELECT token FROM atlas_cache WHERE id=?').all(row.id).map(x=>x.token));
   const lines=packets([...new Map(extract(messages).lines.map(l=>[l.text,l])).values()].filter(l=>!skip.has(hash(l.text))))[0];
   if(!lines)throw Error('Несовпадение версии очереди');
   const packet={lines:lines.map(({text},line)=>({line,text}))};
   const {value}=await this.provider.requestJSON(packet,{task,maxTokens:4096});
   if(!Array.isArray(value.items))throw Error('Ошибка формата ответа Luna');
   const valid=value.items.map(i=>verified(i,lines)).filter(Boolean);
   this.store.transaction(()=>{
    const r=this.db.prepare('UPDATE atlas_docs SET done=done+1 WHERE id=? AND rev=? AND done=?').run(row.id,row.rev,row.done);
    if(r.changes){
     this.save(row,valid);
     if(this.hasRegistry&&valid.some(f=>f.type==='fact')){
      this.db.prepare('DELETE FROM fact_refs WHERE id=?').run(row.id);
      this.db.prepare("UPDATE fact_work SET state='pending' WHERE id=?").run(row.id);
     }
     for(const line of lines){
      const facts=valid.filter(i=>i.quote===line.text).map(({quote,time,...item})=>item);
      this.db.prepare('INSERT OR REPLACE INTO atlas_cache VALUES(?,?,?)').run(row.id,hash(line.text),JSON.stringify(facts));
     }
    }
   });
   this.error='';this.coolUntil=0;
  }catch(e){
   this.error=mask(e.message).slice(0,170);
   if(/429|timeout|network-error|ECONN|50[0234]/i.test(this.error))this.coolUntil=Date.now()+120000;
   else this.pref('archive','off');
  }finally{this.active=false;}
 }
 async cycle(){
  if(this.reviewTurn&&this.knowledge&&await this.knowledge.review()){this.reviewTurn=false;return;}
  this.reviewTurn=true;
  await this.advance();
 }
 start(){
  const tick=()=>{
   if(this.closed)return;
   let more=false;
   try{more=this.step();if(!more&&!this.active&&this.pref('archive')==='on'&&this.provider.status().automatic_processing_active)this.cycle().catch(()=>this.error='Ошибка очереди');}
   catch(e){this.error=mask(e.message).slice(0,170);}
   this.timer=setTimeout(tick,more?20:2400);this.timer.unref();
  };tick();
 }
 close(){this.closed=true;clearTimeout(this.timer);}
}
