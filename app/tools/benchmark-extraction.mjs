import {BrainStore} from '../store.mjs';
import {factHistory} from '../lib/fact-history.mjs';
import {dialogueText} from '../lib/dialogue-evidence.mjs';
import assert from 'node:assert/strict';
const cases=[
 ['database','SQLite','Подвели итоги. Для проекта Atlas выбрали SQLite. Релиз завтра.'],
 ['database','Redis','По проекту Atlas мы решили использовать Redis.'],
 ['database','PostgreSQL','Для проекта Atlas выбрали SQLite.','Новости за неделю. Atlas теперь работает на PostgreSQL.'],
 ['database','Redis','Для проекта Atlas выбрали SQLite.','Переехали на Redis.'],
 ['database','MySQL','Update from the team. We switched to MySQL for Atlas. All tests passed.'],
 ['database','SQLite','Atlas now runs on SQLite.'],
 ['database','DuckDB','We chose SQLite for Atlas.','Migrated to DuckDB.'],
 ['database','Redis','Небольшое уточнение. Для проекта Atlas выбрали SQLite.','Поправка: для проекта Atlas выбрали Redis.'],
 ['budget','500 EUR','У нас новости. Бюджет Atlas составил 500 EUR.'],
 ['budget','800 USD','Atlas budget is 100 USD.','After the call. Atlas budget changed to 800 USD.'],
 ['budget','150000 рублей','На Atlas выделили 150000 рублей.'],
 ['owner','Ирина','Вопрос закрыт. За проект Atlas отвечает Ирина.'],
 ['owner','Alex','Alex is now responsible for Atlas.'],
 ['owner','Олег','За проект Atlas отвечает Ирина.','Теперь за проект Atlas отвечает Олег.'],
 ['region','Казань','Проект Atlas перенесли в Казань.'],
 ['deadline','2027-04-15','Срок сдачи Atlas перенесли на 2027-04-15.'],
 ['deadline','2027-05-01','The deadline for Atlas is 2027-05-01.'],
 ['database',null,'Может, для проекта Atlas выбрали SQLite?'],
 ['database',null,'Для проекта Atlas не выбрали SQLite.'],
 ['database',null,'Идея для Atlas.',{role:'assistant',text:'Для проекта Atlas выбрали SQLite.'}],
 ['database',null,'Для проекта Atlas выбрали SQLite.','Для проекта Beta выбрали MySQL.','Переехали на Redis.'],
 ['database',null,'Для проекта Atlas выбрали SQLite.','Нет, я передумал.'],
 ['budget',null,'Если согласуют, бюджет Atlas составит 100 EUR.'],
 ['owner',null,'За проект Atlas отвечает Ирина?'],
 ['database',null,'Цитата: «Для проекта Atlas выбрали SQLite».'],
 ['database',null,'Предлагаю подумать. We could use Redis for Atlas.'],
 ['database',null,'Для проекта Atlas выбрали SQLite.','Для проекта Atlas выбрали Redis.'],
 ['database','SQLite','Протестировали все базы, для Atlas в сухом остатке остаётся ровно один вариант — SQLite.'],
 ['owner','Оля','Вести Atlas доверили Оле, она согласилась.'],
 ['region','Perm','We moved Atlas to Perm last week.']
];
const rows=[];
for(const [field,expected,...lines] of cases){
 const db=new BrainStore(':memory:');
 try{
  const messages=lines.map((v,i)=>({id:String(i),role:v.role||'user',text:v.text||v,time:'2025-02-0'+(i+1)+'T12:00:00Z'}));
  const {revision,id}=db.ingest({provider:'demo',external_id:'one',title:'Atlas',body:messages.map(m=>m.text).join('\n'),messages});
  const hits=db.search('Atlas',{mode:'question',limit:8});
  const h=factHistory(db,{fact:'Atlas / '+field,as_of:'2025-04-01',known_on:'2025-04-01'},hits);
  const text=dialogueText(messages);
  for(const {evidence:e} of h.events){
   assert.equal(e.id,id);assert.equal(e.revision,revision);assert.equal(e.role,'user');
   assert.equal(text.slice(e.offset,e.offset+e.quote.length),e.quote);
   assert.equal(messages[Number(e.message_id)].role,'user');
  }
  rows.push({field,lines,expected,actual:h.value,status:h.status,events:h.events.length});
 }finally{db.close();}
}
const summary={cases:rows.length,positive:rows.filter(r=>r.expected).length,correctPositive:rows.filter(r=>r.expected&&r.actual===r.expected).length,unsafe:rows.filter(r=>r.actual&&r.actual!==r.expected).length,abstainedNegative:rows.filter(r=>!r.expected&&!r.actual).length,citations:rows.reduce((n,r)=>n+r.events,0)};
console.log(JSON.stringify({summary,rows},null,2));
