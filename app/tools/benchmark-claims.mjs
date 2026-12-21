// Synthetic conversations only. Compare two excerpt-based shortcuts with an opt-in claim check.
import assert from 'node:assert/strict';
import {BrainStore} from '../store.mjs';
import {dialogueText,dialogueEvidence} from '../lib/dialogue-evidence.mjs';
const check=process.argv.includes('--baseline')?null:(await import('../lib/claim-check.mjs')).checkClaim;
const samples=[
 ['Атлас','Для проекта Атлас выбрали SQLite','Для проекта Атлас выбрали Redis','Для проекта Атлас не выбрали SQLite','Возможно, ','Поправка, '],
 ['Orion','We chose SQLite for Orion','We chose Redis for Orion','We did not choose SQLite for Orion','Maybe ','Correction, '],
 ['Вега','Бюджет Вега составил 500 рублей','Бюджет Вега составил 5000 рублей','Бюджет Вега не составил 500 рублей','Возможно, ','Исправление, '],
 ['Nova','Nova ships on 2026-03-15','Nova ships on 2026-03-16','Nova does not ship on 2026-03-15','Maybe ','Correction, ']
];
const rows=[];
for(const [query,claim,other,no,maybe,edit] of samples){
 const user=text=>({role:'user',text}),bot=text=>({role:'assistant',text});
 const cases=[
  ['direct',true,[user(claim+'.')]],
  ['repeat',true,[user(claim),user(claim)]],
  ['assistant',false,[bot(claim)]],
  ['question',false,[user(claim+'?')]],
  ['denial',false,[user(no)]],
  ['uncertain',false,[user(maybe+claim)]],
  ['other value',false,[user(other)]],
  ['retracted',false,[user(claim),user(edit+other)]],
  ['disagreement',false,[user(claim)],[user(other)]],
  ['unrelated',false,[user(query)]],
  ['hidden',false,[{role:'tool',text:claim}]],
  ['quoted',false,[user('«'+claim+'»')]],
  ['empty',false,[user('xyz')]],
  ['mixed',true,[bot(other),user(claim)]],
  ['outside previews',true,[bot(query),bot(query),user(claim)]]
 ];
 for(const [name,expected,...sessions] of cases){
  const store=new BrainStore(':memory:');
  try{
   sessions.forEach((session,j)=>{
    const messages=session.map((m,i)=>({...m,id:String(i)}));
    store.ingest({provider:'demo',external_id:String(j),title:'',body:messages.map(m=>m.text).join('\n'),messages});
   });
   const hits=store.search(query,{mode:'question',limit:8});
   const excerpts=[...dialogueEvidence(store,query,hits.results).values()].flat();
   const verdict=check?.(store,claim,hits);
   for(const e of verdict?.evidence||[]){
    const session=sessions[Number(e.id.slice(5))],text=dialogueText(session);
    assert.equal(text.slice(e.offset,e.offset+e.quote.length),e.quote);
    assert.equal(session[Number(e.message_id)].role,e.role);
    assert.equal(store.detail(e.id).revision,e.revision);
   }
   rows.push({query,name,expected,nonempty:hits.total>0,exactPreview:excerpts.some(e=>e.role==='user'&&e.quote.replace(/\.$/,'')===claim),
    ...(check?{checked:verdict.status==='user_quote',status:verdict.status,quotes:verdict.evidence.length}:{})});
  }finally{store.close();}
 }
}
const summary={};
for(const key of ['nonempty','exactPreview',...(check?['checked']:[])]){
 summary[key]={correctPositive:rows.filter(r=>r[key]&&r.expected).length,falsePositive:rows.filter(r=>r[key]&&!r.expected).length,
  missed:rows.filter(r=>!r[key]&&r.expected).length,correctNegative:rows.filter(r=>!r[key]&&!r.expected).length};
}
console.log(JSON.stringify({summary,rows},null,2));
