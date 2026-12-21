import test from 'node:test';
import assert from 'node:assert/strict';
import {BrainStore} from './store.mjs';
import {freezeSource,reviewPacket,validateReview} from './card-packets.mjs';
import {cardOutputSchema} from './card-output-schema.mjs';
import {discoverFacts,cardFacts} from './lib/fact-extraction.mjs';
import {dialogueText} from './lib/dialogue-evidence.mjs';
import {factHistory} from './lib/fact-history.mjs';
import {changeRecords} from './record-deletion.mjs';

const quote='Бренд Vega теперь использует палитру Океан.';
const candidate={unit_id:'u1',subject:'Vega',field:'palette',value:'Океан',kind:'change',quote};
function setup(t){
 const store=new BrainStore(':memory:');
 t.after(()=>store.close());
 const add=text=>{
  const messages=[{id:'a',role:'assistant',text:quote},{id:'u',role:'user',text,time:'2025-01-03T08:00:00Z'}];
  const row={provider:'demo',external_id:'one',title:'Vega',body:messages.map(m=>m.text).join('\n'),messages};
  const {id,revision}=store.ingest(row);
  const snap=freezeSource({...row,id,revision},{messages:JSON.stringify(messages)});
  return {id,revision,snap,packet:reviewPacket(snap,0),messages};
 };
 const find=()=>store.search('Vega',{mode:'question'});
 return {store,add,find,discover:()=>discoverFacts(store,find()).candidates};
}
test('verified user proposal is discoverable, old revisions and deleted chats cannot contribute',t=>{
 const {store,add,find,discover}=setup(t);
 const {id,revision,snap,packet,messages}=add('🎨 После встречи. '+quote);
 const schema=cardOutputSchema(packet);
 assert.deepEqual(schema.properties.facts.items.properties.unit_id.enum,['u1']);
 const response={disposition:'card',title:'Оформление',questions:[],keywords:[],uncertainties:[],
 items:[{kind:'accepted_decision',text:'Палитра бренда',evidence:[{unit_id:'u1',role:'user',quote}]}],
 facts:[candidate,{...candidate,value:'Лес'},{...candidate,unit_id:'u0'}]};
 const {card}=validateReview(response,snap,0);
 assert.equal(card.facts.length,1);
 store.attachCards(id,revision,[{key:'full',payload:card,reviewed_at:'2025-01-04'}],card.sha256);
 const [fact]=discover();
 assert.equal(discoverFacts(store,find(),{known_on:'2024-12-01'}).candidates.length,0);
 assert.equal(fact.status,'review');
 assert.equal(fact.evidence.message_id,'u');
 assert.equal(dialogueText(messages).slice(fact.evidence.offset,fact.evidence.offset+quote.length),quote);
 const timeline=factHistory(store,{fact:'Vega / palette'},find());
 assert.equal(timeline.status,'review');
 assert.equal(timeline.review[0].proposed_value,'Океан');
 assert.equal(timeline.value,null);
 const old=find();
 add('Для проекта Vega выбрали SQLite.');
 assert.equal(discoverFacts(store,old).candidates.length,0);
 assert.deepEqual(discover().map(f=>f.value),['SQLite']);
 changeRecords(store,{forget:[store.detail(id)]});
 assert.equal(discover().length,0);
});
test('malformed facts, numeric substrings, repeated quotes and negative statements are not trusted',t=>{
 const {add}=setup(t);
 const {packet}=add(quote);
 for(const f of [null,{}, {...candidate,subject:'Veg'}, {...candidate,field:'x/y'}, {...candidate,quote:'Вымышленная Vega Океан'}]){
  assert.deepEqual(cardFacts({disposition:'card',facts:[f]},packet),[]);
 }
 for(const text of ['Vega первая партия 1500 штук','Vega не закупает 500 штук','Vega закупает 500 штук?']){
  const f={...candidate,quote:text,field:'count',value:'500'};
  assert.deepEqual(cardFacts({disposition:'card',facts:[f]},add(text).packet),[]);
 }
 assert.deepEqual(cardFacts({disposition:'card',facts:[candidate]},add(quote+' '+quote).packet),[]);
});
test('automatic extraction from prose updates current decisions with literal Unicode offsets',t=>{
 const {add,store,find,discover}=setup(t);
 const {messages}=add('🧩 Новости. За проект Vega отвечает Анна.\nБюджет Vega составил 200.50 EUR.');
 const facts=discover();
 assert.deepEqual(facts.map(f=>f.value),['Анна','200.50 EUR']);
 for(const {evidence:e} of facts)assert.equal(dialogueText(messages).slice(e.offset,e.offset+e.quote.length),e.quote);
 assert.equal(factHistory(store,{fact:'Vega / owner'},find()).value,'Анна');
 add('🧩 Новости. Теперь за проект Vega отвечает Олег.');
 assert.equal(factHistory(store,{fact:'Vega / owner'},find()).value,'Олег');
 add('Пример сообщения. За проект Vega отвечает Игорь.');
 assert.equal(discover().length,0);
 assert.equal(factHistory(store,{fact:'Vega / owner'},find()).value,null);
});
test('activities are attributed reports, never single-valued profile changes',t=>{
 const {store,add,find,discover}=setup(t);
 const {messages}=add('🎉 День удался. Кстати, я купил велосипед. I have been learning Spanish. I might buy a house. Я не купил билет.');
 const found=discover();
 assert.deepEqual(found.map(f=>f.field),['purchase','activity']);
 const full=dialogueText(messages);
 for(const f of found){
  assert.equal(f.status,'review');
  assert.equal(f.kind,'report');
  assert.equal(f.evidence.quote,full.slice(f.evidence.offset,f.evidence.offset+f.evidence.quote.length));
  assert.equal(factHistory(store,{fact:'self / '+f.field},find()).status,'unknown');
 }
});
test('new employer replaces the old one only on an explicit transition',t=>{
 const {store,add,find}=setup(t);
 const read=()=>factHistory(store,{fact:'self / employer'},find());
 add('Я работаю в Альфа.');
 assert.equal(read().value,'Альфа');
 add('Я теперь работаю в Бета.');
 assert.equal(read().value,'Бета');
 add('Я работаю в Бета. Я уволился.');
 assert.equal(read().status,'review');
 assert.equal(read().value,null);
});

test('rejects cropped conditions and denials even outside the proposed quote',t=>{
 const {add}=setup(t);
 for(const [text,fragment,value] of [
  ['Если одобрят заявку, бюджет Vega составит 100 EUR.','бюджет Vega составит 100 EUR','100 EUR'],
  ['We ruled out PostgreSQL for Vega.','PostgreSQL for Vega','PostgreSQL'],
  ['Vega uses Amber only if approved.','Vega uses Amber','Amber'],
  ['Vega uses Amber?','Vega uses Amber','Amber'],
  ['Отказались от Redis для Vega.','Redis для Vega','Redis'],
  ["We didn't choose Amber for Vega.",'Amber for Vega','Amber'],
  ['Vega uses Amber. That was rejected.','Vega uses Amber','Amber']
 ]){
  assert.deepEqual(cardFacts({disposition:'card',facts:[{...candidate,quote:fragment,value}]},add(text).packet),[],text);
 }
});
test('facts require an affirmative card and must not bypass failed evidence checks',t=>{
 const {add}=setup(t),{snap}=add(quote);
 const v={title:'Vega',items:[],questions:[],keywords:[],facts:[candidate],disposition:'card'};
 assert.equal(validateReview(v,snap,0).card.facts?.length,1);
 assert.equal(validateReview({...v,disposition:'no-useful-content'},snap,0).card.facts,undefined);
 assert.ok(validateReview({...v,disposition:'needs-manual-review'},snap,0).manual);
 assert.equal(validateReview({...v,facts:[{...candidate,value:'Red'}]},snap,0).card.empty_review,true);
 assert.throws(()=>validateReview({...v,items:[{kind:'accepted_decision',text:'Value',evidence:[]}]},snap,0));
});

test('checks context in other windows and stored cards without suppressing independent questions',t=>{
 const {add,store,discover,find}=setup(t);
 const {snap}=add('Не будем спорить. '+quote+' Когда релиз?');
 const response={title:'Vega',items:[],questions:[],keywords:[],facts:[candidate],disposition:'card'};
 assert.equal(validateReview(response,snap,0).card.facts.length,1);
 const long=add('Если одобрят заявку, '+'обсуждаем '.repeat(1400)+' '+quote);
 assert.ok(long.snap.ranges.length>1);
 assert.equal(validateReview(response,long.snap,long.snap.ranges.length-1).card.facts,undefined);
 const row=add('Если дадут разрешение,\nЗа проект Vega отвечает Анна.');
 const proposal={...candidate,field:'owner',value:'Анна',quote:'За проект Vega отвечает Анна.',message_id:'u'};
 const card=validateReview({...response,facts:[]},row.snap,0).card;
 store.attachCards(row.id,row.revision,[{key:'full',payload:{...card,facts:[proposal]},reviewed_at:'2025-01-04'}],card.sha256);
 assert.deepEqual(discover(),[]);
 assert.equal(factHistory(store,{fact:'Vega / owner'},find()).value,null);
});
