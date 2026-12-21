import {spawn} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import {createInterface} from 'node:readline';
import {createHash} from 'node:crypto';

export const dimensions=384;
export const modelId='multilingual-minilm-2c4055b-128-v1';
export const inputHash=text=>createHash('sha256').update(modelId+'\0'+text).digest('hex');

// The model sees at most 128 tokens per window. Bound preprocessing on large exports.
export function windows(text){
 const first=text.slice(0,2048);
 return text.length>2048?[first,text.slice(-480)]:[first];
}
export function vector(bytes){
 if(bytes.byteLength!==dimensions*4)throw Error('Invalid vector length');
 const v=new Float32Array(bytes.buffer.slice(bytes.byteOffset,bytes.byteOffset+bytes.byteLength));
 let norm=0;
 for(const x of v)norm+=x*x;
 if(!Number.isFinite(norm)||Math.abs(norm-1)>.001)throw Error('Invalid vector norm');
 return v;
}

// No shell, network listener, remote model API or query text in process arguments.
export const idleMs=5*60*1000;

export function localEncoder(directory,python=process.env.BRAIN_SEMANTIC_PYTHON||'python',timeout=idleMs){
 let worker,timer,closed=false,active=0;
 function unload(){
  clearTimeout(timer);
  worker?.close();
  worker=null;
 }
 return {
  idleMs:timeout,
  get running(){return Boolean(worker?.running);},
  close(){closed=true;unload();},
  async encode(texts){
   if(closed)throw Error('Local encoder unavailable');
   clearTimeout(timer);
   if(!worker?.running)worker=startWorker(directory,python);
   active++;
   try{return await worker.encode(texts);}
   finally{
    active--;
    if(!closed&&!active)timer=setTimeout(unload,timeout).unref();
   }
  }
 };
}

function startWorker(directory,python){
 const script=fileURLToPath(new URL('../python/semantic.py',import.meta.url));
 const proc=spawn(python,['-I','-B',script,directory],{windowsHide:true,stdio:['pipe','pipe','ignore']});
 const lines=createInterface({input:proc.stdout});
 let stopped=false,current=null;
 const pending=[];
 function close(){
  if(stopped)return;
  stopped=true;
  const error=Error('Local encoder unavailable');
  if(current){clearTimeout(current.timer);current.reject(error);current=null;}
  for(const item of pending.splice(0))item.reject(error);
  lines.close();proc.stdin.destroy();proc.kill();
 }
 function next(){
  if(stopped||current||!pending.length)return;
  current=pending.shift();
  current.timer=setTimeout(close,15000);
  proc.stdin.write(JSON.stringify(current.texts.map(t=>t.toWellFormed()))+'\n');
 }
 proc.once('error',close);proc.once('exit',close);
 proc.stdin.on('error',close);proc.stdout.on('error',close);
 lines.on('line',line=>{
  if(!current)return close();
  try{
   const bytes=Buffer.from(line,'base64'),size=dimensions*4;
   if(bytes.length!==size*current.texts.length)return close();
   const values=current.texts.map((_,i)=>vector(bytes.subarray(i*size,(i+1)*size)));
   clearTimeout(current.timer);current.resolve(values);current=null;next();
  }catch{close();}
 });
 return {get running(){return !stopped;},close,encode(texts){
  if(stopped||pending.length>=16||!texts.length||texts.length>16||texts.some(t=>typeof t!=='string'||t.length>2048))
   return Promise.reject(Error('Local encoder not ready'));
  return new Promise((resolve,reject)=>{pending.push({texts,resolve,reject});next();});
 }};
}
