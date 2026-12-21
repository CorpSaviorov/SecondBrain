import test from 'node:test';
import assert from 'node:assert/strict';
import {BrainStore} from './store.mjs';
import {checkClaim} from './lib/claim-check.mjs';
import {dialogueText} from './lib/dialogue-evidence.mjs';

const claim='Для проекта Атлас выбрали SQLite';
function fixture(t){
 const store=new BrainStore(':memory:');
 t.after(()=>store.close());
 const add=(id,lines,extra={})=>{
  const messages=lines.map((v,i)=>({id:String(i),role:typeof v==='string'?'user':v.role,text:typeof v==='string'?v:v.text,
   time:'2025-03-0'+(i+1)+'T10:00:00Z'}));
  store.ingest({provider:'demo',external_id:id,title:'Атлас',source_date:'2025-03-10',body:messages.map(m=>m.text).join('\n'),messages,...extra});
  return messages;
 };
 const find=(limit=8)=>store.search('Атлас',{mode:'question',limit});
 const run=(text=claim,hits=find())=>checkClaim(store,text,hits);
 return {store,add,find,run};
}

test('direct statement, assistant suggestion and later correction retain speaker, time, revision and dialogue offsets',t=>{
 const {add,run,store}=fixture(t);
 const lines=add('a',[{role:'assistant',text:claim},{role:'tool',text:claim},claim+'.','Нет, я передумал.']);
 const check=run();
 assert.equal(check.status,'review');
 assert.ok(check.warnings.includes('negation'));
 assert.ok(check.warnings.includes('correction'));
 assert.deepEqual(check.evidence.map(e=>e.kind),['assistant','user','review']);
 const text=dialogueText(lines);
 for(const e of check.evidence){
  assert.equal(e.quote,text.slice(e.offset,e.offset+e.quote.length));
  assert.equal(e.time,lines[Number(e.message_id)].time);
  assert.equal(e.revision,store.detail(e.id).revision);
 }
});
test('rejects uncertain or quoted speech even if the request repeats it verbatim',t=>{
 const {add,run}=fixture(t);
 for(const line of [claim+'?', '«'+claim+'»','Не выбрали SQLite','Maybe choose SQLite','If possible, choose SQLite','I did not choose SQLite','I changed my mind','Например. Выбрали SQLite']){
  add('a',[line]);
  assert.equal(run(line).status,'review',line);
 }
});
test('an excerpt, negated statement, hidden turn or assistant alone cannot establish user wording',t=>{
 const {add,run}=fixture(t);
 add('a',[{role:'system',text:claim},{role:'tool',text:claim},claim+' при условии одобрения','Для проекта Атлас не выбрали SQLite']);
 assert.equal(run().status,'review');
 assert.ok(run().warnings.includes('partial_turn'));
 assert.equal(run().evidence.find(e=>e.kind==='fragment').message_id,'2');
 add('a',[{role:'assistant',text:claim}]);
 assert.equal(run().status,'assistant_only');
 add('a',[claim]);
 assert.equal(run().status,'user_quote');
});
test('different quantities and dates in separate records warrant review, with no silent newest-wins rule',t=>{
 const {add,run}=fixture(t);
 for(const [a,b] of [['Сумма Атлас 1,50 EUR','Сумма Атлас 150 EUR'],['Atlas ships 2026-03-15','Atlas ships 2026-03-16'],['Баланс Атлас +20','Баланс Атлас -20']]){
  add('a',[a]);add('b',[b]);
  assert.equal(run(a).status,'review');
  assert.equal(run(b).status,'review');
 }
});
test('checks current returned revisions only and discloses missing coverage',t=>{
 const {add,run,find}=fixture(t);
 add('a',[claim]);const old=find();
 add('a',['Другая запись']);
 assert.ok(run(claim,old).warnings.includes('unavailable_revision'));
 add('b',[claim]);
 const hits=find();
 const first=hits.results.find(h=>h.id==='demo:b');
 assert.equal(run(claim,{results:[first],total:2}).status,'review');
 assert.equal(run(claim,{results:[{...first,attachment:{id:'file'}}],total:1}).scanned,0);
 assert.equal(run(claim,{results:[{...first,kind:'email'}],total:1}).scanned,0);
 assert.equal(run(claim,{results:[],total:0}).status,'insufficient');
 for(const bad of [null,{},'short','one\ntwo','a'.repeat(241)])assert.throws(()=>run(bad),/claim/);
});
