import test from 'node:test';
import assert from 'node:assert/strict';
import {BrainStore} from './store.mjs';
import {changeRecords} from './record-deletion.mjs';
import {Atlas} from './lib/atlas.mjs';
import {RecordViews} from './record-view.mjs';
import {factHistory} from './lib/fact-history.mjs';
import {dialogueText} from './lib/dialogue-evidence.mjs';
import {buildDialogue} from './lib/dialogue-index.mjs';

const a='Для проекта Atlas выбрали SQLite.',b='Переехали на Redis.';
const goal='Хочу создать проект Vega для автоматизации отчётов.';
const choice='Для отчётов Vega всегда используем только исходные документы.';
const reply=text=>({role:'assistant',text});
function make(lines){
 return lines.map((v,i)=>({id:'m'+i,role:'user',time:new Date(Date.UTC(2025,0,i+1)).toISOString(),...(typeof v==='string'?{text:v}:v)}));
}
function fixture(t,lines,{requestJSON,cards=false}={}){
 const s=new BrainStore(':memory:');t.after(()=>s.close());
 const atlas=new Atlas(s,new RecordViews(s),{requestJSON});atlas.pref('archive','on');
 const ingest=lines=>{
  const messages=make(lines);
  const x=s.ingest({kind:'chat',provider:'demo',external_id:'one',title:'Atlas',source_date:'2026-03-01',messages,body:dialogueText(messages)});
  if(cards)s.db.prepare("insert or replace into cards(source_id,revision,card_key,payload,reviewed_at,original_hash) values(?,?,'full','{}','2026','hash')").run(x.id,x.revision);
  while(atlas.step()){}
  return x;
 };
 const hit=ingest(lines);
 const read=(field='database',opts={})=>factHistory(s,{fact:'Atlas / '+field,known_on:'2026-01-01',as_of:'2026-01-01',...opts},{total:1,results:[hit]});
 return {s,atlas,hit,read,ingest};
}
for(const [field,lines,value] of [
 ['database',[a,b],'Redis'],
 ['database',['We chose SQLite for Atlas.',reply('Noted.'),'Migrated to DuckDB.'],'DuckDB'],
 ['database',[a,reply('Хорошо.'),b,'Теперь используем PostgreSQL.'],'PostgreSQL'],
 ['budget',['Бюджет Atlas составил 300 EUR.','Бюджет теперь 500 EUR.'],'500 EUR'],
 ['owner',['За проект Atlas отвечает Михаил.','Теперь отвечает Ирина.'],'Ирина'],
 ['deadline',['Срок сдачи Atlas перенесли на 2026-02-01.','Срок перенесли на 2026-03-01.'],'2026-03-01']
])test('follow-up with original evidence · '+value,t=>{
 const {read,atlas}=fixture(t,lines);
 const h=read(field);
 assert.equal(h.value,value);
 const last=h.events.at(-1),text=dialogueText(make(lines));
 assert(last.support.length);
 for(const e of [last.evidence,...last.support]){
  assert.equal(e.role,'user');assert.equal(text.slice(e.offset,e.offset+e.quote.length),e.quote);
 }
 const pages=atlas.report().library.pages;
 assert(pages.some(x=>x.value===value&&x.context?.length));
 assert(!pages.some(x=>x.quote===lines[0]));
});
for(const [i,lines] of [
 [a,'Для проекта Beta выбрали MySQL.',b],
 [a,reply('А что с проектом Beta?'),b],
 [a,'Перейдём к другому вопросу.',b],
 [a,'Если дадут доступ, перейдём к миграции.',b],
 [a,'Для проекта Atlas выбрали MySQL.',b],
 [a,{text:b,time:null}],[a,{text:b,time:'2024-01-01'}],
 [a,'Переехали на Redis, если получится.'],
 [a,'Переехали на Redis?'],[a,'Переехали на Redis. Но я передумал.'],
 [a,'Переехали на Redis или DuckDB.'],[a,'Переехали на Redis.','Нет, я передумал.']
].entries())test('requires review instead of guessing · '+i,t=>{
 const {read,atlas}=fixture(t,lines);
 assert.equal(read().value,null);
 assert(!atlas.report().library.pages.some(x=>x.value==='Redis'));
});
test('a passive echo does not transfer authorship',t=>{
 const {read}=fixture(t,[a,reply(a),b]);
 const h=read();
 assert.equal(h.value,'Redis');
 assert.deepEqual(h.events.map(e=>e.evidence.message_id),['m0','m2']);
 assert.equal(h.events.at(-1).support[0].message_id,'m0');
});
test('a change with no clear scope must not leave the previous update current',t=>{
 const {atlas,read}=fixture(t,[a,b,'Поговорим о другом проекте.','Переехали на DuckDB.']);
 assert.equal(read().status,'review');
 assert(!atlas.context('Atlas',[]).evidence.some(x=>x.origin==='dialogue'));
});
test('no decision from a roleplay, a pasted speaker or a different chat',t=>{
 const x=fixture(t,[a,reply('Понял.')]);
 const y=fixture(t,[b]);
 assert.equal(x.read().value,'SQLite');assert.equal(y.read().value,null);
 assert(!buildDialogue(make(['Спикер 1: '+a,b])).updates.length);
 assert(!buildDialogue(make([reply(a),b])).updates.length);
});
test('time slices and role attribution',t=>{
 const conflict=fixture(t,[a,reply(b),b]);
 assert.equal(conflict.read().status,'review');
 const {read}=fixture(t,[a,reply('Понял.'),b]);
 assert.equal(read('database',{known_on:'2025-01-02'}).value,'SQLite');
 assert.equal(read('database',{as_of:'2025-01-02'}).value,'SQLite');
 assert.equal(read().value,'Redis');
 assert.equal(read().events.at(-1).evidence.message_id,'m2');
});
test('later updates and withdrawal cannot become active decisions',t=>{
 const {atlas}=fixture(t,[a,b,'Перешли на DuckDB.','Отменяю.']);
 assert(!atlas.context('Atlas',[]).evidence.some(x=>x.context?.length));
 assert(atlas.report().library.dialogues.length===1);
});
test('timeline handles long conversations, role boundaries and source removal',t=>{
 const lines=[goal,...Array.from({length:80},()=>reply('Для проекта Atlas выбрали SQLite.')),choice];
 const {atlas,hit,s}=fixture(t,lines);
 const d=atlas.act({action:'dialogue',uid:hit.id});
 assert.deepEqual(d.points.map(p=>p.index),[0,81]);
 assert.equal(d.turns,82);
 assert.equal(d.points[1].quote,choice);
 changeRecords(s,{forget:[{id:hit.id,revision:hit.revision}]});
 assert.equal(s.db.prepare('select count(*) n from dialogue_maps').get().n,0);
 assert.throws(()=>atlas.act({action:'dialogue',uid:hit.id}));
});
test('safe excerpt selection excludes unsafe content even in the middle',()=>{
 const d=buildDialogue(make([goal,reply(a),'Пароль для Vega крайне важен, его нужно хранить здесь.','Если согласуют, используем другой проект.','«Проект Vega утвердили.»','Спикер 1: Нужно делать отчёты каждый день.',choice]));
 assert.deepEqual(d.points.map(x=>x.quote),[goal,choice]);
});
test('contextual review is scoped to card, version, user quotes and source order',async t=>{
 let sent=0;
 const {atlas,hit,ingest}=fixture(t,[goal,reply('Предлагаю мою версию.'),choice],{cards:true,requestJSON:async({candidates})=>{
  sent++;assert.equal(candidates.length,1);
  assert.deepEqual(candidates[0].before,[goal]);
  assert.deepEqual(candidates[0].after,[]);
  assert.equal(candidates[0].quote,choice);
  return {value:{checks:[{index:0,type:'decision',accept:true,summary:choice}]}};
 }});
 assert.equal(atlas.context('Vega',[]).evidence.length,0);
 await atlas.knowledge.review();assert.equal(sent,1);
 const r=atlas.context('Vega',[]).evidence.find(x=>x.origin==='dialogue');
 assert.equal(r.context[0].quote,goal);
 atlas.act({action:'state',uid:r.uid,value:'dismissed'});
 assert(!atlas.report().library.dialogues.some(d=>d.id===hit.id));
 assert(!atlas.context('Vega',[]).evidence.length);
 ingest(['Совершенно другой текст.']);assert(!atlas.rows().some(x=>x.origin==='dialogue'));
});
test('no paid contextual review without a card or with a paused queue',async t=>{
 const x=fixture(t,[goal,choice]);
 assert(x.atlas.rows().some(x=>x.origin==='dialogue'));
 assert.equal(x.atlas.knowledge.candidates().length,0);
 const y=fixture(t,[goal,choice],{cards:true});
 y.atlas.pref('archive','off');
 assert.equal(await y.atlas.knowledge.review(),false);
});
test('the same sentence in an edited conversation requires new evidence',async t=>{
 let resolve;
 const {atlas,ingest,s}=fixture(t,[goal,choice],{cards:true,requestJSON:()=>new Promise(r=>resolve=r)});
 const pending=atlas.knowledge.review();
 ingest(['Хочу новый модуль Vega для другой компании.',choice]);
 resolve({value:{checks:[{index:0,type:'decision',accept:true,summary:choice}]}});
 await pending;
 assert.equal(s.db.prepare('select count(*) n from knowledge_reviews').get().n,0);
 assert(!atlas.context('Vega',[]).evidence.length);
});

for(const text of ['Отменяем.','Отменяю это решение.','Мы передумали.','Я отзываю решение.','Cancel that.','We cancelled the migration.']){
 test('withdrawal agrees across history and memory · '+text,t=>{
  const {read,atlas}=fixture(t,[a,b,text]);
  const h=read();
  assert.equal(h.value,null);assert.equal(h.status,'review');
  assert.equal(h.review[0].quote,text);
  assert.equal(read('database',{known_on:'2025-01-02'}).value,'Redis');
  assert(!atlas.context('Atlas',[]).evidence.some(x=>x.origin==='dialogue'));
 });
}
test('an assistant cannot revoke a user decision',t=>{
 const {read,atlas}=fixture(t,[a,b,reply('Отменяем.')]);
 assert.equal(read().value,'Redis');assert(atlas.context('Atlas',[]).evidence.some(x=>x.origin==='dialogue'));
});
test('an unsafe follow-up on another field also blocks a stale answer',t=>{
 const {read}=fixture(t,['Бюджет Atlas составил 300 EUR.','Бюджет теперь 500 EUR, если согласуют.']);
 assert.equal(read('budget').status,'review');assert.equal(read('budget').value,null);
});

test('temporary errors split work, keep all evidence and retry the failed item last',async t=>{
 const sizes=[];
 const {atlas,s}=fixture(t,[goal,choice],{cards:true,requestJSON:async({candidates})=>{
  sizes.push(candidates.length);
  if(sizes.length<=3)throw Error('Provider (503)');
  return {value:{checks:candidates.map(({index,quote})=>({index,accept:true,type:'decision',summary:quote}))}};
 }});
 for(let i=1;i<4;i++){
  const messages=make([goal,choice]);
  const x=s.ingest({kind:'chat',provider:'demo',external_id:'batch-'+i,title:'Vega',messages,body:dialogueText(messages)});
  s.db.prepare("insert into cards(source_id,revision,card_key,payload,reviewed_at,original_hash) values(?,?,'full','{}','2026','hash')").run(x.id,x.revision);
 }
 while(atlas.step()){}
 const k=atlas.knowledge,reviewed=()=>s.db.prepare('select count(*) n from knowledge_reviews').get().n;
 for(let i=0;i<3;i++){
  k.next=0;await k.review();assert.equal(reviewed(),0);
  assert(k.next>Date.now());assert.equal(await k.review(),false);
 }
 assert.deepEqual(sizes,[4,2,1]);assert.equal(k.delayed.size,1);
 for(let i=0;i<2;i++){k.next=0;await k.review();}
 assert.equal(reviewed(),3);
 for(const id of k.delayed.keys())k.delayed.set(id,Date.now()-1);
 k.next=0;await k.review();assert.equal(reviewed(),4);assert.equal(k.error,'');
});
test('a rate limit keeps the long pause and unchanged batch',async t=>{
 const {atlas}=fixture(t,[goal,choice],{cards:true,requestJSON:async()=>{throw Error('Provider (429)')}});
 const k=atlas.knowledge;await k.review();
 assert.equal(k.batch,8);assert(k.next>Date.now()+110000);assert.equal(k.delayed.size,0);
});
