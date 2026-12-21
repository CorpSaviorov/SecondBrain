import {words,searchTerm,normalizePhrase} from './lexical.mjs';
import {parseQuery} from './query.mjs';
import {isContentTerm} from './search.mjs';

// One representation for MCP excerpts and brain_get_record offsets. Only visible turns count.
export function* turns(messages){
 let offset=0;
 for(const {id,role,time,text} of messages){
  if(role!=='user'&&role!=='assistant')continue;
  const content=String(text||'').trim();
  if(!content)continue;
  const header='['+role+(time?' · '+String(time).slice(0,16).replace('T',' '):'')+']\n';
  yield {id,role,time,header,content,offset:offset+header.length};
  offset+=header.length+content.length+2;
 }
}

export function dialogueText(messages){
 return [...turns(messages)].map(m=>m.header+m.content).join('\n\n');
}

export function quote(m,anchor){
 const start=Math.max(0,anchor-80);
 let from=start,to=Math.min(m.content.length,start+240);
 // Avoid splitting UTF-16 surrogate pairs at a window boundary.
 if(from&&/[\uDC00-\uDFFF]/.test(m.content[from]))from++;
 if(to<m.content.length&&/[\uD800-\uDBFF]/.test(m.content[to-1]))to--;
 return {role:m.role,message_id:m.id,...(m.time?{time:m.time}:{}),offset:m.offset+from,
  quote:m.content.slice(from,to),clipped:from>0||to<m.content.length};
}

// Score turns together inside the already-authorized result page. Never use a card as a transcript.
export function dialogueEvidence(store,query,hits){
 const variants=query.split(' || ').slice(0,3).map(q=>parseQuery(q,'question'));
 const keys=new Set(variants.flatMap(q=>q.terms.map(searchTerm)).filter(isContentTerm));
 const read=store.db.prepare(`SELECT v.messages FROM versions v JOIN sources s ON s.id=v.source_id AND s.revision=v.revision
  WHERE s.id=? AND s.revision=? AND length(CAST(v.messages AS BLOB))<=2097152`);
 const docs=[],df=new Map(),edges=new Map();
 let totalLength=0;
 for(const hit of hits){
  if(hit.kind==='note'||hit.kind==='email'||hit.attachment)continue;
  const row=read.get(hit.id,hit.revision);
  if(!row)continue;
  for(const turn of turns(JSON.parse(row.messages))){
   if(hit.semantic&&(hit.semantic.window==='tail'||!edges.has(hit.id))){
    const tail=hit.semantic.window==='tail';
    const anchor=tail?Math.max(0,turn.content.length-160):0;
    edges.set(hit.id,{...quote(turn,anchor),basis:'semantic_window'});
   }
   const terms=new Map();
   let length=0;
   for(const match of turn.content.matchAll(/[\p{L}\p{N}]+/gu)){
    length++;
    const key=searchTerm(match[0].normalize('NFKC').toLowerCase());
    if(!keys.has(key))continue;
    if(!terms.has(key)){
     df.set(key,(df.get(key)||0)+1);
     terms.set(key,{tf:0,at:match.index});
    }
    terms.get(key).tf++;
   }
   totalLength+=length;
   docs.push({id:hit.id,turn,terms,length});
  }
 }
 const avg=totalLength/docs.length||1;
 const quoted=variants.filter(q=>q.phrases.length);
 const selected=new Map();
 for(const {id,turn,terms,length} of docs){
  let score=0,anchor=0,top=0;
  if(quoted.length){
   const content=' '+normalizePhrase(turn.content)+' ';
   const matched=quoted.find(q=>q.phrases.every(p=>content.includes(' '+p+' ')));
   if(matched){
    score=1;
    top=Infinity;
    // Whitespace and punctuation may differ between the query and the exact source.
    const phraseAt=content.indexOf(' '+matched.phrases[0]+' ');
    const preceding=words(content.slice(0,phraseAt)).length;
    let position=0;
    for(const word of turn.content.matchAll(/[\p{L}\p{N}]+/gu)){
     if(position++===preceding){anchor=word.index;break;}
    }
   }else if(!variants.some(q=>!q.phrases.length&&q.terms.some(t=>terms.has(searchTerm(t)))))continue;
  }
  for(const [key,{tf,at}] of terms){
   const n=df.get(key),idf=Math.log(1+(docs.length-n+.5)/(n+.5));
   const part=idf*tf*2.2/(tf+1.2*(.25+.75*length/avg));
   if(part>top){top=part;anchor=at;}
   score+=part;
  }
  if(!score)continue;
  const list=selected.get(id)||[];
  list.push({score,turn,anchor});
  selected.set(id,list);
 }
 for(const [id,list] of selected){
  const best=list.sort((a,b)=>b.score-a.score).slice(0,2);
  selected.set(id,best.map(({turn,anchor})=>quote(turn,anchor)));
 }
 // A window match connects a source, not a particular claim. Label the contextual preview.
 for(const [id,edge] of edges)if(!selected.has(id))selected.set(id,[edge]);
 return selected;
}
