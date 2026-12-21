// Usage: node app/tools/benchmark-search.mjs path/to/longmemeval_s_cleaned.json
// Only the public, pinned dataset is accepted. No external API or configured database.
import fs from 'node:fs';
import {BrainStore,hash} from '../store.mjs';

const raw=fs.readFileSync(process.argv[2]);
if(hash(raw)!=='d6f21ea9d60a0d56f34a05b609c79c88a451d2ae03597821ea3d5a9678c3a442')throw Error('Expected LongMemEval S cleaned');
const tasks=JSON.parse(raw);
const modes=['strict','question'];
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
  for(const mode of n%2?modes:[...modes].reverse()){
   const rejected=mode==='strict'&&x.question.length>200;
   const start=performance.now();
   const hits=rejected?[]:store.search(x.question,{mode,ranking:'relevance',limit:8}).results;
   const ms=performance.now()-start;
   const ids=[...new Set(hits.map(item=>x.haystack_session_ids[Number(item.id.slice(5))]))];
   const ranks=ids.flatMap((id,i)=>x.answer_session_ids.includes(id)?[i+1]:[]);
   runs[mode]={rejected,ms,ranks,hits:ids.length};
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
console.log(JSON.stringify({summary,trials}));
