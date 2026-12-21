import fs from 'node:fs';
import {BrainStore,hash} from '../store.mjs';
import {factHistory} from '../lib/fact-history.mjs';
import {discoverFacts,localFact,sentences,quotedContext,reportCandidate} from '../lib/fact-extraction.mjs';
import {dialogueText} from '../lib/dialogue-evidence.mjs';
import assert from 'node:assert/strict';
const tests=[
 ['city','Казань','Я живу в Москве.','Новость! Я переехал в Казань.'],
 ['city','New York','I live in Boston.','I recently moved to New York. Any tips?'],
 ['city',null,'I live in Boston.','I no longer live in Boston.'],
 ['city',null,'Я живу в Москве.','Я живу в Туле.'],
 ['city',null,'I live in Boston?'],
 ['city',null,'Если я перееду в Казань, как найти жильё?'],
 ['city',null,'Пример: «Я живу в Казани».'],
 ['employer','Acme','I work at Acme.'],
 ['employer','Орион','Я работаю в Вега.','Я теперь работаю в Орион.'],
 ['employer',null,'Я работаю в Вега.','Я уволился.'],
 ['occupation','designer','I work as a designer.'],
 ['occupation','инженером','Привет. Я работаю инженером.'],
 ['name','Иван','Меня зовут Иван. Приятно познакомиться.'],
 ['name','Maya','Hello! My name is Maya.'],
 ['favorite цвет','зелёный','Мой любимый цвет — синий.','Поправка: мой любимый цвет — зелёный.'],
 ['favorite color','blue','My favorite color is red.','My favorite color is now blue.'],
 ['favorite artist',null,'My favorite artist is probably Adele.'],
 ['employer',null,'I would work at Initech.'],
 ['city','Paris','These days I am based in Paris.'],
 ['occupation','архитектор','По профессии я архитектор.']
];
const rows=[];
for(const [field,expected,...lines] of tests){
 const store=new BrainStore(':memory:');
 try{
  const messages=lines.map((text,i)=>({text,id:String(i),role:'user',time:'2025-02-0'+(i+1)}));
  store.ingest({provider:'demo',external_id:'me',title:'Profile',body:lines.join('\n'),messages});
  const hits=store.search('Profile'),h=factHistory(store,{fact:'self / '+field},hits);
  const candidates=discoverFacts(store,hits).candidates;
  for(const {evidence:e} of candidates)assert.equal(dialogueText(messages).slice(e.offset,e.offset+e.quote.length),e.quote);
  if(h.value)assert.ok(candidates.some(c=>c.value===h.value&&c.field===field));
  rows.push({field,expected,actual:h.value,status:h.status});
 }finally{store.close();}
}
const summary={count:rows.length,correct:rows.filter(r=>r.actual===r.expected).length,unsafe:rows.filter(r=>r.actual&&r.actual!==r.expected).length};
if(process.argv[2]){
 const raw=fs.readFileSync(process.argv[2]);
 if(hash(raw)!=='d6f21ea9d60a0d56f34a05b609c79c88a451d2ae03597821ea3d5a9678c3a442')throw Error('Expected LongMemEval S cleaned');
 let marked=0,matched=0,reports=0;
 for(const x of JSON.parse(raw)){
  if(x.question_id.endsWith('_abs'))continue;
  for(const m of x.haystack_sessions.flat()){
   if(!m.has_answer||m.role!=='user')continue;
   marked++;
   if(quotedContext(m.content))continue;
   for(const part of sentences({content:m.content,offset:0})){
    const candidate=localFact(part.content);
    if(candidate&&!candidate.invalid){matched++;break;}
    if(reportCandidate(part.content)){reports++;break;}
   }
  }
 }
 summary.publicMarked=marked;summary.publicWithCandidate=matched;summary.publicWithReport=reports;
}
console.log(JSON.stringify({summary,rows},null,2));
