import {hash} from './atlas-extract.mjs';
import {mask} from './secrets.mjs';

const norm=s=>String(s||'').normalize('NFC').replace(/\s+/g,' ').trim();
const group=(items,key)=>{
 const m=new Map();
 for(const x of items){const k=key(x);if(!m.has(k))m.set(k,[]);m.get(k).push(x);}
 return [...m.values()];
};
export function factScope(r){
 // Never coalesce identical words in different deals, documents or contexts.
 if(!r.projectId?.startsWith('project:')||r.status==='document'||r.context?.length||r.type!=='fact'||!r.value||!r.field||!r.subject||r.subject==='self')return;
 if(!['database','budget','deadline','owner','region','storage','cache'].includes(r.field))return;
 return hash(r.projectId,norm(r.subject),r.field,norm(r.value),norm(r.quote));
}
export function changePaths(threads){
 return threads.flatMap(d=>{
  const revisions=d.points.filter(p=>p.kind==='update'||p.kind==='cancel');
  if(!revisions.length)return [];
  const steps=d.points.filter(p=>p.kind!=='question').map(p=>({kind:p.kind,quote:p.quote,date:p.time?.slice(0,10),index:p.index}));
  return [{id:d.id,title:d.title,projectId:d.projectId,project:d.project,date:d.date,steps}];
 });
}
export function timelines(pages){
 const entries=pages.flatMap(p=>p.refs.filter(r=>factScope(r)||r.origin==='dialogue'&&r.literal&&r.projectId?.startsWith('project:')));
 const result=[];
 for(const items of group(entries,r=>hash(r.projectId,norm(r.subject),r.field))){
  if(new Set(items.map(x=>norm(x.value))).size<2)continue;
  const [first]=items;
  result.push({subject:first.subject,field:first.field,project:first.project,projectId:first.projectId,
   events:items.sort((a,b)=>String(b.time||b.date||'').localeCompare(String(a.time||a.date||'')))});
 }
 return result;
}
const themes=[
 ['Договоры и оплата',/договор|предоплат|оплат[ауые]|сч[её]т на|рассрочк|плат[её]ж/iu],
 ['Продажи и переговоры',/возражен|переговор|продаж|коммерческ\p{L}* предложен|лидогенерац|закрыти\p{L}* сделк/iu],
 ['Дизайн и презентации',/дизайн|слайд|презентац|прототип|макет/iu],
 ['Интеграции',/интеграц|синхрониз|webhook|\b(?:api|mcp|oauth|crm)\b/iu],
 ['Развёртывание',/депло|сервер|разверн|разв[её]ртыван|docker|хостинг/iu],
 ['Реестры и льготы',/реестр|аккредитац|сколково|льгот/iu],
 ['Поиск и качество данных',/дубликат|индексац|дедуплик|провер\p{L}* достоверн|поиск\p{L}* по/iu]
];
export function patterns(dialogues){
 const result=[];
 for(const [label,re] of themes){
  const found=[];
  for(const d of dialogues){
   if(!d.projectId?.startsWith('project:'))continue;
   const point=d.points.find(p=>!['question','cancel','discussion'].includes(p.kind)&&!d.history.includes(p.quote)&&re.test(p.quote));
   if(point)found.push({id:d.id,title:d.title,projectId:d.projectId,project:d.project,date:point.time?.slice(0,10)||d.date,quote:point.quote});
  }
  const projects=group(found,r=>r.projectId).filter(g=>new Set(g.map(r=>norm(r.quote))).size>=2);
  if(projects.length>=2)result.push({label,projects:projects.map(g=>({id:g[0].projectId,label:g[0].project,count:g.length,examples:[g[0],g.find(r=>norm(r.quote)!==norm(g[0].quote))]}))});
 }
 return result;
}
export function dossier(threads,highlights){
 const all=threads.flatMap(d=>d.points.map(p=>({id:d.id,title:d.title,date:p.time?.slice(0,10)||d.date,project:d.project,quote:p.quote,kind:p.kind,prior:d.history.includes(p.quote)})));
 const mapped={user_goal:'goal',user_request:'request',accepted_decision:'discussion',user_reported_action:'action'};
 for(const h of highlights)if(!all.some(x=>x.id===h.id&&x.quote===h.quote))all.push({...h,kind:mapped[h.kind]});
 const sections=[];
 const seen=new Set();
 for(const [label,kinds] of [['Цели',['goal']],['Требования и пожелания',['constraint','request']],['О чём сообщили',['action']],['Что менялось',['cancel','update']],['Что обсуждали',['decision','discussion']]]){
  const matches=all.filter(x=>!x.prior&&kinds.includes(x.kind)&&!seen.has(norm(x.quote))).sort((a,b)=>String(b.date||'').localeCompare(String(a.date||'')));
  const entries=group(matches,x=>norm(x.quote)).map(refs=>{
   seen.add(norm(refs[0].quote));
   return {quote:refs[0].quote,refs:group(refs,r=>r.id).map(g=>g[0])};
  });
  if(entries.length)sections.push({label,entries});
 }
 return sections;
}

// Corrections only change the navigation label. The source and entity identity
// remain independent. Names of people are never propagated by spelling.
export function aliasKey(r){
 return r.type==='company'&&r.projectId?.startsWith('project:')?hash('company-alias',r.projectId,norm(r.subject)):null;
}
export function correctLabel(owner,uid,value){
 const row=owner.rows().find(x=>x.uid===uid),key=row&&aliasKey(row);
 if(!key||typeof value!=='string')throw Error('Нужно упоминание компании в проекте');
 const label=norm(value);
 if(label.length>70||mask(label)!==label||label&&!/^[\p{L}\d][\p{L}\d .&+-]*$/u.test(label))throw Error('Проверьте название компании');
 owner.pref(key,label===row.subject?'':label);
 return {ok:true};
}
export function searchPlan(query,mode){
 const literal=/["«»]|\s\|\|\s|^[\w.-]+(?:\/[\w.-]+)+$|^[\p{L}]{1,10}[-_]\d+/u.test(query);
 return {literal,channel:literal?'strict':mode!=='local'&&query.length<=512?'hybrid':'question'};
}
export function matchingThreads(query,threads){
 const terms=s=>new Set((s.toLowerCase().match(/[\p{L}\d]{3,}/gu)||[]).filter(w=>!['что','как','для','мой','про','это','или','все','мне','где','было','мои','проект','решили','какие','когда','который','почему'].includes(w)).map(w=>w.slice(0,7)));
 const queryWords=terms(query),out=[];
 if(!queryWords.size)return out;
 for(const d of threads){
  let best;
  for(const p of d.points){
   if(d.history.includes(p.quote)||p.kind==='question')continue;
   const words=terms(p.quote),names=terms(d.project+' '+d.title);
   const count=[...queryWords].filter(w=>words.has(w)).length;
   if(!count)continue;
   const score=count+[...queryWords].filter(w=>names.has(w)).length*.4;
   if(!best||best.score<score)best={score,id:d.id,title:d.title,date:d.date,excerpt:p.quote};
  }
  if(best)out.push(best);
 }
 return out.sort((a,b)=>b.score-a.score).slice(0,8);
}
