import {test} from 'node:test';
import assert from 'node:assert/strict';
import {BrainStore} from './store.mjs';
import {RecordViews} from './record-view.mjs';
import {AttachmentIndex} from './attachment-index.mjs';

const question={mode:'question',ranking:'relevance'};
function setup(t){
 const store=new BrainStore(':memory:');
 t.after(()=>store.close());
 const put=(external_id,body,extra={})=>store.ingest({provider:'demo',external_id,body,title:'',
  source_date:'2024-01-01',messages:[{role:'user',text:body,id:'1'}],...extra});
 return {store,put};
}
test('questions combine matches, keep strict queries, require exact quoted words and bound input',t=>{
 const {store,put}=setup(t);
 const first=put('a','Выбрали SQLite для проекта Атлас.');
 put('b','Документ по проекту был обновлён.');
 const q='Какую базу выбрали для проекта Атлас?';
 assert.equal(store.search(q).total,0);
 const result=store.search(q,question);
 assert.equal(result.search_mode,'indexed-bm25-question');
 assert.equal(result.results[0].id,first.id);
 assert.equal(result.total,2);
 assert.equal(result.model_calls,0);
 assert.equal(store.search('Когда выбрали "проекта Атлас"?',question).total,1);
 assert.equal(store.search('Когда выбрали "Атлас проекта"?',question).total,0);
 assert.equal(store.search('Какая была дата у "ZX-990"?',question).total,0);
 assert.equal(store.search('Какую из '+('всех '.repeat(50))+'баз выбрали?',question).results[0].id,first.id);
 assert.throws(()=>store.search('x'.repeat(201)));
 assert.throws(()=>store.search('x'.repeat(513),question));
 assert.throws(()=>store.search(q,{mode:'invalid'}));
 assert.equal(store.search('what is the missing identifier?',question).total,0);
 assert.equal(store.search('Был ли в ней штрихкод?',question).total,0);
});
test('question filtering, pagination, alternatives and current cards use the same source boundaries',t=>{
 const {store,put}=setup(t);
 const a=put('a','Atlas storage',{source_path:'A/a.md'}),b=put('b','Atlas archive',{source_path:'B/b.md',source_date:'2025-01-01'});
 const c=put('c','Atlas storage',{provider:'email'});
 store.db.prepare("insert into mail_categories values(?, 'code', 'one-time', '2025-02-01')").run(c.id);
 const query='Where is Atlas storage? || Atlas';
 const recent=store.search(query,{...question,ranking:'recent',limit:1});
 assert.equal(recent.total,2);assert.equal(recent.results[0].id,b.id);
 assert.equal(store.search(query,{...question,ranking:'recent',offset:1}).results[0].id,a.id);
 assert.equal(store.search(query,{...question,allowed_ids:new Set([b.id])}).results[0].id,b.id);
 assert.equal(store.search(query,{...question,since:'2025-01-01'}).total,1);
 assert.equal(store.search(query,{...question,folder:'A/'}).total,1);
 assert.equal(store.search(query,{...question,provider:'email'}).total,0);
 const views=new RecordViews(store);
 assert.equal(views.records({q:'Where is Atlas?',...question}).total,2);
 store.attachCards(a.id,a.revision,[{key:'full',reviewed_at:'2025-02-01',payload:{reviewer:'test',sha256:'v',keywords:['codename Orion']}}],'v');
 assert.equal(store.search('Where was Orion?',question).results[0].match_type,'source-card');
 assert.equal(store.search('Where was "codename Orion"?',question).total,0);
 put('a','changed');
 assert.equal(store.search('Where was Orion?',question).total,0);
});
test('question snippets prefer informative terms and preserve Russian inflections',t=>{
 const {store,put}=setup(t);
 put('late','Как и где мы обсуждали это раньше? '+('Подробности. '.repeat(100))+'Подписали договоры.');
 put('other','Мы обсуждали расписание.');
 const hit=store.search('Где обсуждали сроки договора?',question).results[0];
 assert.match(hit.snippet,/Подписали договоры/);
 assert.ok(hit.match_offset>1000);
});
test('a ranked page reads full bodies only for visible results without quotes',t=>{
 const {store,put}=setup(t);
 for(let i=0;i<30;i++)put(String(i),'archive record '+i);
 let reads=0;
 store.db.function('watch_body',body=>{reads++;return body;});
 store.db.exec('ALTER TABLE versions RENAME TO original_versions; CREATE VIEW versions AS SELECT source_id,revision,watch_body(body) body FROM original_versions');
 for(const mode of ['strict','question']){
  reads=0;
  const r=store.search('archive',{mode,limit:3,offset:5});
  assert.equal(r.total,30);
  assert.equal(r.results.length,3);
  assert.equal(reads,3);
 }
});
test('only an informative attachment match can override the source snippet in a question',t=>{
 const {store,put}=setup(t);
 const a=put('a','We chose SQLite for the Atlas project.');
 const index=new AttachmentIndex(store);
 const file={id:'a1',source_id:a.id,name:'schedule.pdf'};
 store.db.prepare("insert into assets values(?,?,?,null,'application/pdf',32,'text-only','{}')").run(file.id,a.id,file.name);
 index.save(file,{kind:'pdf',text:'When is the annual conference in Helsinki?'});
 const content=store.search('When did we choose SQLite?',question).results[0];
 assert.equal(content.match_type,'content');
 assert.match(content.snippet,/SQLite/);
 const pdf=store.search('Where was the "annual conference" held?',question).results[0];
 assert.equal(pdf.attachment.id,file.id);
 assert.match(pdf.snippet,/Helsinki/);
 assert.equal(store.search('When was the "conference annual"?',question).total,0);
 assert.equal(store.search('conference || SQLite',question).total,1);
});
