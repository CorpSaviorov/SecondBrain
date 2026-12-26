import assert from 'node:assert/strict';
import test from 'node:test';
import {BrainStore} from './store.mjs';
import {RecordViews} from './record-view.mjs';
import {Atlas} from './lib/atlas.mjs';
import {consolidate} from './lib/knowledge.mjs';
import {patterns,timelines,dossier,searchPlan,matchingThreads,aliasKey} from './lib/project-memory.mjs';

const base={type:'fact',field:'budget',subject:'Vega',value:'300 EUR',visible:true,projectId:'project:vega',project:'Vega',quote:'Бюджет Vega составил 300 EUR.',id:'A',date:'2025-01-01'};
test('one project keeps multiple sources and every conflicting value',()=>{
 const rows=consolidate([base,{...base,id:'B'},{...base,id:'C',date:'2025-04-10',value:'700 EUR',quote:'Бюджет Vega теперь 700 EUR.'}]);
 assert.equal(rows.length,2);assert.equal(rows[0].refs.length,2);
 const time=timelines(rows);assert.equal(time.length,1);assert.deepEqual(time[0].events.map(e=>e.id),['C','A','B']);
});
for(const [i,diff] of [{projectId:'project:other'},{value:'500 EUR'},{status:'document'},{field:'payment'},{subject:'Vega 2'},{context:[base]},{quote:'Бюджет Vega не составил 300 EUR.'}].entries()){
 test('evidence boundaries '+i,()=>assert.equal(consolidate([base,{...base,...diff,id:'B'}]).length,2));
}
const discussion=(id,project,quote,kind='goal')=>({id,projectId:'project:'+project,project,title:'Разработка',history:[],points:[{quote,kind}]});
const threads=['A','B'].flatMap(project=>['дизайн сайта','макет отчёта'].map((subject,i)=>discussion(project+i,project,'Хочу согласовать '+subject+' для команды.')));
test('shared topic needs two distinct examples in each of two projects',()=>{
 assert.equal(patterns(threads).length,1);assert.equal(patterns(threads)[0].projects[0].examples.length,2);
 assert.equal(patterns(threads.slice(1)).length,0);
 assert.equal(patterns([...threads.slice(1),{...threads[1],id:'clone'}]).length,0);
 assert.equal(patterns(threads.map(d=>({...d,history:[d.points[0].quote]}))).length,0);
 assert.equal(patterns(threads.map(d=>({...d,points:[{...d.points[0],kind:'question'}]}))).length,0);
});
test('dossier groups matching quotations while retaining evidence and separating questions',()=>{
 const d=dossier([threads[0],{...threads[0],id:'another'},discussion('test','A','Нужен ли макет?','question')],[]);
 assert.equal(d.length,1);assert.equal(d[0].entries[0].refs.length,2);assert.equal(d[0].label,'Цели');
});
test('literal identifiers use the original query only',()=>{
 for(const q of ['"полное имя"','«Поиск»','AB-123','src/lib'])assert.equal(searchPlan(q,'semantic').channel,'strict');
 assert.equal(searchPlan('Условия оплаты','local').channel,'question');
 assert.equal(searchPlan('Условия оплаты','semantic').channel,'hybrid');
});
test('questions and retired statements cannot boost a candidate',()=>{
 const single=threads[0];assert.equal(matchingThreads('дизайн',[single]).length,1);
 assert.equal(matchingThreads('дизайн',[{...single,history:[single.points[0].quote]},discussion('q','A','Какой дизайн?','question')]).length,0);
});
function fixture(t){
 const s=new BrainStore(':memory:');t.after(()=>s.close());
 const calls=[],atlas=new Atlas(s,new RecordViews(s),{requestJSON:async()=>{throw Error('no external calls');}},async(q,opts)=>{calls.push([q,opts.mode]);return {results:[]};});
 const add=(id,project)=>{
  const lines=['Компания Лилия разрабатывает датчики.','Хочу подготовить макет для завода.','Нужно согласовать дизайн склада.'];
  const x=s.ingest({kind:'chat',provider:'demo',external_id:id,title:'Заметки '+id,body:lines.join(' '),messages:lines.map((text,i)=>({text,id:'m'+i,role:'user',time:'2026-01-01'}))});
  s.assignProject(x.id,project);
  while(atlas.step()){}
  const item=atlas.rows().find(r=>r.id===x.id&&r.type==='company');
  atlas.act({action:'state',uid:item.uid,value:'confirmed'});return item;
 };
 return {s,atlas,add,calls};
}
test('owner changes the navigation name only within one project, reversible for later mentions',t=>{
 const {atlas,add}=fixture(t);
 const x=add('one','Aster'),y=add('two','Other');
 assert(!aliasKey({...x,type:'person'}));
 const set=value=>atlas.act({action:'company-name',uid:x.uid,value});
 assert.throws(()=>set('<img>'));
 set('Ромашка');
 const z=add('three','Aster');
 const rows=atlas.rows();assert.equal(rows.find(r=>r.uid===x.uid).alias,'Ромашка');
 assert.equal(rows.find(r=>r.uid===y.uid).alias,undefined);
 assert.equal(rows.find(r=>r.uid===z.uid).alias,'Ромашка');
 const names=atlas.report().library.names;
 assert.equal(names.find(n=>n.label==='Ромашка').keys.length,2);
 assert(atlas.context('Ромашка',[]).evidence.some(r=>r.quote===x.quote));
 set('');assert(!atlas.rows().some(r=>r.alias));
});
test('searching discussions locally never needs an API key',async t=>{
 const {atlas,add,calls}=fixture(t);add('one','Aster');
 const a=await atlas.ask({query:'дизайн склада'});
 assert.equal(a.matchedThreads,1);assert.equal(a.sources.length,1);assert.deepEqual(a.warnings,[]);
 const b=await atlas.ask({query:'"дизайн склада"',mode:'semantic'});
 assert.equal(b.matchedThreads,0);assert.equal(calls.at(-1)[1],'strict');assert.deepEqual(b.warnings,[]);
});
test('project view refreshes and quality counters cover the current revision',t=>{
 const {atlas,add}=fixture(t);const r=add('one','Aster');
 const report=atlas.report().library;
 assert.equal(report.checks.missing,0);assert.equal(report.checks.threads,1);
 const view=()=>atlas.act({action:'project',uid:r.projectId});
 assert(view().sections.length);
 add('two','Aster');assert.equal(view().docs.length,2);
 assert(view().sections.some(s=>s.entries.some(e=>e.refs.length===2)));
});
