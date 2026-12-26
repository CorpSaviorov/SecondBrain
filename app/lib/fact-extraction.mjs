import {mask} from './secrets.mjs';
import {dateMillis} from './ranking.mjs';
import {turns} from './dialogue-evidence.mjs';

export const fold=s=>s.trim().replace(/\s+/g,' ').toLowerCase();
export const keyFor=(subject,field)=>fold(subject)+' / '+fold(field);
const db=/^(?:SQLite|PostgreSQL|Postgres|MySQL|MariaDB|MongoDB|Redis|ClickHouse|DuckDB|Oracle|SQL Server)$/iu;
const token=/^[\p{L}\p{N}][\p{L}\p{N}_. -]{0,59}$/u;
const personal=[
 ['city',/^(?:я )?(теперь живу в|живу в|переехал[аи]? в|i (?:now live in|live in|moved to|recently moved to)|(?:these days )?i am based in) (.+)$/iu],
 ['employer',/^(?:я )?(работаю в|теперь работаю в|i work at|i now work at) (.+)$/iu],
 ['name',/^(меня зовут|my name is) (.+)$/iu],
 ['occupation',/^(?:я )?(работаю|теперь работаю|по профессии я|i work as an?|i now work as an?) (.+)$/iu]
];
function selfFact(line,correct){
 for(const [field,re] of personal){
  const m=re.exec(line);
  if(!m)continue;
  const value=m[2],changed=/теперь|переехал|now |moved to/iu.test(m[1]);
  const ok=field==='occupation'?/^[\p{L}-]+(?: [\p{L}-]+){0,2}$/u.test(value):valid(field,value);
  return {subject:'self',field,value,kind:correct?'correct':changed?'change':'assert',
   invalid:!ok||risky.test(line)||/ (?:and|or|but|и|или|но|в|at|for) /iu.test(value)};
 }
 const m=/^(?:my favou?rite |мо[яйиёе] любим(?:ый|ая|ые|ое) )([\p{L}-]+(?: [\p{L}-]+)?) (is now|is|теперь|—|-) (.+)$/iu.exec(line);
 if(!m)return;
 const value=m[3];
 return {subject:'self',field:'favorite '+fold(m[1]),value,kind:correct?'correct':/now|теперь/iu.test(m[2])?'change':'assert',
  invalid:!token.test(value)||risky.test(line)||/\b(?:probably|usually|sometimes|either)\b/iu.test(value)};
}
const risky=/(?<!\p{L})(?:нет|не|если|может|возможно|наверное|планируем|предлагаю|цитата|пример|not|never|if|maybe|might|could|would|example|quote|suggest|instead of)(?!\p{L})|[?？«»"“”\x60]|^\s*>/iu;
// Context may be omitted from a perfectly literal substring, including across a window boundary.
const reservation=/(?<!\p{L})(?:если|при условии|в случае|if|unless|provided\s+that|pending approval|subject to|отказал(?:ись|ся|ась)\s+от|отклонили|отвергли|отменили|исключили|отклон[её]н[аоы]?|передумал[аи]?|это не так|неверно|не решено|не утверждено|не подтвердили|не подтверждено|это не решение|rul(?:e|ed|ing)\s+out|reject(?:ed)?|declined|denied|cancelled|canceled|excluded|discarded|no decision|not true|not decided|not approved|not final|not confirmed|changed my mind)(?!\p{L})/iu;
const qualified=/(?<!\p{L})(?:assuming|no|cannot|[a-z]+n['’]t|против|нельзя|лишь при|при одобрении|предположим)(?!\p{L})/iu;
export const hasReservation=text=>reservation.test(text);
export const uncertainStatement=text=>risky.test(text)||qualified.test(text)||reservation.test(text);
// Scope ordinary negations and questions to the sentence containing the evidence.
// Also check the rest of the turn for a condition or retraction of that statement.
function unsafeEvidence(text,quote){
 if(quotedContext(text)||reservation.test(text))return true;
 const at=text.indexOf(quote);
 if(at<0||text.indexOf(quote,at+1)>=0)return true;
 const boundary=/[.!?？](?=\s|$)/gu;
 let start=0,end=text.length;
 for(const mark of text.matchAll(boundary)){
  if(mark.index<at)start=mark.index+1;
  else if(mark.index>=at+quote.length-1){end=mark.index+1;break;}
 }
 return uncertainStatement(text.slice(start,end));
}
const patterns=[
 ['database','assert',/^(?:для проекта|по проекту) (.+?) (?:мы )?(?:выбрали|решили использовать|остановились на) (.+)$/iu],
 ['database','assert',/^we chose (.+?) for (.+)$/iu,true],
 ['database','change',/^we (?:switched|migrated) to (.+?) for (.+)$/iu,true],
 ['database','change',/^(?:для проекта )?(.+?) (?:теперь работает на|перешли на|теперь используем|now runs on|switched to) (.+)$/iu],
 ['budget','assert',/^(?:бюджет (?:проекта )?|на )(.+?) (?:составил|выделили) (.+)$/iu],
 ['budget','assert',/^(.+?) budget is (.+)$/iu],
 ['budget','change',/^(.+?) budget changed to (.+)$/iu],
 ['budget','change',/^бюджет (?:проекта )?(.+?) (?:теперь|изменили на) (.+)$/iu],
 ['owner','assert',/^за проект (.+?) отвечает (.+)$/iu],
 ['owner','change',/^теперь за проект (.+?) отвечает (.+)$/iu],
 ['owner','change',/^(.+?) is now responsible for (.+)$/iu,true],
 ['region','change',/^проект (.+?) перенесли в (.+)$/iu],
 ['region','change',/^we moved (.+?) to (.+?)(?: last week| yesterday)?$/iu],
 ['deadline','change',/^срок сдачи (.+?) перенесли на (.+)$/iu],
 ['deadline','assert',/^the deadline for (.+?) is (.+)$/iu]
];
function valid(field,value){
 if(field==='database')return db.test(value);
 if(field==='budget')return /^\d+(?:[.,]\d+)? (?:рублей|руб|₽|eur|usd|rub|\$)$/iu.test(value);
 if(field==='deadline')return /^\d{4}-\d\d-\d\d$/.test(value)&&dateMillis(value)!==null;
 return /^\p{Lu}[\p{L}-]*(?: \p{Lu}[\p{L}-]*){0,2}$/u.test(value);
}

// Keep verbatim UTF-16 offsets. Never infer the project from a title or a neighbouring speaker.
export function* sentences(turn){
 let start=0;
 const emit=end=>{
  const raw=turn.content.slice(start,end),content=raw.trim();
  const part=content?{...turn,content,offset:turn.offset+start+raw.indexOf(content)}:null;
  start=end;
  return part;
 };
 for(const m of turn.content.matchAll(/\n|[.!?？](?=\s|$)/gu)){
  const part=emit(m.index+1);
  if(part)yield part;
 }
 const part=emit(turn.content.length);
 if(part)yield part;
}
export const quotedContext=text=>/["«»“”\x60]|^\s*>|(?:цитат|пример|гипотез|for example|quote|hypothetical)/imu.test(text);
// Open-ended reports are not single-valued attributes. Keep the whole clause and its original date.
const reports=[
 ['purchase',/^(?:bought|purchased|ordered|paid|купил[аи]?|приобр[её]л[аи]?|заказал[аи]?|заплатил[аи]?) /iu],
 ['education',/^(?:graduated|studied|enrolled|completed a course|окончил[аи]?|закончил[аи]? курс|учусь|поступил[аи]?) /iu],
 ['preference',/^(?:prefer|love|enjoy|предпочитаю|люблю) /iu],
 ['activity',/^(?:started|finished|visited|went|attended|joined|ran|completed|used|got|took|participated|signed up|adopted|been (?:using|taking|working|learning|running|playing|tracking|keeping|practicing|reading|training)|начал[аи]?|посетил[аи]?|сходил[аи]?|побывал[аи]?|занимаюсь|использую|прош[её]л[аи]?|записал(?:ся|ась|ись)|тренируюсь) /iu]
];
export function reportCandidate(text){
 if(text.length>240||risky.test(text)||quotedContext(text)||mask(text)!==text)return;
 const match=text.match(/^(?:(?:by the way|кстати|к слову),? )?(?:i(?:['’]ve| have)?|я) (?:(?:also|recently|just|actually|недавно|только что|уже|ещё) ){0,3}(.+)$/iu);
 if(!match)return;
 const field=reports.find(([,re])=>re.test(match[1]))?.[0];
 if(!field)return;
 return {subject:'self',field,value:match[1].replace(/\.$/,''),kind:'report',origin:'local',status:'review'};
}
export function localFact(text){
 if(text.length>240||mask(text)!==text)return;
 let line=text.replace(/\.$/,'');
 const correction=/^(?:поправка|исправление|correction)[:,]\s*/iu;
 const correct=correction.test(line);
 line=line.replace(correction,'');
 const personalFact=selfFact(line,correct);
 if(personalFact)return personalFact;
 for(const [field,action,re,reverse] of patterns){
  const m=re.exec(line);
  if(!m)continue;
  const subject=m[reverse?2:1],value=m[reverse?1:2];
  if(!token.test(subject)||!/\p{L}/u.test(subject))return;
  return {subject,field,value,kind:correct?'correct':action,invalid:risky.test(text)||!valid(field,value)};
 }
}

// Models may propose new fields. Both subject and value must occur in the very same user quote.
function grounded(f,text){
 if(!f||!['assert','change','correct'].includes(f.kind)||
    !['subject','field','value','quote'].every(k=>typeof f[k]==='string'&&f[k]===f[k].trim()&&f[k]))return false;
 if(!token.test(f.subject)||!token.test(f.field)||!/\p{L}/u.test(f.subject)||!/\p{L}/u.test(f.field)||
    keyFor(f.subject,f.field).length>120||f.value.length>100||f.quote.length<6||f.quote.length>240||
    /[\r\n]/.test(f.quote)||mask(f.quote)!==f.quote||mask(f.field)!==f.field||f.quote.includes('[скрыто'))return false;
 const at=text.indexOf(f.quote);
 const boundary=s=>new RegExp('(?<![\\p{L}\\p{N}_])'+s.replace(/[.*+?^{}$()|[\]\\]/g,'\\$&')+'(?![\\p{L}\\p{N}_])','u');
 return at>=0&&text.indexOf(f.quote,at+1)<0&&boundary(f.subject).test(f.quote)&&boundary(f.value).test(f.quote);
}
export function cardFacts(output,packet,transcript){
 if(packet.source_kind!=='chat'||!Array.isArray(output?.facts)||output?.disposition!=='card')return [];
 const result=[];
 for(const f of output.facts.slice(0,6)){
  const unit=packet.units.find(u=>u.id===f?.unit_id&&u.role==='user');
  if(!unit)continue;
  const text=packet.text.slice(unit.clipped_start-packet.start_char,unit.clipped_end-packet.start_char);
  if(!grounded(f,text))continue;
  const full=transcript?.slice(unit.start,unit.end)??text;
  if(unsafeEvidence(full,f.quote))continue;
  const {subject,field,value,kind,quote}=f;
  result.push({subject,field,value,kind,quote,message_id:unit.message_id});
 }
 return result;
}

export function proposals(store,hit,dialogue){
 const byId=new Map(dialogue.filter(t=>t.role==='user').map(t=>[t.id,t]));
 const candidates=[];
 const read=store.db.prepare("SELECT payload FROM cards WHERE source_id=? AND revision=? AND (card_key='full' OR card_key LIKE 'part:%') ORDER BY card_key LIMIT 256");
 for(const {payload} of read.iterate(hit.id,hit.revision)){
  const card=JSON.parse(payload);
  if(!Array.isArray(card.facts)||card.revision!==hit.revision)continue;
  for(const f of card.facts.slice(0,6)){
   const turn=byId.get(f?.message_id);
   if(!turn||!grounded(f,turn.content)||unsafeEvidence(turn.content,f.quote))continue;
   candidates.push({subject:f.subject,field:f.field,value:f.value,kind:f.kind,origin:'card',status:'review',
    evidence:{id:hit.id,revision:hit.revision,message_id:turn.id,role:'user',time:turn.time,
     offset:turn.offset+turn.content.indexOf(f.quote),quote:f.quote}});
  }
 }
 if(store.db.prepare("SELECT 1 FROM sqlite_master WHERE name='knowledge_reviews'").get()){
  for(const row of store.db.prepare("SELECT i.json FROM atlas_items i LEFT JOIN atlas_flags f USING(uid) LEFT JOIN knowledge_reviews r ON r.uid=i.uid AND r.rev=i.rev WHERE (json_extract(r.check_json,'$.ok')=1 OR json_extract(f.json,'$.state')='confirmed') AND i.id=? AND i.rev=? AND json_extract(i.json,'$.type')='fact' AND json_extract(i.json,'$.origin')='luna' AND coalesce(json_extract(f.json,'$.state'),'')<>'dismissed'").all(hit.id,hit.revision)){
   const f={...JSON.parse(row.json),kind:'assert'};
   const matches=dialogue.filter(t=>t.role==='user'&&t.content.includes(f.quote));
   const t=matches[0];
   if(matches.length!==1||!grounded(f,t.content)||unsafeEvidence(t.content,f.quote))continue;
   candidates.push({subject:f.subject,field:f.field,value:f.value,kind:f.kind,origin:'archive',status:'review',
    evidence:{id:hit.id,revision:hit.revision,message_id:t.id,role:'user',time:t.time,offset:t.offset+t.content.indexOf(f.quote),quote:f.quote}});
  }
 }
 return candidates;
}

export function discoverFacts(store,hits,{known_on}={}){
 if(known_on!==undefined&&(typeof known_on!=='string'||!/^\d{4}-\d\d-\d\d$/.test(known_on)||dateMillis(known_on)===null))
  throw Error('Expected YYYY-MM-DD');
 const cutoff=known_on===undefined?null:dateMillis(known_on)+86400000;
 const visible=time=>cutoff===null||dateMillis(time)!==null&&dateMillis(time)<cutoff;
 const candidates=[],seen=new Set();
 let scanned=0;
 const read=store.db.prepare('SELECT v.messages FROM versions v JOIN sources s ON s.id=v.source_id AND s.revision=v.revision WHERE s.id=? AND s.revision=? AND length(CAST(v.messages AS BLOB))<=2097152');
 const add=f=>{
  const e=f.evidence,key=JSON.stringify([e.id,e.message_id,e.offset,f.field,f.value]);
  if(!seen.has(key)){seen.add(key);candidates.push(f);}
 };
 for(const hit of hits.results.slice(0,8)){
  if(hit.attachment||['note','email'].includes(hit.kind))continue;
  const row=read.get(hit.id,hit.revision);
  if(!row)continue;
  scanned++;
  const dialogue=[...turns(JSON.parse(row.messages))];
  for(const t of dialogue.slice().reverse()){
   if(t.role!=='user'||!visible(t.time)||quotedContext(t.content)||hasReservation(t.content))continue;
   for(const part of sentences(t)){
    const f=localFact(part.content)??reportCandidate(part.content);
    if(!f||f.invalid||uncertainStatement(part.content))continue;
    add({subject:f.subject,field:f.field,kind:f.kind,value:f.value,origin:'local',status:f.status||'candidate',
     evidence:{id:hit.id,revision:hit.revision,message_id:t.id,role:t.role,time:t.time,offset:part.offset,quote:part.content}});
    if(candidates.length>24)break;
   }
   if(candidates.length>24)break;
  }
  for(const f of proposals(store,hit,dialogue))if(visible(f.evidence.time))add(f);
  if(candidates.length>24)break;
 }
 return {scope:'returned_chat_revisions',scanned,partial:scanned<hits.total||candidates.length>24,candidates:candidates.slice(0,24)};
}
