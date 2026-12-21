// Usage: node app/tools/benchmark-search.mjs path/to/longmemeval_s_cleaned.json
// Only the public, pinned dataset is accepted. No external API or configured database.
import fs from 'node:fs';
import {BrainStore,hash} from '../store.mjs';
import {dialogueEvidence,dialogueText} from '../lib/dialogue-evidence.mjs';
import {SemanticIndex,prepareSearch,semanticContext} from '../lib/semantic-index.mjs';
import {vector,inputHash} from '../lib/semantic-encoder.mjs';
import {createInterface} from 'node:readline';

const raw=fs.readFileSync(process.argv[2]);
if(hash(raw)!=='d6f21ea9d60a0d56f34a05b609c79c88a451d2ae03597821ea3d5a9678c3a442')throw Error('Expected LongMemEval S cleaned');
const tasks=JSON.parse(raw);
const modes=['strict','question'];
const cache=new Map();
if(process.argv[3]){
 for await(const line of createInterface({input:fs.createReadStream(process.argv[3])})){
  const [key,base64]=line.split(' ');
  cache.set(key,vector(Buffer.from(base64,'base64')));
 }
 modes.push('semantic','hybrid');
}
const encoder={close(){},async encode(texts){return texts.map(text=>{
 const value=cache.get(inputHash(text));
 if(!value)throw Error('Missing input in local vector cache');
 return value;
});}};
const trials=[];
for(const [n,x] of tasks.entries()){
 const store=new BrainStore(':memory:');
 try{
  store.transaction(()=>x.haystack_sessions.forEach((session,j)=>{
   const messages=session.map(({role,content},i)=>({id:String(i),role,text:content}));
   const date=x.haystack_dates[j];
   store.ingest({provider:'demo',external_id:String(j),title:'',body:messages.map(m=>m.text).join('\n'),messages,
    source_date:date.slice(0,10).replaceAll('/','-')+'T'+date.slice(-5)+':00Z'});
  }));
  const runs={};
  const index=cache.size?new SemanticIndex(store,encoder):null;
  if(index)while(await index.batch()){}
  for(const mode of n%2?modes:[...modes].reverse()){
   const rejected=mode==='strict'&&x.question.length>200;
   const start=performance.now();
   const options=await prepareSearch(index,x.question,{mode,ranking:'relevance',limit:8});
   if(['semantic','hybrid'].includes(mode)&&!options[semanticContext]?.index&&options[semanticContext]?.reason!=='literal')throw Error('Missing semantic results');
   const hits=rejected?[]:store.search(x.question,options).results;
   const ms=performance.now()-start;
   const ids=[...new Set(hits.map(item=>x.haystack_session_ids[Number(item.id.slice(5))]))];
   const ranks=ids.flatMap((id,i)=>x.answer_session_ids.includes(id)?[i+1]:[]);
   runs[mode]={rejected,fallback:options[semanticContext]?.reason,ms,ranks,hits:ids.length};
   if(mode!=='strict'){
    const page=[...new Set(ids.slice(0,5))].map(id=>hits.find(h=>x.haystack_session_ids[Number(h.id.slice(5))]===id));
    const before=performance.now(),clips=dialogueEvidence(store,x.question,page);
    const excerptMs=performance.now()-before;
    let marked=0,firstTwo=0,quoted=0,chars=0;
    for(const hit of page){
     const session=x.haystack_sessions[Number(hit.id.slice(5))],text=dialogueText(session.map(m=>({role:m.role,text:m.content})));
     firstTwo+=session.slice(0,2).filter(m=>m.has_answer).length;
     for(const clip of clips.get(hit.id)||[]){
      if(text.slice(clip.offset,clip.offset+clip.quote.length)!==clip.quote||session[Number(clip.message_id)].role!==clip.role)throw Error('Incorrect excerpt');
      quoted++;chars+=clip.quote.length;
      if(session[Number(clip.message_id)].has_answer)marked++;
     }
    }
    runs[mode].evidence={marked,firstTwo,quoted,chars,excerptMs,total:x.haystack_sessions.flat().filter(m=>m.has_answer).length};
   }
  }
  trials.push({n,group:x.question_type,absent:x.question_id.endsWith('_abs'),gold:new Set(x.answer_session_ids).size,runs});
 }finally{store.close();}
}
function score(mode,rows){
 const good=rows.filter(x=>!x.absent),negative=rows.filter(x=>x.absent);
 const metrics={recall:0,any:0,all:0,hit1:0,mrr:0,ndcg:0};
 const dcg=arr=>arr.reduce((v,r)=>v+1/Math.log2(1+r),0);
 for(const x of good){
  const found=x.runs[mode].ranks.filter(k=>k<=5);
  metrics.recall+=found.length/x.gold;
  metrics.any+=Number(found.length>0);
  metrics.all+=Number(found.length===x.gold);
  metrics.hit1+=Number(found[0]===1);
  metrics.mrr+=found.length?1/found[0]:0;
  metrics.ndcg+=dcg(found)/dcg(Array.from({length:Math.min(x.gold,5)},(_,i)=>i+1));
 }
 for(const k of Object.keys(metrics))metrics[k]=Number((metrics[k]/good.length).toFixed(6));
 const times=rows.map(x=>x.runs[mode]).filter(r=>!r.rejected).map(r=>r.ms).sort((a,b)=>a-b);
 return {...metrics,positive:good.length,negative:negative.length,emptyPositive:good.filter(x=>!x.runs[mode].hits).length,
  nonemptyNegative:negative.filter(x=>x.runs[mode].hits).length,rejected:rows.length-times.length,
  searchMs:[.5,.95,.99].map(q=>times[Math.ceil(q*times.length)-1])};
}
const summary=Object.fromEntries(modes.map(mode=>[mode,{overall:score(mode,trials),
 groups:Object.fromEntries([...new Set(trials.map(x=>x.group))].map(group=>[group,score(mode,trials.filter(x=>x.group===group))]))}]));
for(const mode of modes.filter(k=>k!=='strict')){
const evidence=trials.filter(x=>!x.absent).map(x=>x.runs[mode].evidence);
const mean=f=>evidence.reduce((sum,e)=>sum+f(e),0)/evidence.length;
summary[mode].excerpts={markedMessageRecall:mean(e=>e.marked/e.total),firstTwoRecall:mean(e=>e.firstTwo/e.total),
 averageCharacters:mean(e=>e.chars),checked:trials.reduce((sum,x)=>sum+x.runs[mode].evidence.quoted,0),
 p95ms:evidence.map(e=>e.excerptMs).sort((a,b)=>a-b)[Math.ceil(.95*evidence.length)-1]};
}
console.log(JSON.stringify({summary,trials}));
