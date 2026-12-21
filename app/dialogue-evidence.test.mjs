import {test} from 'node:test';
import assert from 'node:assert/strict';
import {BrainStore} from './store.mjs';
import {dialogueText,dialogueEvidence} from './lib/dialogue-evidence.mjs';

test('question excerpts are bounded, role-specific and point to the exact visible transcript',t=>{
 const store=new BrainStore(':memory:');t.after(()=>store.close());
 const messages=[
  {id:'hidden',role:'tool',text:'Atlas secret'},
  {id:'sys',role:'system',text:'Atlas hidden'},
  {id:'1',role:'user',text:'  План Atlas.  ',time:'2024-01-01T10:00:00Z'},
  {id:'2',role:'assistant',text:'Предлагаю утвердить бюджет Atlas.'},
  {id:'3',role:'user',text:'Я не утвердил бюджет Atlas.'},
  {id:'4',role:'user',text:'  '+('☀️ '.repeat(400))+'Для проекта «Пламя» срок перенесли. '+('👌'.repeat(160))}
 ];
 const rec={provider:'demo',external_id:'one',title:'Atlas',body:messages.map(x=>x.text).join('\n'),messages};
 const hit=store.ingest(rec);
 const text=dialogueText(messages);
 assert.match(text,/^\[user · 2024-01-01 10:00\]\nПлан Atlas\./);
 assert.doesNotMatch(text,/secret|hidden/);
 const clips=q=>dialogueEvidence(store,q,[hit]).get(hit.id)||[];
 const budget=clips('Какой бюджет Atlas?');
 assert.equal(budget.length,2);
 assert.deepEqual(budget.map(m=>m.role).sort(),['assistant','user']);
 assert.equal(budget.find(m=>m.role==='user').quote,'Я не утвердил бюджет Atlas.');
 const late=clips('Когда перенесли срок по проекту Пламя?')[0];
 assert.ok(late.clipped&&late.offset>1000&&late.quote.length<=240&&late.quote.isWellFormed());
 assert.match(late.quote,/перенесли/);
 assert.match(clips('"проекта Пламя"')[0].quote,/проекта «Пламя»/);
 for(const item of [...budget,late])assert.equal(text.slice(item.offset,item.offset+item.quote.length),item.quote);
 assert.equal(clips('Atlas "не утвердил"').length,1);
 assert.equal(clips('Atlas "утвердил не"').length,0);
 assert.equal(clips('secret hidden').length,0);
 assert.equal(clips('Какой был его штрихкод?').length,0);
 store.ingest({...rec,body:'замена',messages:[],source_date:'2026-01-01'});
 assert.equal(clips('Atlas').length,0);
});
