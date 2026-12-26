import test from 'node:test';
import assert from 'node:assert/strict';
import {BrainStore} from './store.mjs';
import {Atlas} from './lib/atlas.mjs';
import {RecordViews} from './record-view.mjs';
import {dialogueText} from './lib/dialogue-evidence.mjs';
import {decisionCandidates,inspectDecisions,projectDecisions,optionQuestion,localChoice,outsideProject} from './lib/decision-brief.mjs';
import {inspectBatch} from './lib/knowledge.mjs';

const rule='Оставляем только просмотр документов для гостей.';
const price='Для всех пакетов оплата 100% после экспертизы.';
const wrap=answer=>'<send_user_message_question_reply>'+JSON.stringify([{questionItemId:'demo',question:'Уже есть старый вариант. Какой доступ оставляем? Пример ниже.',answer}])+'</send_user_message_question_reply>';
const make=lines=>lines.map((v,i)=>({role:'user',id:'m'+i,time:'2026-03-01T10:00:00Z',...(typeof v==='string'?{text:v}:v)}));
const scan=(...lines)=>decisionCandidates(make(lines));
const candidate={index:0,kind:'decision',topic:'access',summary:rule,reason:'Выбор'};
const response=(...items)=>({requestJSON:async()=>({value:{items}})});
const inspect=async(summary,quote=rule)=>(await inspectDecisions(response({...candidate,summary}),scan(wrap(quote))))[0];

test('project context follows related user messages, preserves offsets and ignores the proposed question',async()=>{
 const lines=['Оставим просмотр документов для руководителей.',{role:'assistant',text:price},wrap(rule),'Оставляем для писем подпись отдела продаж.'];
 const rows=scan(...lines),r=rows.find(p=>p.source==='option');
 assert.equal(r.quote,rule);assert.equal(dialogueText(make(lines)).slice(r.offset,r.offset+rule.length),rule);
 assert.deepEqual(r.context.map(p=>p.quote),[lines[0]]);
 let sent;
 const [draft]=await inspectDecisions({requestJSON:async body=>{sent=body;return {value:{items:[candidate]}};}},[r]);
 assert.deepEqual(sent.candidates,[{index:0,source:'option',quote:rule,before:[lines[0]],after:[]}]);
 assert.equal(draft.reason,'draft');assert(!draft.ok);
});
for(const [i,text] of ['Клиент Иван согласовал документ.','Заказчик выбрал только просмотр документов.','Марина решила хранить все документы на сервере.','Добрый день!\n'+rule,wrap('Да'),wrap('Если всё получится, '+rule),wrap('Разрешаю закрыть доступ к документам.'),wrap('Оставляем только пароль на сервере.'),wrap('Для всех пакетов цена 100%?'),
 'Цитата: '+rule,'Клиент сказал: '+rule,'Например, '+rule,'Предлагаю оставлять только просмотр документов для гостей.','Если клиент против, то '+rule,
 'Оставляем только почту team@example.com для гостей.',wrap(rule).slice(0,-1),{role:'assistant',text:rule},'Оставляем только ссылку https://example.com в документах.'].entries()){
 test('excluded evidence '+i,()=>assert.deepEqual(scan(text),[]));
}
test('duplicate, course exercise and later withdrawal do not produce extra decisions',()=>{
 assert.equal(scan(rule,rule).length,1);
 assert.deepEqual(scan(rule,'Отменяю.'),[]);
 assert.deepEqual(decisionCandidates(make([rule]),[],'Тренировка интервью'),[]);
 assert.deepEqual(scan(wrap(rule),'Передумал, оставим как раньше.'),[]);
});
for(const [why,summary,q] of [
 ['scope','Оставляем просмотр документов для гостей.'],
 ['polarity','Оставляем гостям доступ к документам.','Не оставляем гостям доступ к документам.'],
 ['number','Для всех пакетов оплата после экспертизы.',price],
 ['number','Для всех пакетов оплата 50% после экспертизы.',price],
 ['name','Оставляем только просмотр документов в CRM.'],
 ['anchor','Разрешены только запросы поставщиков.'],
 ['summary','https://example.com']
])test('unsupported summary '+why,async()=>assert.equal((await inspect(summary,q)).reason,why));
test('both model passes fail closed on ambiguous or disallowed answers',async()=>{
 const rows=scan(wrap(rule));
 for(const items of [[],[candidate,candidate],[{...candidate,kind:'unknown'}]]){
  assert.equal((await inspectDecisions(response(...items),rows))[0].reason,'format');
 }
 assert.equal((await inspectDecisions(response({...candidate,kind:'temporary'}),rows))[0].reason,'model');
 rows[0].draft=await inspect(rule);
 const [rejected]=await inspectDecisions(response({index:0,supported:false}),rows,true);
 assert.equal(rejected.reason,'verification');assert(!rejected.summary);
 const [approved]=await inspectDecisions(response({index:0,supported:true}),rows,true);
 const data=projectDecisions(['a','b'].map(id=>({...rows[0],origin:'brief',id,decision:approved})));
 assert.equal(data.items.length,1);assert.equal(data.items[0].refs.length,2);
});
test('existing reviews distinguish model from code and preserve decision reasons',async()=>{
 const checks=[{index:0,accept:false,reason:'Задание'},{index:1,accept:true,type:'decision',summary:'Добавлена сумма 300'}];
 const rows=[0,1].map(()=>({quote:rule,subject:'self',type:'choice'}));
 const [a,b]=await inspectBatch({requestJSON:async()=>({value:{checks}})},rows);
 assert.equal(a.stage,'model');assert.equal(a.detail,'Задание');assert.equal(b.stage,'validator');assert.equal(b.code,'number');
});
function setup(t,requestJSON,assigned=true){
 const s=new BrainStore(':memory:');t.after(()=>s.close());
 const atlas=new Atlas(s,new RecordViews(s),{requestJSON});atlas.pref('archive','on');
 const ingest=text=>{
  const messages=make([text]);
  const d=s.ingest({kind:'chat',provider:'demo',external_id:'one',title:'Проект',messages,body:dialogueText(messages)});
  while(atlas.step()){}
  return d;
 };
 const hit=ingest(wrap(rule));
 if(assigned)s.assignProject(hit.id,'Vega');
 assert.equal(atlas.knowledge.candidates().length,0);
 s.db.prepare("insert into cards(source_id,revision,card_key,payload,reviewed_at,original_hash) values(?,?,'part:0','{}','2026','hash')").run(hit.id,hit.revision);
 while(atlas.step()){}
 const k=atlas.knowledge,review=()=>{k.next=0;return k.review();};
 const project=()=>k.project(atlas.docs().docs.get(hit.id).projectId).decisions;
 return {s,atlas,hit,review,project,ingest};
}
for(const kind of ['decision','requirement'])test(kind+' waits for verification and hides on dismissal',async t=>{
 let n=0;
 const {atlas,review,project}=setup(t,async(body,{task})=>{
  assert.equal(body.candidates.length,1);
  if(!n++)return {value:{items:[{...candidate,kind}]}};
  assert(task.name.includes('verify'));assert.equal(body.candidates[0].summary,rule);
  if(n===2)throw Error('HTTP 503');
  return {value:{items:[{index:0,supported:true}]}};
 });
 assert.equal(project().stats.pending,1);
 await review();assert.equal(project().items.length,0);
 await review();assert.equal(project().stats.pending,1);
 atlas.knowledge.delayed.clear();await review();
 const x=project().items[0];assert.equal(x.summary,rule);assert.equal(x.kind,kind);
 assert.equal(atlas.report().library.briefStats.accepted,1);
 assert.equal(atlas.report().library.pages.some(p=>p.origin==='brief'),kind==='decision');
 const uid=x.refs[0].uid;atlas.act({action:'state',uid,value:'dismissed'});
 assert.equal(project().items.length,0);assert.equal(await review(),false);
});
test('project summaries never process uncategorized chats',async t=>{
 const {review}=setup(t,()=>assert.fail('sent'),false);assert.equal(await review(),false);
});
test('late response to replaced original or removed part card cannot create a decision',async t=>{
 for(const change of ['revision','card']){
  let done;
  const {s,atlas,ingest,review}=setup(t,()=>new Promise(resolve=>{done=resolve;}));
  const pending=review();
  if(change==='revision')ingest('Уточню позже.');
  else{s.db.exec('delete from cards');while(atlas.step()){}}
  done({value:{items:[candidate]}});await pending;
  assert.equal(s.db.prepare('select count(*) n from knowledge_reviews').get().n,0);
 }
});

test('interface question remains local, is bound to the exact choice and is excluded if private',()=>{
 const messages=make([wrap(rule)]),r=decisionCandidates(messages)[0];
 assert.equal(optionQuestion(r,messages),'Какой доступ оставляем?');
 assert.equal(optionQuestion({...r,offset:10},messages),'');
 assert.equal(optionQuestion({...r,quote:'Не выбирали'},messages),'');
 const secret=make([wrap(rule).replace('Какой доступ оставляем?','Какой пароль оставить?')]);
 assert.equal(optionQuestion(decisionCandidates(secret)[0],secret),'');
});
test('a rendering space before percent is harmless, a new value or missing percent is not',async()=>{
 assert.equal((await inspect(price.replace('100%','100 %'),price)).reason,'draft');
 assert.equal((await inspect(price.replace('100%','100'),price)).reason,'number');
 assert.equal((await inspect(price.replace('100%','100% и 100%'),price)).reason,'number');
});
for(const fixed of [true,false])test('retry a changed restriction once before verification '+fixed,async t=>{
 let n=0;
 const {review,project,atlas}=setup(t,async({candidates:[item]})=>{
  n++;
  assert(!JSON.stringify(item).includes('Какой доступ'));
  if(n===2)assert.equal(item.repair,'scope');
  if(n===3)return {value:{items:[{index:0,supported:true}]}};
  return {value:{items:[{...candidate,summary:n===2&&fixed?rule:rule.replace('только ','')}]}};
 });
 await review();assert.equal(project().stats.pending,1);
 await review();assert.equal(project().items.length,0);
 assert.equal(await review(),fixed);
 if(fixed){
  assert.equal(project().items[0].question,'Какой доступ оставляем?');
  assert.equal(project().items[0].summary,rule);
  assert(atlas.context('доступ',[]).evidence.some(x=>x.origin==='brief'));
 }else assert.equal(project().stats.validation,1);
 assert.equal(await review(),false);
});

test('local scope guards distinguish a practice answer, a message edit, an assistant persona and product requirements',()=>{
 assert.equal(outsideProject({title:'Проверка ответов на HR-скрининг',quote:rule}),'practice');
 assert.equal(outsideProject({title:'Разбор резюме разработчика',quote:rule}),'practice');
 assert.equal(outsideProject({title:'Письмо клиенту',quote:'Добавь туда что форму можно подписать только лично.'}),'wording');
 assert.equal(outsideProject({title:'Настройки',quote:'Запомни, что тебя зовут Тест во всех чатах.'}),'persona');
 assert.equal(outsideProject({title:'Шаблоны писем',quote:'Оставляем только подпись отдела в конце писем.'}),'');
 assert.equal(localChoice('Какие условия выбрать для него?'),true);
 assert.equal(localChoice('Какие условия выбрать для всех?'),false);
});
test('existing reviews from an interview disappear from project decisions, without deleting evidence',async t=>{
 const {atlas,review}=setup(t,async({candidates:[item]})=>({value:{items:[item.summary?{index:0,supported:true}:candidate]}}));
 await review();await review();
 const source=atlas.rows().find(x=>x.origin==='brief');
 const [r]=atlas.knowledge.classify([{...source,title:'Разбор резюме инженера'}]);
 assert(!r.visible);assert.equal(r.decision.reason,'outside');assert.equal(projectDecisions([r]).stats.excluded,1);
 assert(atlas.knowledge.classify([source])[0].visible);
});
test('a condition chosen for one recipient stays attached to its own conversation',()=>{
 const decision={ok:true,kind:'decision',limited:true,topic:'terms',summary:price,question:'Какие условия для неё?'};
 const {items}=projectDecisions(['one','two'].map(id=>({id,decision,origin:'brief',quote:price})));
 assert.equal(items.length,2);assert(items.every(i=>i.limited));
});
test('source independence requires an explicit scope even when the paraphrase uses a positive formulation',async()=>{
 const quote='Пусть система должна обрабатывать файлы вне зависимости от источника.';
 assert.equal((await inspect('Система должна обрабатывать файлы.',quote)).reason,'scope');
 assert.equal((await inspect('Система должна обрабатывать файлы из любых источников.',quote)).reason,'draft');
});
test('a numbered bullet and HTML whitespace cannot override the actual amount',async()=>{
 const q='5- Для всех пакетов оплата 100% после экспертизы.&#x20;';
 const r={quote:q,context:[],offset:0,source:'direct'};
 for(const [summary,expected] of [[price,'draft'],[price.replace('100%','10%'),'number']]){
  const [out]=await inspectDecisions(response({...candidate,summary}),[r]);assert.equal(out.reason,expected);
 }
});
