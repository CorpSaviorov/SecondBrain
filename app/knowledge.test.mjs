import test from 'node:test';
import assert from 'node:assert/strict';
import {screen,edge,inspectBatch,classify,consolidate} from './lib/knowledge.mjs';
import {BrainStore} from './store.mjs';
import {RecordViews} from './record-view.mjs';
import {Atlas} from './lib/atlas.mjs';
const seed={role:'user',type:'person',subject:'Елена',field:'полномочия',value:'',quote:'Елена работает в СеверСтрой.',origin:'luna',flags:{}};
for(const [type,subject,quote,value=''] of [
 ['person','Миллионы','Ну, это Миллионы.'],
 ['person','Сколково','Да, Сколково это тоже понимает.'],
 ['person','Минпромторга','Да, Минпромторга, да.'],
 ['company','Название','Оффер для компании Название компании готов!'],
 ['company','Супер','меня зовут Виталий, компания Супер'],
 ['company','ABC-','Да, оставим ABC- общую.'],
 ['company','llm-test-2','Из llm-test-2 пришёл ответ.'],
 ['product','Node.js','Разработай структуру проекта Node.js.'],
 ['product','Apple Watch','Мой новый Apple Watch.'],
 ['product','App Store','Обсудим App Store.'],
 ['product','Docker','Напиши мне пример Docker.'],
 ['fact','мы','Мы здесь не берём предоплату','предоплату'],
 ['fact','я','Я разрешаю теперь пользоваться базой.','базой'],
 ['fact','цвет','Цвет вроде нормальный.','нормальный'],
 ['fact','доступ','Тогда можно доступ на реальных данных.','данных'],
 ['fact','модель','Если согласуют, модель использует SQLite.','SQLite'],
 ['fact','Проект','Проект не использует SQLite.','SQLite'],
 ['fact','Проект','Проект использует SQLite?','SQLite'],
 ['fact','authToken','Теперь authToken используется везде.','везде'],
 ['person','Иван','Клиент Иван работает в компании?'],
 ['person','Иван','Возможно, клиент Иван директор.'],
 ['profile','self','Сегодня купил себе новый телефон.','телефон']
])test('raw only even with positive model judgement · '+subject+' '+quote.slice(0,15),()=>{
 const item={...seed,type,subject,quote,value};
 assert.equal(classify(item,{ok:true}).visible,false);
});
test('literal links need an anchored verb in the correct direction',()=>{
 assert.equal(classify(seed).edge.label,'работает в');
 const c={relation:'works',target:'СеверСтрой'};
 for(const quote of ['Елена и СеверСтрой.','Елена не работает в СеверСтрой.','Если Елена работает в СеверСтрой.','СеверСтрой работает в Елена.','Елена сказала, Андрей работает в СеверСтрой.']){
  assert(!edge({...seed,quote},c));
 }
 assert(!edge(seed,{...c,target:'Север'}));
});
test('confirmed architecture and document-limited pricing retain source scope',()=>{
 const f={...seed,type:'fact',subject:'Vega',value:'SQLite',quote:'Проект Vega использует SQLite.'};
 assert.equal(classify(f).edge.to,'SQLite');
 const d=classify({...f,subject:'оплата',value:'после',quote:'Убери с этой презентации предоплату, оплата только после экспертизы.'});
 assert.equal(d.status,'document');
 assert.equal(consolidate([{...d,id:'1'},{...d,id:'2'}]).length,2);
});
test('mentions retain separate identities, including same-name people in one chat',()=>{
 const a=classify({...seed,id:'1',uid:'1',identity:'1'});
 const b=classify({...seed,id:'1',uid:'2',identity:'2',quote:'Елена работает в Спектр.'});
 assert.equal(consolidate([a,b]).length,2);
 assert.equal(consolidate([a,{...b,identity:'1'}])[0].refs.length,2);
});
test('review response cannot promote wrong type, invented numbers, duplicates, missing indices',async()=>{
 const good={index:0,accept:true,type:'person',summary:seed.quote,relation:'works',target:'СеверСтрой'};
 const check=async checks=>(await inspectBatch({requestJSON:async()=>({value:{checks}})},[seed]))[0];
 for(const invalid of [[],[good,good],[{...good,index:2}],[{...good,type:'company'}],[{...good,summary:'Елена работает 12 лет.'}],[{...good,summary:'Другой человек работает.'}],[{...good,accept:false}]])assert.equal((await check(invalid)).ok,false);
 assert.equal((await check([good])).edge.to,'СеверСтрой');
});
function make(t,requestJSON){
 const s=new BrainStore(':memory:');t.after(()=>s.close());
 const a=new Atlas(s,new RecordViews(s),{requestJSON});a.pref('archive','on');
 const add=(q,id='r',role='user',withCard=true)=>{
  const r=s.ingest({provider:'demo',kind:'chat',external_id:id,title:'Диалог',body:q,messages:[{text:q,role,id:'m1'}]});
  const payload={items:[{kind:'user_goal',text:'Задача',evidence:[{role:'user',quote:q}]}]};
  if(withCard)s.db.prepare("insert or replace into cards values(?,?,'full',?,'2026','hash')").run(r.id,r.revision,JSON.stringify(payload));
  while(a.step()){}return r;
 };
 return {s,a,add};
}
test('only eligible source revisions and user quotes enter the paid review',async t=>{
 let n=0;
 const {s,a,add}=make(t,async packet=>{
  n++;assert.equal(packet.candidates.length,1);assert.equal(packet.candidates[0].quote,'Клиент Елена поручила подготовку предложения.');
  return {value:{checks:[{index:0,type:'person',summary:packet.candidates[0].quote,accept:true}]}};
 });
 const q='Клиент Елена поручила подготовку предложения.';
 const r=add(q);
 add(q,'none','user',false);
 const bot=add(q,'bot','assistant');
 a.save({id:bot.id,rev:bot.revision},[{...seed,quote:q}]);
 assert.equal(a.context('Елена',[]).evidence.length,0);
 await a.knowledge.review();assert.equal(n,1);
 assert.equal(a.context('Елена',[]).evidence.length,1);
 assert.equal(a.context('Случайная тема',[{id:r.id}]).evidence.length,0);
 const hit=a.context('Елена',[]).evidence[0];
 a.act({action:'state',uid:hit.uid,value:'dismissed'});assert.equal(a.context('Елена',[]).evidence.length,0);
 add('Содержание полностью изменено.');
 assert.equal(s.db.prepare('select count(*) n from knowledge_reviews where uid=?').get(hit.uid).n,0);
});
test('late response for changed revision is discarded',async t=>{
 let finish;
 const {a,s,add}=make(t,()=>new Promise(r=>finish=r));
 add('Клиент Елена ведёт закупки.');const pending=a.knowledge.review();
 add('Новая редакция сообщения.');
 finish({value:{checks:[{index:0,accept:true,type:'person',summary:'Елена ведёт закупки.'}]}});await pending;
 assert.equal(s.db.prepare('select count(*) n from knowledge_reviews').get().n,0);
});
test('project timeline excludes ungrounded summaries and assistant statements',t=>{
 const {s,a,add}=make(t);
 const one=add('Хочу подготовить для партнёров предложение.'),two=add('Ассистент предложил выпустить проект.','two','assistant');
 s.assignProject(one.id,'План');s.assignProject(two.id,'План');
 const p=a.report().library.projects[0],x=a.act({action:'project',uid:p.id});
 assert.equal(x.docs.length,2);assert.equal(x.highlights.length,1);assert.equal(x.highlights[0].id,one.id);
});

test('one speaker introducing another is different from self-introduction',()=>{
 const intro={...seed,role:'speaker',origin:'transcript',quote:'[01:10] Спикер 2: Меня зовут Елена, я менеджер.'};
 assert.equal(classify(intro).edge.label,'представился как');
 assert.equal(classify({...intro,quote:'Спикер 1: Здравствуйте, Елена!'}).edge.label,'обращается к');
 assert.equal(classify({...intro,quote:'Спикер 1: Да, Елена, перезвоню.'}).edge,undefined);
});
test('accepted decision cards must be literal and scoped, extraction idempotent',t=>{
 const {s,a,add}=make(t);
 const q='Проект Lotus теперь использует новую базу для отчётов.';
 const x=add(q);
 const items=[q,'Я решил выдумать важную цитату о проекте.','Да, продолжай'].map(quote=>({kind:'accepted_decision',evidence:[{role:'user',quote}]}));
 s.db.prepare('UPDATE cards SET payload=? WHERE source_id=?').run(JSON.stringify({items}),x.id);
 a.knowledge.importDecisions();a.knowledge.importDecisions();
 const choices=a.rows().filter(x=>x.type==='choice');
 assert.equal(choices.length,1);assert.equal(choices[0].quote,q);
 assert(!a.report().library.pages.some(x=>x.uid===choices[0].uid));
});
test('connection state does not create links from unrelated subjects in a project',t=>{
 const {s,a,add}=make(t);
 const first=add('Клиент Елена поручила подготовку предложения.'),second=add('Клиент Иван согласовал документ.','two');
 for(const r of [first,second])s.assignProject(r.id,'План');
 for(const r of a.rows())a.act({action:'state',uid:r.uid,value:'confirmed'});
 const lib=a.report().library;
 assert.equal(lib.names.length,2);assert.equal(lib.edges.length,0);
});

test('qualifiers, dates and lists are not part of an organisation name',()=>{
 for(const tail of ['с мая','и Север','только временно','с понедельника','до 2028','уже год','и ООО','по пятницам']){
  const target='СеверСтрой '+tail;
  const r={...seed,quote:'Елена работает в '+target+'.'};
  assert(!classify(r).edge);
  assert(!edge(r,{relation:'works',target}));
  assert(!classify(r,{ok:true,edge:{label:'работает в',to:target}}).edge);
 }
 for(const target of ['СеверСтрой','Север Групп','ООО Новый Берег','Север-Юг']){
  const r={...seed,quote:'Елена работает в '+target+'.'};
  assert.equal(classify(r).edge.to,target);
 }
 const dated={...seed,quote:'Елена работает в СеверСтрой с мая.'};
 assert.equal(edge(dated,{relation:'works',target:'СеверСтрой'}).quote,dated.quote);
 assert(!edge({...seed,role:'assistant'},{relation:'works',target:'СеверСтрой'}));
});
