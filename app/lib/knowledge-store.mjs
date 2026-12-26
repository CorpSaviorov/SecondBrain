import {inspectDecisions,projectDecisions,optionQuestion,outsideProject,localChoice} from './decision-brief.mjs';
import {timelines,patterns,dossier,changePaths} from './project-memory.mjs';
import {classify,screen,inspectBatch,consolidate} from './knowledge.mjs';
import {mask} from './secrets.mjs';
import {hash} from './atlas-extract.mjs';
import {turns} from './dialogue-evidence.mjs';
const methods=['person','company','product'];
export class Knowledge{
 constructor(owner){
  this.owner=owner;this.db=owner.db;
  this.db.exec(`CREATE TABLE IF NOT EXISTS knowledge_reviews(uid TEXT PRIMARY KEY,rev TEXT NOT NULL,check_json TEXT NOT NULL);
  CREATE TRIGGER IF NOT EXISTS knowledge_forget AFTER DELETE ON atlas_items BEGIN DELETE FROM knowledge_reviews WHERE uid=OLD.uid; END;`);
  this.next=0;this.batch=8;this.delayed=new Map();
 }
 classify(rows){
  const checks=new Map(this.db.prepare('SELECT r.* FROM knowledge_reviews r JOIN atlas_items i ON i.uid=r.uid AND i.rev=r.rev').all().map(r=>[r.uid,JSON.parse(r.check_json)]));
  const hidden=new Set(rows.filter(r=>['dismissed','superseded'].includes(r.flags?.state)).map(r=>hash(r.id,r.quote)));
  const history=new Map(this.db.prepare("select id,json_extract(data,'$.history') h from dialogue_maps where json_array_length(data,'$.history')>0").all().map(r=>[r.id,new Set(JSON.parse(r.h))]));
  return rows.map(r=>{
   const blocked=history.get(r.id)?.has(r.quote)||r.context&&hidden.has(hash(r.id,r.quote))||r.context?.some(p=>hidden.has(hash(r.id,p.quote)));
   let check=checks.get(r.uid);
   const excluded=r.origin==='brief'&&outsideProject(r);
   if(excluded)check={ok:false,reason:'outside',kind:excluded};
   if(!blocked&&r.origin==='brief'&&r.source==='option'&&check?.ok){
    const original=this.db.prepare('select messages from versions where source_id=? and revision=?').get(r.id,r.revision);
    const question=optionQuestion(r,JSON.parse(original?.messages||'[]'));
    if(question)check={...check,question,limited:localChoice(question),summary:r.quote};
   }
   return classify(blocked?{...r,historical:true}:r,check);
  });
 }
 importDecisions(){
  // Only short, exact user quotations from the current revision. Never promote generated summaries.
  const owner=this.owner;
  const stamp=this.db.prepare("SELECT count(*) n,max(reviewed_at) latest FROM cards").get();
  const version=hash(stamp);
  if(owner.pref('choice-index-v1')===version)return;
  const candidates=this.db.prepare(`SELECT c.source_id id,c.revision rev,json_extract(item.value,'$.evidence[0].quote') quote
   FROM cards c JOIN sources s ON c.source_id=s.id AND c.revision=s.revision JOIN json_each(c.payload,'$.items') item
   WHERE s.kind='chat' AND c.card_key IN ('full','synthesis') AND json_extract(item.value,'$.kind')='accepted_decision'
    AND json_extract(item.value,'$.evidence[0].role')='user'`).all();
  const insert=[];
  for(const d of candidates){
   if(typeof d.quote!=='string')continue;
   const item={type:'choice',subject:'self',field:'решение из переписки',value:'',role:'user',origin:'card',quote:d.quote};
   if(screen(item)!=='review')continue;
   const originals=this.db.prepare('select messages from versions where source_id=? and revision=?').get(d.id,d.rev);
   if(!originals)continue;
   const t=[...turns(JSON.parse(originals.messages))].filter(t=>t.role==='user'&&t.content.includes(item.quote));
   if(t.length!==1||/^[>"«]|(?:цитат|пример|представь|допустим|если|отменил|передумал|гипотез)/imu.test(t[0].content))continue;
   insert.push([d,{...item,time:t[0].time}]);
  }
  owner.store.transaction(()=>{
   for(const [d,item] of insert)owner.save(d,[item]);
   owner.pref('choice-index-v1',version);
  });
 }
 candidates(){
  this.importDecisions();
  const result=[];
  const now=Date.now();
  for(const [id,until] of this.delayed)if(until<=now)this.delayed.delete(id);
  const hidden=new Set(this.db.prepare("select id,i.json from atlas_items i join atlas_flags f using(uid) where json_extract(f.json,'$.state') in ('dismissed','superseded')").all().map(r=>hash(r.id,JSON.parse(r.json).quote)));
  const raw=this.db.prepare(`SELECT i.uid,i.id,i.rev,i.json,f.json flags,r.check_json prior FROM atlas_items i
   JOIN sources s ON s.id=i.id AND s.revision=i.rev AND s.kind='chat'
   LEFT JOIN atlas_flags f USING(uid) LEFT JOIN knowledge_reviews r ON r.uid=i.uid AND r.rev=i.rev
   WHERE (r.uid IS NULL OR json_extract(r.check_json,'$.reason')='draft' OR json_extract(r.check_json,'$.retry')=1
    OR (json_extract(r.check_json,'$.version') IN (2,3) AND json_extract(r.check_json,'$.reason') IN ('scope','number','polarity','anchor','name','summary'))) AND EXISTS (SELECT 1 FROM cards c WHERE c.source_id=i.id AND c.revision=i.rev AND (card_key='full' OR card_key LIKE 'part:%'))
   ORDER BY r.uid IS NOT NULL DESC,CASE WHEN json_extract(i.json,'$.origin')='brief' THEN 1 ELSE 0 END DESC,s.source_date DESC,i.uid`).all();
  let docs;
  for(const item of raw){
   const r={...item,...JSON.parse(item.json),flags:JSON.parse(item.flags||'{}')};
   if(this.delayed.has(r.uid))continue;
   if(r.origin==='brief'){
    docs??=this.owner.docs().docs;
    const doc=docs.get(item.id);
    if(!doc?.projectId?.startsWith('project:')||outsideProject({...r,title:doc.title}))continue;
    if(item.prior){
     const prior=JSON.parse(item.prior);
     if(prior.reason==='draft')r.draft=prior;
     else r.repair=prior.reason;
    }
   }
   if(result.length&&((r.origin==='brief')!==(result[0].origin==='brief')||!!r.draft!==!!result[0].draft))continue;
   if(hidden.has(hash(r.id,r.quote))||r.context?.some(p=>hidden.has(hash(r.id,p.quote))))continue;
   if(r.role==='user'&&screen(r)==='review')result.push(r);
   if(result.length>=this.batch)break;
  }
  return result;
 }
 async review(){
  if(this.owner.active||this.next>Date.now()||this.owner.pref('archive')!=='on')return false;
  const rows=this.candidates();
  if(!rows.length){
   this.next=Math.min(Date.now()+60000,...this.delayed.values());
   if(!this.delayed.size)this.error='';
   return false;
  }
  this.owner.active=true;
  try{
   const valid=[],messages=new Map(),outputs=new Map();
   for(const r of rows){
    if(!messages.has(r.id)){
     const v=this.db.prepare('SELECT messages FROM versions WHERE source_id=? AND revision=?').get(r.id,r.rev);
     messages.set(r.id,[...turns(JSON.parse(v?.messages||'[]'))].filter(m=>m.role==='user'));
    }
    const matches=messages.get(r.id).filter(m=>m.content.includes(r.quote));
    const grounded=p=>messages.get(r.id).some(t=>t.id===p.message_id&&p.offset>=t.offset&&
     t.content.slice(p.offset-t.offset,p.offset-t.offset+p.quote.length)===p.quote&&mask(p.quote)===p.quote);
    const brief=r.origin==='brief';
    const invalid=(brief||r.origin==='dialogue')&&(!grounded(r)||!brief&&!r.context?.length||!r.context?.every(grounded));
    if(invalid||!brief&&matches.length!==1||mask(r.quote)!==r.quote)outputs.set(r.uid,{ok:false,reason:'ambiguous'});
    else valid.push({...r,date:matches[0].time?.slice?.(0,10)});
   }
   if(valid.length){
    const checks=valid[0].origin==='brief'
     ?await inspectDecisions(this.owner.provider,valid,!!valid[0].draft)
     :await inspectBatch(this.owner.provider,valid);
    valid.forEach((v,i)=>outputs.set(v.uid,checks[i]));
   }
   this.owner.store.transaction(()=>{
    const insert=this.db.prepare(`INSERT OR REPLACE INTO knowledge_reviews SELECT uid,rev,? FROM atlas_items WHERE uid=? AND rev=? AND json=?`);
    for(const r of rows){
     if(insert.run(JSON.stringify(outputs.get(r.uid)),r.uid,r.rev,r.json).changes&&r.type==='fact'&&this.owner.hasRegistry){
      this.db.prepare('DELETE FROM fact_refs WHERE id=?').run(r.id);
      this.db.prepare("UPDATE fact_work SET state='pending' WHERE id=?").run(r.id);
     }
    }
   });
   if(!this.delayed.size)this.error='';
   this.batch=Math.min(8,this.batch+1);
   this.next=Date.now()+(rows[0].origin==='brief'?1500:8000);
  }catch(e){
   this.error=mask(e.message).slice(0,150);
   this.next=Date.now()+120000;
   // A transient failure must never mark a candidate reviewed or block all later chats.
   if(/\b50[234]\b/.test(this.error)){
    this.batch=Math.max(1,Math.floor(rows.length/2));
    if(rows.length===1)this.delayed.set(rows[0].uid,Date.now()+300000);
    if(rows.length>1||rows[0].origin==='brief')this.next=Date.now()+30000;
   }
  }
  finally{this.owner.active=false;}
  return true;
 }
 library(rows){
  const all=this.classify(rows);
  const pages=consolidate(all);
  const briefs=all.filter(r=>r.origin==='brief'&&r.projectId?.startsWith('project:'));
  const briefStats=projectDecisions(briefs).stats;
  const counts=new Map(groupBy(briefs,r=>r.projectId).map(g=>[g[0].projectId,projectDecisions(g).items.length]));
  const projects=groupBy([...this.owner.docs().docs.values()].filter(d=>d.projectId.startsWith('project:')),d=>d.projectId)
   .map(g=>({id:g[0].projectId,label:g[0].project,briefs:counts.get(g[0].projectId)||0,count:g.length,latest:g[0].date,example:g[0].title}))
   .sort((a,b)=>String(b.latest).localeCompare(String(a.latest))||b.count-a.count);
  // A name index is for navigation only. It never asserts two references are to the same person.
  const names=groupBy(pages.filter(p=>methods.includes(p.type)),p=>JSON.stringify([p.type,(p.alias||p.subject).toLowerCase()])).map(g=>({
   label:g[0].alias||g[0].subject,type:g[0].type,keys:g.map(p=>p.key),records:new Set(g.flatMap(p=>p.refs.map(r=>r.id))).size
  }));
  const edges=pages.flatMap(g=>g.refs.filter(r=>r.edge).map(r=>({...r.edge,key:g.key,title:r.title,project:r.project,date:r.date})));
  const threads=this.owner.dialogues.list(rows);
  const dialogues=threads.map(({points,history,...d})=>({...d,count:points.length,onlyQuestions:points.every(p=>p.kind==='question'),
   changes:points.filter(x=>['update','cancel'].includes(x.kind)).length}));
  const checks={threads:threads.length,quotes:threads.reduce((n,t)=>n+t.points.length,0),
   decisions:pages.filter(p=>p.type==='fact').length,grouped:pages.filter(p=>p.type==='fact'&&p.refs.length>1).length,
   missing:edges.filter(e=>!pages.some(p=>p.key===e.key&&p.refs.some(r=>r.id===e.source&&r.quote===e.quote))).length};
  return {checks,briefStats,changes:changePaths(threads),patterns:patterns(threads),timelines:timelines(pages),pages,projects,names,edges,dialogues,waiting:all.filter(r=>r.status==='pending').length,error:this.error||'',
   reviewed:this.db.prepare('SELECT count(*) n FROM knowledge_reviews').get().n};
 }
 project(projectId){
  const docs=[...this.owner.docs().docs.values()].filter(d=>d.projectId===projectId&&projectId.startsWith('project:'));
  if(!docs.length)throw Error('Проект изменился. Обновите список.');
  const rows=this.owner.rows().filter(r=>r.projectId===projectId);
  const threads=this.owner.dialogues.list(rows,null,projectId);
  const selected=new Set(rows.filter(r=>['dismissed','superseded'].includes(r.flags.state)).map(r=>hash(r.quote))),highlights=[];
  for(const d of threads)for(const q of d.history)selected.add(hash(q));
  for(const d of docs){
   const card=this.owner.views.guide(d);
   for(const item of card?.items||[]){
    if(!['user_goal','accepted_decision','user_request','user_reported_action'].includes(item.kind))continue;
    const q=item.evidence?.find(e=>e.role==='user'&&typeof e.quote==='string')?.quote;
    if(!q||q.length<18||q.length>500||mask(q)!==q||!item.text||mask(item.text)!==item.text||selected.has(hash(q)))continue;
    if(/^(?:да[, ]+|ок[, ]+)?(?:продолж|давай дальше|хорошо[, ]+продолж)/iu.test(q))continue;
    const v=this.db.prepare('SELECT messages FROM versions WHERE source_id=? AND revision=?').get(d.id,d.revision);
    if(!v||![...turns(JSON.parse(v.messages||'[]'))].some(m=>m.role==='user'&&m.content.includes(q)))continue;
    if(item.kind==='accepted_decision'&&(!/решил|согласова|утверди|выбира|договорил|теперь|оставим|использу|должен|должна|разрешаю|услови|оплат/iu.test(q)||/вроде|вероятно|возможно|если|\?/iu.test(q)))continue;
    highlights.push({...d,kind:item.kind,quote:q,text:item.text});selected.add(hash(q));break;
   }
   if(highlights.length>=12)break;
  }
  return {name:docs[0].project,decisions:projectDecisions(this.classify(rows)),docs,highlights,sections:dossier(threads,highlights)};
 }
}
function groupBy(array,get){const m=new Map();for(const r of array){const k=get(r);if(!m.has(k))m.set(k,[]);m.get(k).push(r);}return [...m.values()];}
