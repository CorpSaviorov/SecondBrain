// Synthetic conversations. The latest-mention shortcut is a control, never a prior product verdict.
import {BrainStore} from '../store.mjs';
import {factHistory} from '../lib/fact-history.mjs';
import {dialogueText} from '../lib/dialogue-evidence.mjs';
import assert from 'node:assert/strict';
const jan='2025-01-01',feb='2025-02-01',mar='2025-03-01',apr='2025-04-01';
const rows=[],times=[];
let citations=0;
for(const ru of [true,false]){
 const choose=ru?'Для проекта Atlas выбрали SQLite':'We chose SQLite for Atlas';
 const move=ru?'Для проекта Atlas перешли на Redis':'We switched to Redis for Atlas';
 const replace=ru?'Поправка: ':'Correction: ';
 const change=ru?'Изменение: ':'Change: ';
 const since=ru?'С ':'From ';
 const stop=ru?'Отмена: ':'Revoke: ';
 const first=ru?'Atlas: использовать PostgreSQL для хранения':'Atlas: use PostgreSQL for storage';
 const cache=ru?'Atlas: использовать Redis для кэша':'Atlas: use Redis for cache';
 const last=ru?'Atlas: использовать SQLite для хранения':'Atlas: use SQLite for storage';
 const budget=ru?'Бюджет Atlas составил 300 EUR':'Atlas budget is 300 EUR';
 const cost=ru?'Бюджет Atlas теперь 450 EUR':'Atlas budget changed to 450 EUR';
 const item=(text,time,role='user')=>({text,time,role});
 const original=item(choose,jan),next=item(move,feb);
 const scenarios=[
  ['initial',[original],'SQLite'],
  ['before',[original,next],'SQLite',jan],
  ['after',[original,next],'Redis'],
  ['assistant',[original,item(move,mar,'assistant')],'SQLite'],
  ['no user',[item(choose,jan,'assistant')],'unknown'],
  ['future',[original,item(since+apr+' '+move,feb)],'SQLite'],
  ['late-known',[original,item(since+feb+' '+move,mar)],'Redis',feb,mar],
  ['late-hidden',[original,item(since+feb+' '+move,mar)],'SQLite',feb,feb],
  ['correction',[original,item(replace+choose.replace('SQLite','Redis'),mar)],'Redis',jan,mar],
  ['prior belief',[original,item(replace+choose.replace('SQLite','Redis'),mar)],'SQLite',jan,jan],
  ['revoked',[original,item(stop+'Atlas / database',mar)],'revoked'],
  ['ambiguous',[original,item(choose.replace('SQLite','Redis'),mar)],'conflict'],
  ['unknown day',[item(choose,undefined)],'review'],
  ['wrong subject',[original,item(move.replace('Atlas','Beta'),mar)],'SQLite'],
  ['cost',[item(budget,jan),item(cost,feb)],'450 EUR',mar,mar,'budget'],
  ['old cost',[item(budget,jan),item(cost,feb)],'300 EUR',jan,mar,'budget'],
  ['storage conflict',[item(first,jan),item(cache,feb),item(last,mar)],'conflict',mar,mar,'storage'],
  ['storage change',[item(first,jan),item(cache,feb),item(change+last,mar)],'SQLite',mar,mar,'storage'],
  ['cache',[item(first,jan),item(cache,feb),item(last,mar)],'Redis',mar,mar,'cache'],
  ['open wording',[item(ru?'В Atlas в итоге остановились на SQLite':'For Atlas we settled on SQLite',jan)],'SQLite'],
  ['implicit update',[original,item(ru?'Переехали на Redis':'Migrated to Redis',mar)],'Redis']
 ];
 for(const [name,lines,expected,as_of=mar,known_on=mar,field='database'] of scenarios){
  const store=new BrainStore(':memory:');
  try{
   const messages=lines.map((m,i)=>({...m,id:String(i)}));
   const {revision,id}=store.ingest({provider:'demo',external_id:'one',title:'Atlas',body:lines.map(v=>v.text).join('\n'),messages});
   const hits=store.search('Atlas',{mode:'question',limit:8});
   const start=performance.now();
   const h=factHistory(store,{fact:'Atlas / '+field,as_of,known_on},hits);
   times.push(performance.now()-start);
   const full=dialogueText(messages);
   for(const {evidence:e} of h.events){
    assert.equal(e.id,id);assert.equal(e.revision,revision);
    assert.equal(e.role,'user');assert.equal(messages[Number(e.message_id)].role,e.role);
    assert.equal(full.slice(e.offset,e.offset+e.quote.length),e.quote);
    citations++;
   }
   const latest=lines.flatMap(x=>x.text.match(/SQLite|Redis|PostgreSQL|\d+ EUR/g)||[]).at(-1);
   rows.push({lang:ru?'ru':'en',name,expected,latest,actual:h.value??h.status});
  }finally{store.close();}
 }
}
times.sort((a,b)=>a-b);
const summary={cases:rows.length,latest:rows.filter(r=>r.latest===r.expected).length,
 correct:rows.filter(r=>r.actual===r.expected).length,citations,ms:[.5,.95,.99].map(q=>times[Math.ceil(q*times.length)-1])};
console.log(JSON.stringify({summary,rows},null,2));
