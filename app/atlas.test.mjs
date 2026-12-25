import test from 'node:test';
import assert from 'node:assert/strict';
import {BrainStore} from './store.mjs';
import {RecordViews} from './record-view.mjs';
import {ModelProvider} from './model-provider.mjs';
import {calls} from './lib/atlas-calls.mjs';
import {Atlas} from './lib/atlas.mjs';
import {extract,verified} from './lib/atlas-extract.mjs';
function setup(t,requestJSON,search){
 const s=new BrainStore(':memory:');t.after(()=>s.close());const v=new RecordViews(s),a=new Atlas(s,v,{requestJSON},search);
 function add(id,...lines){
  const messages=lines.map((text,i)=>({text,id:'m'+i,role:'user',time:'2026-03-01T10:00:00Z'}));
  const r=s.ingest({provider:'demo',kind:'chat',external_id:id,title:'Atlas '+id,body:lines.join('\n'),messages});
  s.db.prepare("INSERT OR REPLACE INTO cards VALUES(?,?,'full','{}','2026','hash')").run(r.id,r.revision);
  while(a.step()){}return r;
 }
 return {s,v,a,add};
}
test('promises respect roles and uncertainty, read differs from completion',t=>{
 const {a,add}=setup(t);
 add('x','Я завтра отправлю презентацию.','Если одобрят, я отправлю договор.','Я не отправлю договор.','Скину пример?');
 assert.equal(extract([{role:'assistant',text:'Отправлю договор.'}]).items.length,0);
 const promises=a.report().promises;assert.equal(promises.length,1);
 const {uid}=promises[0];assert.equal(a.badges().promises,1);
 a.act({action:'read',uid});assert.equal(a.badges().promises,0);assert.equal(a.report().promises[0].flags.state,undefined);
 a.act({action:'state',uid,value:'done'});assert.equal(a.report().promises[0].flags.state,'done');
 add('x','Я завтра отправлю презентацию.','Ещё одно сообщение.');
 assert.equal(a.report().promises[0].flags.state,'done');
 add('x','Содержание обновлено.');assert.equal(a.report().promises.length,0);
});
test('same names stay separate and grouping preserves project assignments',t=>{
 const {s,v,a,add}=setup(t);const r=add('a','Клиент Иван согласовал документ.'),h=add('b','Клиент Иван согласовал документ.');
 s.assignProject(r.id,'Demo 1');s.assignProject(h.id,'Demo 2');
 const {projects,rows,duplicates}=a.report();assert.equal(duplicates.length,1);assert.equal(projects.length,2);
 assert.equal(rows.length,2);assert.notEqual(rows[0].identity,rows[1].identity);
 const child=projects[0].id,parent=projects[1].id;
 const before=JSON.stringify(s.db.prepare('select * from project_assignments').all());
 a.act({action:'link',kind:'merge',child,parent});assert.equal(v.projects().length,1);assert.equal(v.projects()[0].count,2);
 assert.throws(()=>a.act({action:'link',kind:'parent',child:parent,parent:child}));
 a.act({action:'unlink',child});assert.equal(v.projects().length,2);
 assert.equal(JSON.stringify(s.db.prepare('select * from project_assignments').all()),before);
 a.act({action:'link',child:rows[1].uid,parent:rows[0].uid,kind:'merge'});
 assert.equal(new Set(a.rows().map(x=>x.identity)).size,1);assert.equal(s.stats().sources,2);
});
test('profile explicit opt in, dated differences and mute',t=>{
 const {a,add}=setup(t);add('test','Я живу в Берлине.','Теперь живу в Париже.');
 assert.equal(a.context('город',[]).profile.length,0);
 const r=a.report();assert.equal(r.alerts.length,1);
 a.act({action:'state',uid:r.rows[0].uid,value:'confirmed'});assert.equal(a.context('город',[]).profile.length,1);
 a.act({action:'mute',value:['difference']});assert.equal(a.report().alerts.length,0);
});
test('archive uses exact quotes, only new lines, ignores stale response',async t=>{
 const seen=[];let resolve;
 const {a,add,s}=setup(t,async p=>{
  seen.push(...p.lines.map(l=>l.text));if(seen.length>1)await new Promise(r=>resolve=r);
  return {value:{items:[{type:'person',line:0,subject:'Иван',field:'имя',value:'',quote:p.lines[0].text}]}};
 });
 const q='Презентацию утверждает Иван.';add('z',q);a.act({action:'archive',value:true});await a.advance();
 assert.equal(a.rows().length,1);
 assert(!verified({type:'person',line:0,subject:'Иван',field:'имя',value:'',quote:q},[{text:'Если '+q}]));
 add('z',q,'За документы в офисе отвечает Елена.');const pending=a.advance();
 assert.equal(seen.filter(x=>x===q).length,1);assert.equal(seen.length,2);
 add('z','Другая новая реплика.');resolve();await pending;
 assert.equal(a.status().done,0);assert.equal(s.db.prepare('select count(*) n from atlas_cache').get().n,0);
});
test('local mode has zero calls, analysis rejects invented quote',async t=>{
 let n=0;
 const {a}=setup(t,async()=>({value:++n===1?{searches:['plan']}:{findings:[{index:0,quote:'Подлинная цитата',interpretation:'ок'},{index:0,quote:'Выдуманная цитата',interpretation:'нет'}]}}),async()=>({results:[{id:'one',snippet:'Подлинная цитата'}]}));
 await a.ask({query:'пример'});assert.equal(n,0);const r=await a.ask({query:'пример',mode:'research'});assert.equal(n,2);assert.equal(r.findings.length,1);
});
test('null means no spend ceiling, accounting stays on',async t=>{
 const {s}=setup(t);const p=new ModelProvider(s);p.key=()=> 'fixture';
 p.remote=async()=>({status:'completed',output:[{type:'message',content:[{type:'output_text',text:'{}'}]}],usage:{input_tokens:100,output_tokens:100}});
 p.save({model:'gpt-6-luna',monthly_limit_usd:null,automatic:true,input_usd_per_million:25,output_usd_per_million:25,billing_mode:'usd-tokens'});
 assert.equal(p.status().remaining_usd,null);assert(p.status().automatic_processing_active);
 await p.requestJSON({},{task:{name:'demo',system:'test'}});assert(p.status().accounted_usd>0);
});

test('speaker promises remain attributed to the call and never enter personal inbox',()=>{
 const rows=calls('[11:47] Спикер 1: Очень дорого.\n[19:13] Спикер 2: Тогда, Иван, скину презентацию.');
 assert(rows.some(x=>x.type==='call'&&x.field==='Цена'));
 assert(rows.some(x=>x.type==='person'&&x.subject==='Иван'));
 assert(!rows.some(x=>x.type==='promise'));
});

test('coaching counts only the assigned speaker in the selected version',t=>{
 const {s,a}=setup(t);
 const body='[00:02] Спикер 1: Очень дорого.\n[00:06] Спикер 2: Что вам важно в итоге?\n[00:11] Спикер 1: Я пришлю список.';
 const {id,revision}=s.ingest({provider:'obsidian',kind:'note',title:'Пример',external_id:'one',body,messages:[{role:'note',text:body,id:'n'}]});
 while(a.step()){}
 const req={action:'speaker',uid:id,child:revision};
 assert.equal(a.act(req).options.length,2);
 assert.throws(()=>a.act({...req,child:'old',value:'Спикер 1'}));
 const m=a.act({...req,value:'Спикер 2'}).metrics;
 assert.equal(m.clarified,1);assert.equal(m.needs,1);assert.equal(m.follow,0);
 assert.equal(a.report().calls[0].metrics.count,1);
 a.act({...req,value:''});assert(!a.report().calls[0].metrics);
});
