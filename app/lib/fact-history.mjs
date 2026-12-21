import {turns,quote} from './dialogue-evidence.mjs';
import {dateMillis} from './ranking.mjs';
import {mask} from './secrets.mjs';

const day=ms=>new Date(ms+10800000).toISOString().slice(0,10);
function date(value){
 if(typeof value!=='string'||!/^\d{4}-\d\d-\d\d$/.test(value)||dateMillis(value)===null)throw Error('Expected YYYY-MM-DD');
}
const fold=s=>s.trim().replace(/\s+/g,' ').toLowerCase();
const escape=s=>s.replace(/[.*+?^{}$()|[\]\\]/g,'\\$&');

// Parse standalone user statements only. No generated card can write a transition.
function parser(key){
 if(typeof key!=='string'||key.length>120||/[\r\n]/.test(key))throw Error('Invalid fact key');
 const pair=key.split('/').map(fold);
 if(pair.length!==2||pair.some(s=>!s||!/\p{L}/u.test(s)))throw Error('Expected subject / field');
 const [subject,field]=pair;
 const s=escape(subject),f=escape(field);
 const explicit=new RegExp('^'+s+' */ *'+f+' *= *(.+)$','iu');
 const revoke=new RegExp('^'+s+' */ *'+f+'$','iu');
 const choice=new RegExp('^(?:для проекта '+s+' (выбрали|перешли на|теперь используем) (.+)|we (chose|switched to) (.+) for '+s+')$','iu');
 const settled=new RegExp('^(?:в '+s+' (?:в итоге )?остановились на|for '+s+' we settled on) (.+)$','iu');
 const budget=new RegExp('^(?:бюджет (?:проекта )?'+s+' (составил|теперь|изменили на)|'+s+' budget (is|changed to)) (.+)$','iu');
 const purpose=field==='storage'?'хранения':'кэша';
 const decision=new RegExp('^'+s+': (?:использовать (.+) для '+purpose+'|use (.+) for '+f+')$','iu');
 return text=>{
  const line=text.trim().replace(/\.$/,'').replace(/\s+/g,' ');
  const prefix=line.match(/^(поправка|исправление|correction|изменение|change|отмена|revoke)[:,] */iu);
  let body=prefix?line.slice(prefix[0].length):line;
  const from=body.match(/^(?:с|from) (\d{4}-\d\d-\d\d)[,:]? /iu);
  if(from)body=body.slice(from[0].length);
  let kind=!prefix?'assert':/^(отмена|revoke)/iu.test(prefix[1])?'revoke':/^(изменение|change)/iu.test(prefix[1])?'change':'correct';
  if(fold(body).includes(subject)&&((field==='database'&&/(?:не выбрали|не используем|отказались от|did not choose|no longer use)/iu.test(body))||
   (field==='budget'&&/бюджет|budget/iu.test(body)&&/не составил|is not/iu.test(body))))return {invalid:true};
  let value=explicit.exec(body)?.[1];
  if(kind==='revoke'){
   if(!revoke.test(body))return;
   value=null;
  }else if(!value&&['database','storage','cache'].includes(field)){
   const m=field==='database'?choice.exec(body):decision.exec(body);
   if(!m){
    if(field!=='database'||!(value=settled.exec(body)?.[1]))return;
   }else{
    value=field==='database'?m[2]||m[4]:m[1]||m[2];
    if(kind==='assert'&&field==='database'&&!/^(выбрали|chose)$/iu.test(m[1]||m[3]))kind='change';
   }
   if(!/^(?:sqlite|postgresql|postgres|mysql|mariadb|mongodb|redis|clickhouse|duckdb|oracle|sql server)$/iu.test(value))return {invalid:true};
  }else if(!value&&field==='budget'){
   const m=budget.exec(body);
   if(!m)return;
   value=m[3];
   if(kind==='assert'&&!/^(составил|is)$/iu.test(m[1]||m[2]))kind='change';
   if(!/^\d+(?:[.,]\d+)? (?:рублей|руб|₽|eur|usd|rub|\$)$/iu.test(value))return {invalid:true};
  }else if(!value)return;
  if(text.length>240||/[\r\n?？!«»"]/.test(text)||mask(text)!==text||
    (value!==null&&(!value.trim()||value.length>100||/[;=]|[.]\s|(?<!\p{L})(?:не|нет|если|возможно|наверное|может|not|no|if|maybe|might|or|или)(?!\p{L})/iu.test(value))))return {invalid:true};
  return {kind,value,from:from?.[1]};
 };
}

export function factHistory(store,options,hits){
 const today=day(Date.now());
 const {fact,as_of=today,known_on=today}=options;
 const parse=parser(fact);
 date(as_of);date(known_on);
 const warnings=new Set(),events=[],review=[];
 const read=store.db.prepare('SELECT v.messages FROM versions v JOIN sources s ON s.id=v.source_id AND s.revision=v.revision WHERE s.id=? AND s.revision=? AND length(CAST(v.messages AS BLOB))<=2097152');
 const page=hits.results.slice(0,8);
 if(hits.total>page.length)warnings.add('more_results');
 let scanned=0;
 for(const hit of page){
  if(hit.attachment||['note','email'].includes(hit.kind)){warnings.add('unsupported_source');continue;}
  const row=read.get(hit.id,hit.revision);
  if(!row){warnings.add('unavailable_revision');continue;}
  scanned++;
  for(const turn of turns(JSON.parse(row.messages))){
   if(turn.role!=='user')continue;
   const ms=dateMillis(turn.time);
   if(ms!==null&&day(ms)>known_on)continue;
   const flag=reason=>{
    warnings.add(reason);
    if(review.length<3)review.push({reason,id:hit.id,revision:hit.revision,...quote(turn,0)});
   };
   if(turn.content.length>1024){
    if(fold(turn.content).includes(fold(fact.split('/')[0])))flag('long_context');
    continue;
   }
   // A follow-up without a subject may concern another project. Never silently keep the old value.
   if(/\/\s*database\s*$/iu.test(fact)&&/^(?:(?:мы|we) )?(?:переехали на|перешли на|теперь используем|migrated to|switched to|now use) /iu.test(turn.content)&&
      events.some(e=>e.evidence.id===hit.id)&&! / for .+/iu.test(turn.content))flag('unresolved_followup');
   if(/^(?:нет[,! ]+я передумал[аи]?|отменяю|я передумал[аи]?|i changed my mind|cancel that)[.!]?$/iu.test(turn.content)&&
      events.some(e=>e.evidence.id===hit.id))flag('unresolved_followup');
   const parsed=parse(turn.content);
   if(!parsed)continue;
   if(parsed.invalid){flag('ambiguous_statement');continue;}
   if(ms===null||parsed.from&&dateMillis(parsed.from)===null){flag('missing_or_invalid_time');continue;}
   if(events.length===24){warnings.add('event_limit');break;}
   events.push({kind:parsed.kind,value:parsed.value,valid_from:parsed.from||day(ms),explicit_date:Boolean(parsed.from),
    evidence:{id:hit.id,revision:hit.revision,...quote(turn,0)}});
  }
 }
 const written=e=>dateMillis(e.evidence.time);
 events.sort((a,b)=>written(a)-written(b)||a.evidence.id.localeCompare(b.evidence.id)||a.evidence.offset-b.evidence.offset);
 // Corrections amend an earlier statement in this chat. Preserve both originals.
 for(const [i,e] of events.entries()){
  if(e.kind!=='correct')continue;
  const candidates=events.slice(0,i).filter(x=>x.evidence.id===e.evidence.id&&x.corrected_by===undefined&&!x.unresolved&&
   (!e.explicit_date||x.valid_from===e.valid_from));
  const target=candidates.at(-1);
  if(!target||target.kind==='revoke'||e.explicit_date&&candidates.length!==1){
   warnings.add('unresolved_correction');e.unresolved=true;continue;
  }
  e.corrects=events.indexOf(target);
  target.corrected_by=i;
  e.valid_from=target.valid_from;
 }
 const original=e=>e.corrects===undefined?e:original(events[e.corrects]);
 const effective=e=>original(e).explicit_date?dateMillis(e.valid_from):written(original(e));
 const active=events.filter(e=>e.corrected_by===undefined&&!e.unresolved).sort((a,b)=>effective(a)-effective(b));
 const periods=[];
 for(const e of active){
  const at=effective(e),last=periods.at(-1);
  if(!last||at!==last.start){
   const reset=active.some(x=>effective(x)===at&&original(x).kind!=='assert');
   const carry=!reset&&last?.values.length&&!(last.values.length===1&&last.values[0]===null);
   periods.push({start:at,values:carry?[...last.values]:[],refs:carry?[...last.refs]:[]});
  }
  const p=periods.at(-1);
  if(!p.values.includes(e.value))p.values.push(e.value);
  p.refs.push(events.indexOf(e));
 }
 const intervals=periods.map((p,i)=>({from:new Date(p.start).toISOString(),until:periods[i+1]?new Date(periods[i+1].start).toISOString():null,
  status:p.values.length>1?'conflict':p.values[0]===null?'revoked':'stated',values:p.values,events:p.refs}));
 const current=intervals.filter(p=>day(Date.parse(p.from))<=as_of).at(-1);
 const status=warnings.size?'review':current?.status||'unknown';
 return {fact,as_of,known_on,scope:'returned_chat_revisions',scanned,status,
  value:status==='stated'?current.values[0]:null,warnings:[...warnings],review,events,intervals};
}
