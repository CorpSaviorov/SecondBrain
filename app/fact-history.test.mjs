import test from 'node:test';
import assert from 'node:assert/strict';
import {BrainStore} from './store.mjs';
import {factHistory} from './lib/fact-history.mjs';
import {dialogueText} from './lib/dialogue-evidence.mjs';
const a='Для проекта Атлас выбрали SQLite',b='Для проекта Атлас выбрали Redis';
const march='2025-03-01',feb='2025-02-01',jan='2025-01-01';
function setup(t){
 const store=new BrainStore(':memory:');
 t.after(()=>store.close());
 const add=(id,...lines)=>{
  const messages=lines.map(([time,text,role='user'],i)=>({id:String(i),role,text,time}));
  store.ingest({provider:'demo',external_id:id,title:'Атлас',body:messages.map(x=>x.text).join('\n'),messages,source_date:'2025-06-01'});
  return messages;
 };
 const find=()=>store.search('Атлас',{mode:'question',limit:8});
 const read=(opts={},hits=find())=>factHistory(store,{fact:'Атлас / database',as_of:march,known_on:march,...opts},hits);
 return {store,add,find,read};
}
test('effective day and message cutoff are independent, with half-open periods',t=>{
 const {add,read}=setup(t);
 const messages=add('a',[jan,a],[march,'С 2025-02-01 для проекта Атлас перешли на Redis.']);
 assert.equal(read({as_of:'2024-12-31'}).status,'unknown');
 assert.equal(read({as_of:jan}).value,'SQLite');
 assert.equal(read({as_of:feb,known_on:feb}).value,'SQLite');
 const state=read({as_of:feb});
 assert.equal(state.value,'Redis');
 assert.equal(state.intervals[0].until,state.intervals[1].from);
 for(const {evidence:e} of state.events)assert.equal(dialogueText(messages).slice(e.offset,e.offset+e.quote.length),e.quote);
});
test('correction changes the original period, preserving later changes and original quotes',t=>{
 const {add,read}=setup(t);
 add('a',[jan,a],[feb,'Изменение: Атлас / database = PostgreSQL'],[march,'Поправка: с 2025-01-01 '+b]);
 assert.equal(read({as_of:jan,known_on:feb}).value,'SQLite');
 const corrected=read({as_of:jan});
 assert.equal(corrected.value,'Redis');
 assert.equal(corrected.events[0].corrected_by,2);
 assert.equal(corrected.events[2].corrects,0);
 assert.equal(corrected.events[0].evidence.quote,a);
 assert.equal(read().value,'PostgreSQL');
});
test('conflicts stay unresolved until a change, independent of hit order',t=>{
 const {add,read,find}=setup(t);
 add('one',[jan,a]);add('two',[feb,b]);
 const hits=find(),r=read({},hits);
 assert.equal(r.status,'conflict');assert.equal(r.value,null);
 assert.deepEqual(read({},{...hits,results:hits.results.reverse()}),r);
 add('three',[march,'Для проекта Атлас теперь используем DuckDB']);
 assert.equal(read().value,'DuckDB');
 assert.equal(read({as_of:feb}).status,'conflict');
});
test('revocation, proposals, other projects, unrelated fields and simultaneous changes',t=>{
 const {add,read}=setup(t);
 add('a',[jan,a],[feb,b,'assistant'],[feb,b,'tool'],[feb,'Для проекта Вега выбрали Redis'],[feb,'Бюджет Атлас составил 500 рублей'],[march,'Отмена: Атлас / database']);
 assert.equal(read({as_of:feb}).value,'SQLite');
 assert.equal(read().status,'revoked');
 assert.equal(read({fact:'Атлас / budget'}).value,'500 рублей');
 add('b',[march,'Изменение: '+a]);
 assert.equal(read().status,'conflict');
});
test('stale or partial sources, uncertainty and missing dates never yield a current value',t=>{
 const {add,read,find}=setup(t);
 add('a',[jan,a]);
 const old=find();
 assert.equal(read({},{...old,total:9}).status,'review');
 for(const line of [[null,b],[feb,b+'?'],[feb,'Для проекта Атлас не выбрали SQLite'],[feb,'Нет, я передумал.'],[feb,'С 2025-02-30 '+b]]){
  add('a',[jan,a],line);
  assert.equal(read().status,'review',line[1]);
  assert.equal(read().value,null);
 }
 assert.equal(read({},old).status,'review');
 assert.throws(()=>read({as_of:'2025-02-30'}));
 assert.throws(()=>read({fact:'Атлас'}));
});
test('corrections never silently retarget another chat, timestamps follow Moscow days',t=>{
 const {add,read}=setup(t);
 add('a',['2025-01-31T21:00:00Z',a]);
 assert.equal(read({as_of:'2025-01-31'}).status,'unknown');
 assert.equal(read({as_of:feb}).value,'SQLite');
 add('b',[march,'Поправка, '+b]);
 assert.equal(read().status,'review');
});
test('a change with no project cannot silently leave the original database current',t=>{
 const {add,read}=setup(t);
 add('a',[jan,'В Атлас в итоге остановились на SQLite'],[feb,'Переехали на Redis']);
 assert.equal(read({known_on:jan}).value,'SQLite');
 assert.equal(read().status,'review');
 assert.equal(read().value,null);
 assert.equal(read().review[0].quote,'Переехали на Redis');
});
