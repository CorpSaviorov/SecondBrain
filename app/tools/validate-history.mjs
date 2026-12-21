// Additional scenarios for the explicit notation. Cases defined after the natural-language benchmark.
import {BrainStore} from '../store.mjs';
import {factHistory} from '../lib/fact-history.mjs';
import {dialogueText} from '../lib/dialogue-evidence.mjs';
import assert from 'node:assert/strict';
const rows=[];
for(const [fact,values,change,correct,revoke] of [
 ['Луна / регион',['Москва','Казань','Томск'],'Изменение','Поправка','Отмена'],
 ['Delta / owner',['Ari','Rae','Mika'],'Change','Correction','Revoke']
]){
 const store=new BrainStore(':memory:');
 try{
  const [a,b,c]=values;
  const messages=[
   [1,fact+' = '+a],
   [3,change+': '+fact+' = '+b],
   [5,correct+': '+fact+' = '+c],
   [6,fact+' = '+b,'assistant'],
   [7,revoke+': '+fact],
   [9,fact+' = '+a]
  ].map(([d,text,role='user'])=>({text,role,id:String(d),time:'2024-07-0'+d+'T14:00:00Z'}));
  const {revision,id}=store.ingest({provider:'demo',external_id:'one',title:'',body:messages.map(m=>m.text).join('\n'),messages});
  const hits=store.search(fact.split(' ')[0],{mode:'question'});
  const full=dialogueText(messages);
  for(const [as,known,expected] of [[1,1,a],[2,9,a],[3,2,a],[3,3,b],[3,5,c],[6,6,c],[7,7,'revoked'],[8,9,'revoked'],[9,8,'revoked'],[9,9,a]]){
   const h=factHistory(store,{fact,as_of:'2024-07-0'+as,known_on:'2024-07-0'+known},hits);
   const actual=h.value??h.status;
   rows.push({fact,as,known,expected,actual});
   for(const {evidence:e} of h.events){
    assert.equal(e.id,id);assert.equal(e.revision,revision);
    assert.equal(e.role,'user');assert.equal(full.slice(e.offset,e.offset+e.quote.length),e.quote);
    assert.ok(Number(e.message_id)<=known);
   }
  }
 }finally{store.close();}
}
console.log(JSON.stringify({total:rows.length,correct:rows.filter(r=>r.actual===r.expected).length,rows},null,2));
