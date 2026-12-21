// Optional, public data only. Build a reusable cache for benchmark-search.mjs.
import fs from 'node:fs';
import {hash} from '../store.mjs';
import {localEncoder,windows,inputHash} from '../lib/semantic-encoder.mjs';

const raw=fs.readFileSync(process.argv[2]);
if(hash(raw)!=='d6f21ea9d60a0d56f34a05b609c79c88a451d2ae03597821ea3d5a9678c3a442')throw Error('Expected LongMemEval S cleaned');
const tasks=JSON.parse(raw);
const inputs=new Set(tasks.map(x=>x.question));
const tails=new Set();
for(const x of tasks)for(const session of x.haystack_sessions){
 const text=session.filter(m=>['user','assistant'].includes(m.role)).map(m=>m.content.trim()).filter(Boolean).join('\n');
 const [head,tail]=windows(text);
 if(head)inputs.add(head);
 if(tail)tails.add(tail);
}
for(const t of tails)inputs.add(t);
const unique=[...inputs];
const fd=fs.openSync(process.argv[3],'wx');
const encoder=localEncoder(process.env.BRAIN_SEMANTIC_DIR);
try{
 const start=performance.now();
 console.error('Unique strings',unique.length,'tail strings',tails.size);
 for(let i=0;i<unique.length;i+=16){
  const batch=unique.slice(i,i+16),vec=await encoder.encode(batch);
  fs.writeSync(fd,batch.map((text,j)=>inputHash(text)+' '+Buffer.from(vec[j].buffer).toString('base64')+'\n').join(''));
  if(i%1024===0)console.error(i,Math.round((performance.now()-start)/1000));
 }
 console.error('seconds',(performance.now()-start)/1000);
}finally{encoder.close();fs.closeSync(fd);}
