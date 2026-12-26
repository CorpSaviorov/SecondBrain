import {decisionCandidates} from './decision-brief.mjs';
import {turns} from './dialogue-evidence.mjs';
import {sentences,localFact,quotedContext,uncertainStatement,keyFor} from './fact-extraction.mjs';
import {mask} from './secrets.mjs';
import {dialogueFacts,withdrawal} from './dialogue-facts.mjs';
import {hash,extract} from './atlas-extract.mjs';

const decision=/(?:^|[ ,])(?:решил[аи]?|согласовал[аи]?|договорились|утвердил[аи]?|выбрали|выбираю|оставляем|переходим|перешли|будем использовать|используем|теперь используем|фиксируем|остановились на|we decided|we chose|we agreed|we switched|we will use|i chose|i decided)(?=[,.! ]|$)/iu;
const change=/^(?:поправка|исправление|уточнение|теперь|вместо|заменяем|меняем|обновление|correction|instead|update|change)[,:. ]/iu;
const goal=/^(?:(?:я|мы) )?(?:хочу|нужно|задача|цель|мне нужно|мне надо|нам нужно|моя цель|для проекта|по проекту|для клиента|i want|we need|i need|our goal|for the project)(?=[,: ]|$)/iu;
const constraint=/(?:^|[ ,])(?:важно|обязательно|нужен|нужна|нужно|требуется|будем|должн[аыо]|должен|предпочитаю|считаю|только|всегда|никогда|давай|сохраняем|пусть|оставим|оставь|убери|убрать|замени|в итоге|формат|по умолчанию|главное|требование|надо|хочу|must|we should|let['’]s|keep|prefer|always|must be)(?=[,.!: ]|$)/iu;
const filler=/^(?:(?:да|ну|ок|хорошо)[,! ]+)?(?:продолж|давай дальше|давай следую|проверь|запусти|сделай|пушь|закоммить|перезапусти|открой|покажи|go ahead|continue|run )/iu;
const privateText=/(?:https?:\/\/|[\w.-]+@[\w.-]+|(?:\d[ ()+-]*){10}|парол|секретн\p{L}* ключ|password|token|Bearer |api[-_ ]?key|код подтверждения|^[\s>*-]*(?:assistant|system|user|спикер|клиент|менеджер)\s*[\d:])/imu;
const pasted=text=>text.length>1100||text.split('\n').length>6||/(?:транскри[бп]|расшифровк|созвон с |встреча с |запись разговора|[0-9]:[0-9]{2}:[0-9]{2}|⟦|<[^>]+>|\[скрыто|^\s*[\p{Lu}][\p{Ll}]+ [\p{Lu}][\p{Ll}]+:)/imu.test(text);
const allowed=text=>!!text&&text.length<=240&&mask(text)===text&&!privateText.test(text)&&!/[{}`]|[\r\n]/u.test(text);
const tags=new Map([['user_goal','goal'],['user_request','request'],['accepted_decision','discussion'],['user_reported_action','action']]);
const stop=new Set('нужно чтобы можно теперь проект проекта проекту потом только будет давай делаем хочу этого когда сделать меня есть всех были именно очень если которые лучше работы сейчас будет всегда сразу просто также через надо каждый этом какой this with that will from have want should need project'.split(' '));
function tokens(q){
 return new Set((q.toLowerCase().match(/[\p{L}\d][\p{L}\d-]{2,}/gu)||[]).filter(s=>!stop.has(s)));
}
function overlap(a,b){
 const words=tokens(b);
 return [...tokens(a)].filter(w=>words.has(w)).length;
}
export function buildDialogue(messages,hints=[]){
 const dialogue=[...turns(messages)],follow=dialogueFacts(dialogue),points=[],updates=[],history=new Set();
 const unique=new Map();
 for(const h of hints){
  if(!tags.has(h.kind)||!allowed(h.quote)||h.quote.length<15)continue;
  const found=dialogue.filter(t=>t.role==='user'&&t.content.includes(h.quote));
  if(found.length!==1||found[0].content.indexOf(h.quote)!==found[0].content.lastIndexOf(h.quote))continue;
  unique.set(found[0].offset+found[0].content.indexOf(h.quote),tags.get(h.kind));
 }
 const active=new Map();
 for(const [index,m] of dialogue.entries()){
  if(m.role!=='user'||pasted(m.content)||quotedContext(m.content)||privateText.test(m.content)||mask(m.content)!==m.content)continue;
  const unsafe=uncertainStatement(m.content);
  for(const t of sentences(m)){
   const q=t.content;
   if(!allowed(q)||filler.test(q))continue;
   const point={index,offset:t.offset,message_id:t.id,time:t.time,quote:q};
   const f=localFact(q),next=follow.get(t.offset);
   const item=next&&!next.unresolved?next:f&&!f.invalid&&f.subject!=='self'?f:null;
   const canceled=withdrawal(q);
   const hint=unique.get(t.offset);
   if(canceled){
    if(points.length){
     const prior=points.at(-1);
     if(['decision','update','discussion'].includes(prior.kind)&&index-prior.index<=2)history.add(prior.quote);
     points.push({...point,kind:'cancel'});
    }
    active.clear();continue;
   }
   if(q.length<10&&!item)continue;
   if(unsafe){
    if(/^(?:переехали на|перешли на|теперь используем|migrated to|switched to|теперь отвечает|бюджет теперь|срок перенесли на) /iu.test(q)){
     for(const prev of active.values())if(prev.kind==='update')history.add(prev.quote);
    }
    if(q.length>=22&&/\?$/.test(q)&&!/[{}<>]/u.test(q))points.push({...point,kind:'question'});
    continue;
   }
   if(next?.unresolved){
    for(const prev of active.values())if(prev.field===next.field)history.add(prev.quote);
    points.push({...point,kind:'discussion'});continue;
   }
   if(item){
    const key=keyFor(item.subject,item.field);
    const prior=active.get(key);
    const kind=item.kind==='assert'?'decision':'update';
    if(prior&&kind==='update')history.add(prior.quote);
    const p={...point,kind,subject:item.subject,field:item.field,value:item.value};
    points.push(p);active.set(key,p);
    if(next&&!next.unresolved&&prior&&prior.index!==index){
     const context=points.filter(x=>x.offset===next.anchor.offset||x.offset===next.previous.offset);
     if(context.length&&context[0].offset===next.anchor.offset)updates.push({point:p,context});
    }
    continue;
   }
   const kind=change.test(q)?'update':decision.test(q)?'decision':hint||(
    goal.test(q)?'goal':constraint.test(q)?'constraint':null);
   if(!kind||q.length<18||/^(?:вот |а |ну )?(?:[А-ЯЁ][а-яё]+,? )?(?:согласен с вами|скажите|смотрите|вы )/u.test(q))continue;
   points.push({...point,kind});
  }
 }
 // Paid checks may only reuse previously eligible user phrases from this chat.
 const eligible=new Set(extract(messages).lines.map(x=>x.text));
 const candidates=[];
 for(const [i,p] of points.entries()){
  if(!eligible.has(p.quote)||p.field||pasted(p.quote)||history.has(p.quote)||p.quote.length<30||p.kind==='question')continue;
  if(!['decision','update','discussion'].includes(p.kind)&&!/(?:^|[ ,])(?:предпочитаю|сохраняем|по умолчанию|всегда|оставляем|пусть|обязательно|оставь|оставим|главное|должен|должна|должно|должны|будем|требование|только|must|prefer|always|keep)(?:[,.! ]|$)/iu.test(p.quote))continue;
  if(/(?:^| )(?:вы|вас|вам|скажите|смотрите|значит|то есть|вот здесь|правильно понимаю)(?:[,.! ]|$)/iu.test(p.quote))continue;
  // Context is useful only when the user has independently mentioned the topic.
  const relevant=points.filter((x,j)=>j!==i&&eligible.has(x.quote)&&x.index!==p.index&&x.quote!==p.quote&&!['question','cancel'].includes(x.kind)&&
   (overlap(x.quote,p.quote)>0||Math.abs(x.index-p.index)<=4));
  const before=relevant.filter(x=>x.index<p.index),after=relevant.filter(x=>x.index>p.index);
  if(!before.length||after.some(x=>['decision','update','discussion'].includes(x.kind)))continue;
  if(points.slice(i+1).some(x=>x.kind==='cancel'||x.kind==='update'&&x.index-p.index<=3))continue;
  const context=[...new Set([before[0],before.at(-1),after.at(-1)].filter(Boolean))];
  candidates.push({point:p,context});
 }
 return {points,updates:updates.filter(x=>!history.has(x.point.quote)),candidates,history:[...history],turns:dialogue.length};
}

export class DialogueIndex{
 constructor(owner){
  this.owner=owner;this.db=owner.db;
  this.db.exec(`CREATE TABLE IF NOT EXISTS dialogue_maps(id TEXT PRIMARY KEY,rev TEXT NOT NULL,data TEXT NOT NULL);
   CREATE TRIGGER IF NOT EXISTS dialogue_removed AFTER DELETE ON sources BEGIN DELETE FROM dialogue_maps WHERE id=OLD.id; END;
   CREATE TRIGGER IF NOT EXISTS dialogue_revised AFTER UPDATE OF revision ON sources WHEN NEW.revision<>OLD.revision BEGIN DELETE FROM dialogue_maps WHERE id=OLD.id; END;
   CREATE TRIGGER IF NOT EXISTS dialogue_card_added AFTER INSERT ON cards WHEN NEW.card_key IN ('full','synthesis') BEGIN DELETE FROM dialogue_maps WHERE id=NEW.source_id AND rev=NEW.revision; END;
   CREATE TRIGGER IF NOT EXISTS dialogue_card_changed AFTER UPDATE OF payload ON cards WHEN NEW.card_key IN ('full','synthesis') BEGIN DELETE FROM dialogue_maps WHERE id=NEW.source_id AND rev=NEW.revision; END;
   CREATE TRIGGER IF NOT EXISTS dialogue_card_deleted AFTER DELETE ON cards WHEN OLD.card_key IN ('full','synthesis') BEGIN DELETE FROM dialogue_maps WHERE id=OLD.source_id AND rev=OLD.revision; END;`);
  if(!this.db.prepare('pragma table_info(dialogue_maps)').all().some(c=>c.name==='brief_version'))
   this.db.exec('ALTER TABLE dialogue_maps ADD COLUMN brief_version INTEGER NOT NULL DEFAULT 0');
  for(const [event,row] of [['INSERT','NEW'],['UPDATE OF payload','NEW'],['DELETE','OLD']]){
   this.db.exec(`CREATE TRIGGER IF NOT EXISTS dialogue_parts_${event.split(' ')[0]} AFTER ${event} ON cards
    WHEN ${row}.card_key LIKE 'part:%' BEGIN DELETE FROM dialogue_maps WHERE id=${row}.source_id AND rev=${row}.revision; END;`);
  }
  this.next=this.db.prepare(`SELECT s.id,s.title,s.revision rev FROM sources s LEFT JOIN dialogue_maps d ON d.id=s.id AND s.revision=d.rev WHERE s.kind='chat' AND (d.id IS NULL OR d.brief_version<>2) ORDER BY s.source_date DESC LIMIT 1`);
 }
 step(){
  const row=this.next.get();if(!row)return false;
  const v=this.db.prepare('select messages from versions where source_id=? and revision=?').get(row.id,row.rev);
  const items=this.db.prepare("select payload from cards where source_id=? and revision=? and card_key in ('full','synthesis')").all(row.id,row.rev);
  const hints=items.flatMap(c=>(JSON.parse(c.payload).items||[]).flatMap(i=>(i.evidence||[]).filter(e=>e.role==='user').map(e=>({kind:i.kind,quote:e.quote}))));
  const messages=JSON.parse(v?.messages||'[]');
  const {points,turns,history,candidates,updates}=buildDialogue(messages,hints);
  const data={turns,points,history};
  const derived=[...updates.map(x=>({...x,literal:true})),...candidates].map(({point:p,context,literal})=>({
   type:'choice',origin:'dialogue',role:'user',field:literal?p.field:'решение в диалоге',subject:p.subject||'self',value:p.value||'',
   time:p.time,quote:p.quote,context,offset:p.offset,message_id:p.message_id,literal:!!literal
  }));
  const cards=this.db.prepare(`SELECT card_key,payload FROM cards WHERE source_id=? AND revision=?
   AND (card_key IN ('full','synthesis') OR card_key LIKE 'part:%')`).all(row.id,row.rev);
  if(cards.some(c=>c.card_key!=='synthesis')){
   const evidence=cards.flatMap(c=>(JSON.parse(c.payload).items||[]).filter(i=>i.kind==='accepted_decision').flatMap(i=>i.evidence||[]));
   for(const p of decisionCandidates(messages,evidence,row.title)){
    if(!history.includes(p.quote))derived.push({...p,type:'choice',origin:'brief',role:'user',field:'решение проекта',subject:'self',value:''});
   }
  }
  this.owner.store.transaction(()=>{
   if(!this.db.prepare("select 1 from sources where id=? and revision=?").get(row.id,row.rev))return;
   this.db.prepare('insert or replace into dialogue_maps(id,rev,data,brief_version) values(?,?,?,2)').run(row.id,row.rev,JSON.stringify(data));
   const previous=this.db.prepare("select uid,json from atlas_items where id=? and rev=? and json_extract(json,'$.origin') IN ('dialogue','brief')").all(row.id,row.rev);
   const keep=new Set(derived.map(i=>hash(i)));
   for(const p of previous)if(!keep.has(hash(JSON.parse(p.json))))this.db.prepare('delete from atlas_items where uid=?').run(p.uid);
   this.owner.save(row,derived);
  });
  return true;
 }
 list(rows,id,projectId){
  const hidden=new Set(rows.filter(r=>['dismissed','superseded'].includes(r.flags.state)).map(r=>hash(r.id,r.quote)));
  const {docs}=this.owner.docs();
  return this.db.prepare('select d.* from dialogue_maps d join sources s on s.id=d.id and s.revision=d.rev where json_array_length(d.data,\'$.points\')>1 order by s.source_date desc').all().flatMap(r=>{
   const doc=docs.get(r.id);if(!doc||id&&id!==r.id||projectId&&doc.projectId!==projectId)return [];
   const data=JSON.parse(r.data);
   data.points=data.points.filter(p=>!hidden.has(hash(r.id,p.quote)));
   data.history=data.history.filter(q=>!hidden.has(hash(r.id,q)));
   if(new Set(data.points.map(p=>p.index)).size<2)return [];
   return [{...doc,...data}];
  });
 }
 status(){
  return this.db.prepare("select count(*) total,count(case when d.brief_version=2 then d.id end) done from sources s left join dialogue_maps d on s.id=d.id and s.revision=d.rev where s.kind='chat'").get();
 }
}
