// Isolate attribution from retrieval by supplying the marked session directly.
import fs from 'node:fs';
import assert from 'node:assert/strict';
import {BrainStore,hash} from '../store.mjs';
import {dialogueText,dialogueEvidence} from '../lib/dialogue-evidence.mjs';
import {checkClaim} from '../lib/claim-check.mjs';
const raw=fs.readFileSync(process.argv[2]);
if(hash(raw)!=='d6f21ea9d60a0d56f34a05b609c79c88a451d2ae03597821ea3d5a9678c3a442')throw Error('Expected LongMemEval S cleaned');
const data=JSON.parse(raw);
const stats={marked:0,eligible:0,preview:0,direct:0,review:0,attributed:0,roleSwaps:0,changedText:0};
const ms=[],warnings={},selfWarnings={};
for(const task of data){
 if(task.question_id.endsWith('_abs'))continue;
 for(const session of task.haystack_sessions){
  for(const [i,m] of session.entries()){
   if(!m.has_answer||m.role!=='user')continue;
   stats.marked++;
   const claim=m.content.trim();
   if(claim.length<6||claim.length>240||/[\r\n]/.test(claim)||!/[\p{L}]/u.test(claim))continue;
   const messages=session.map(({role,content},n)=>({role,text:content,id:String(n)}));
   if(messages.some((v,n)=>n!==i&&v.text.trim().replace(/\.$/,'')===claim.replace(/\.$/,'')))continue;
   const store=new BrainStore(':memory:');
   try{
    const hit=()=>{
     const {id,revision}=store.ingest({provider:'demo',external_id:'one',title:'',body:messages.map(v=>v.text).join('\n'),messages});
     return {results:[{id,revision,kind:'chat'}],total:1};
    };
    const hits=hit();
    const clips=dialogueEvidence(store,task.question,hits.results).get('demo:one')||[];
    stats.preview+=Number(clips.some(c=>c.role==='user'&&c.quote===claim));
    const start=performance.now(),check=checkClaim(store,claim,hits);
    ms.push(performance.now()-start);
    const e=check.evidence.find(x=>x.kind==='user');
    assert.equal(e.message_id,String(i));
    assert.equal(e.quote,claim);
    assert.equal(dialogueText(messages).slice(e.offset,e.offset+e.quote.length),claim);
    stats.attributed++;
    stats.eligible++;
    stats.direct+=Number(check.status==='user_quote');
    stats.review+=Number(check.status==='review');
    for(const k of check.warnings)warnings[k]=(warnings[k]||0)+1;
    const solo=store.ingest({provider:'demo',external_id:'solo',title:'',body:claim,messages:[messages[i]]});
    const own=checkClaim(store,claim,{results:[solo],total:1});
    if(!own.warnings.length)stats.standaloneClear=(stats.standaloneClear||0)+1;
    for(const k of own.warnings)selfWarnings[k]=(selfWarnings[k]||0)+1;
    messages[i].role='assistant';
    assert.equal(checkClaim(store,claim,hit()).status,'assistant_only');
    stats.roleSwaps++;
    messages[i].role='user';
    messages[i].text='Different: '+claim;
    const changed=checkClaim(store,claim,hit());
    assert.equal(changed.status,'review');
    const fragment=changed.evidence.find(e=>e.kind==='fragment');
    assert.equal(dialogueText(messages).slice(fragment.offset,fragment.offset+fragment.quote.length),fragment.quote);
    stats.changedText++;
   }finally{store.close();}
  }
 }
}
ms.sort((a,b)=>a-b);
console.log(JSON.stringify({...stats,warnings,selfWarnings,ms:[.5,.95,.99].map(q=>ms[Math.ceil(ms.length*q)-1])}));
