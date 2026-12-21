import path from 'node:path';
import {words,searchTerm,normalizePhrase} from './lexical.mjs';
import {rankingOptions,rankedScore,dateMillis} from './ranking.mjs';
import {parseQuery} from './query.mjs';
import {semanticContext,fuse,semanticText} from './semantic-index.mjs';

// Common question words may contribute to BM25, but alone are not evidence of a match.
const filler=new Set(words('а в во и или к ко как какой какая какие какую где когда почему что чем чём кто кого мы я ты он она они это этот у о об по на за с со от до для из ли был была было были есть мне мой наш вы не бы ней нём the a an of on at in to or with and for is are am was were be been being have had has i my we our you your me it this that what where when which who why how did does do can could would should please').map(searchTerm));
const unique=items=>[...new Set(items)];
const indexKeys=parsed=>unique(parsed.terms.map(searchTerm));
export const isContentTerm=key=>!filler.has(key);

function locate(text,parsed,weights){
 const lower=text.toLowerCase();
 for(const phrase of parsed.phrases){
  const at=lower.indexOf(phrase);
  if(at>=0)return at;
 }
 if(!weights){
  const positions=parsed.terms.map(t=>lower.indexOf(t)).filter(n=>n>=0);
  return positions.length?Math.min(...positions):-1;
 }
 // Find an actual word in the original text, keeping offsets valid after normalization.
 let best=-1,weight=-1;
 for(const match of text.matchAll(/[\p{L}\p{N}]+/gu)){
  const key=searchTerm(match[0].normalize('NFKC').toLowerCase());
  const w=weights.get(key);
  if(w>weight){weight=w;best=match.index;}
 }
 return best;
}

function present(store,hit,readBody,readAsset){
 const {d,parsed,rank,score,svc,cardOnly,weights}=hit;
 const body=readBody.get(d.id,d.revision).body;
 const position=hit.semanticOnly?-1:locate(body,parsed,weights);
 const at=Math.max(0,position);
 const assetId=hit.assetId??(position<0?hit.fallbackAsset:null);
 const start=Math.max(0,at-100);
 let snippet=body.slice(start,start+360),attachment;
 if(assetId){
  const a=readAsset.get(assetId,d.id);
  if(a){
   const from=Math.max(0,locate(a.text,parsed,weights)-80);
   attachment={id:assetId,name:a.name};
   snippet='Вложение «'+a.name+'»: '+a.text.slice(from,from+300);
  }
 }
 if(hit.semantic&&!attachment&&(hit.semanticOnly||position<0)){
  const row=store.db.prepare('SELECT messages FROM versions WHERE source_id=? AND revision=?').get(d.id,d.revision);
  const text=semanticText({kind:d.kind,body,messages:row.messages});
  snippet=hit.semantic.window==='tail'?text.slice(-360):text.slice(0,360);
 }
 return {...store.brief(d),...(svc?{service:svc}:{}),score:hit.fused??rank.score,
  ...(hit.semantic?{semantic:{similarity:hit.semantic.similarity,window:hit.semantic.window}}:{}),
  rank_factors:{lexical:score,freshness:rank.freshness_factor,usefulness:rank.usefulness_factor},
  match_type:hit.semanticOnly?'semantic':hit.assetId?'attachment':cardOnly?'source-card':'content',
  snippet,...(attachment?{attachment}:{}),match_offset:at};
}

function scope(db,{provider,folder,allowed_ids},sinceMs){
 // No version bodies, card payloads or source metadata during candidate selection.
 const select='SELECT id,length,revision,provider,title,source_path,source_date,date_basis FROM sources';
 const active=new Map();
 let count,average;
 if(provider||folder||allowed_ids||sinceMs!==null){
  let sum=0;
  for(const d of db.prepare(select).iterate()){
   if((allowed_ids&&!allowed_ids.has(d.id))||(provider&&d.provider!==provider)||
    (folder&&!(d.source_path||'').startsWith(folder))||
    (sinceMs!==null&&(dateMillis(d.source_date)??-Infinity)<sinceMs))continue;
   active.set(d.id,d);sum+=d.length;
  }
  count=active.size;average=sum/(count||1)||1;
  return {active,count,average,allowed:id=>active.has(id),inScope:id=>active.has(id)};
 }
 ({count,average}=db.prepare('SELECT count(*) count,coalesce(avg(length),1) average FROM sources').get());
 const ids=new Set();
 return {active,count,average:average||1,inScope:()=>true,allowed:id=>{ids.add(id);return true;},load(){
  if(!ids.size)return;
  // A full table scan is cheaper than thousands of individual primary-key probes.
  const dense=ids.size>count/2;
  const rows=dense?db.prepare(select).all():db.prepare(select+' WHERE id IN (SELECT value FROM json_each(?))').all(JSON.stringify([...ids]));
  for(const d of rows)active.set(d.id,d);
 }};
}

export function search(store,query,options={}){
 const {limit=30,offset=0,ranking='balanced',since,service='include',mode='strict'}=options;
 if(!['strict','question'].includes(mode))throw Error('Invalid search mode');
 const question=mode==='question';
 if(typeof query!=='string'||(question&&query.length>512))throw Error('Invalid search query');
 const variants=query.split(' || ').slice(0,3).map(q=>parseQuery(q,mode));
 const {sinceMs}=rankingOptions({ranking,since:since||undefined});
 const db=store.db,now=Date.now(),hits=new Map();
 const scopeInfo=scope(db,options,sinceMs);
 const {active,average,count,allowed}=scopeInfo;
 const context=options[semanticContext];
 const dense=context?.index?.matches(context.vector,scopeInfo.inScope,service,context.requested);
 if(dense)for(const item of dense)allowed(item.id);
 const lexical=dense&&context.requested==='semantic'?[]:variants;
 const allTerms=unique(lexical.flatMap(p=>p.terms.flatMap(t=>[t,searchTerm(t)])));
 const readTerms=db.prepare('SELECT source_id,tf FROM terms WHERE term=?');
 const readCards=db.prepare('SELECT source_id,revision,tf FROM card_terms WHERE term=?');
 const readAssets=db.prepare('SELECT t.source_id,t.asset_id,t.tf,a.state,a.mime FROM asset_terms t JOIN assets a ON a.id=t.asset_id AND a.source_id=t.source_id WHERE t.term=?');
 const postings=new Map(),cards=new Map(),assets=new Map();
 const inScope=r=>allowed(r.source_id);
 for(const t of allTerms){
  postings.set(t,new Map(readTerms.all(t).filter(inScope).map(r=>[r.source_id,r.tf])));
  cards.set(t,readCards.all(t).filter(inScope));
  assets.set(t,readAssets.all(t).filter(inScope));
 }
 scopeInfo.load?.();
 const readBody=db.prepare('SELECT body FROM versions WHERE source_id=? AND revision=?');
 const readAsset=db.prepare('SELECT coalesce(b.text,t.text) text,s.name,s.mime,s.state FROM asset_text t JOIN assets s ON s.id=t.asset_id LEFT JOIN asset_text_bodies b ON b.hash=t.body_hash WHERE t.asset_id=? AND s.source_id=?');
 const serviceOf=db.prepare('SELECT category,rule FROM mail_categories WHERE source_id=?');
 const assess=db.prepare('SELECT score FROM assessments WHERE source_id=? AND revision=?');
 const hasAssessments=ranking!=='relevance'&&db.prepare('SELECT 1 FROM assessments LIMIT 1').get();
 for(const parsed of lexical){
  const keys=indexKeys(parsed),quoted=parsed.phrases.length>0;
  const containsPhrases=fields=>parsed.phrases.every(p=>fields.some(f=>(' '+f+' ').includes(' '+p+' ')));
  const effective=new Map(),attachments=new Map(),idf=new Map();
  for(const key of keys){
   const rows=new Map(postings.get(key));
   if(!quoted)for(const c of cards.get(key)){
    if(active.get(c.source_id)?.revision===c.revision)rows.set(c.source_id,(rows.get(c.source_id)||0)+2*c.tf);
   }
   for(const a of assets.get(key)){
    rows.set(a.source_id,(rows.get(a.source_id)||0)+a.tf*.5);
    if(!attachments.has(a.source_id))attachments.set(a.source_id,new Map());
    const byId=attachments.get(a.source_id);
    const item=byId.get(a.asset_id)??{id:a.asset_id,terms:0,tf:0,informative:0,state:a.state,mime:a.mime};
    item.terms++;item.tf+=a.tf;
    if(!filler.has(key))item.informative++;
    byId.set(a.asset_id,item);
   }
   effective.set(key,rows);
   idf.set(key,Math.log(1+(count-rows.size+.5)/(rows.size+.5)));
  }
  const weights=question?new Map(keys.map(k=>[k,filler.has(k)?0:idf.get(k)])):null;
  const smallest=keys.reduce((a,b)=>effective.get(a).size<=effective.get(b).size?a:b);
  const candidates=question?new Set():effective.get(smallest).keys();
  if(question)for(const key of keys){
   if(!quoted&&filler.has(key))continue;
   for(const id of effective.get(key).keys())candidates.add(id);
  }
  for(const id of candidates){
   const d=active.get(id);
   if(!d||(!question&&!keys.every(k=>effective.get(k).has(id))))continue;
   const svc=d.provider==='email'?serviceOf.get(id):null;
   if(svc&&(service==='exclude'||(svc.category==='code'&&service!=='only')))continue;
   if(!svc&&service==='only')continue;
   const matched=question?keys.filter(k=>effective.get(k).has(id)):keys;
   let assetId=null,fallbackAsset=null,pdf=false;
   const evidenceKeys=question&&!quoted?matched.filter(k=>!filler.has(k)):matched;
   const hasOriginal=evidenceKeys.every(k=>postings.get(k).has(id));
   if(attachments.has(id)){
    const list=[...attachments.get(id).values()].sort((a,b)=>(question?b.informative-a.informative:0)||b.terms-a.terms||b.tf-a.tf);
    for(const match of list){
     if(!question&&match.terms<keys.length)continue;
     if(question&&!quoted&&!match.informative)continue;
     if(!quoted&&hasOriginal&&!['text-only','text-with-original'].includes(match.state))continue;
     if(quoted){
      const a=readAsset.get(match.id,id);
      if(!a||!containsPhrases([normalizePhrase(a.name),normalizePhrase(a.text)]))continue;
     }
     assetId=match.id;pdf=match.mime==='application/pdf'&&match.terms===matched.length;break;
    }
    if(!assetId&&!quoted&&!question){
     const byKey=k=>assets.get(k).find(a=>a.source_id===id);
     const onlyAsset=matched.find(k=>byKey(k)&&!postings.get(k).has(id)&&!cards.get(k).some(c=>c.source_id===id&&c.revision===d.revision));
     if(onlyAsset)assetId=byKey(onlyAsset).asset_id;
     else fallbackAsset=byKey(matched.find(byKey))?.asset_id;
    }
   }
   if(quoted&&!assetId&&!containsPhrases([normalizePhrase(d.title),normalizePhrase(readBody.get(id,d.revision).body)]))continue;
   let score=0;
   for(const key of matched){
    const tf=effective.get(key).get(id);
    score+=idf.get(key)*tf*2.2/(tf+1.2*(.25+.75*d.length/average));
   }
   const titleTerms=new Set(words(d.title+' '+path.basename(d.source_path||''))),titleKeys=new Set([...titleTerms].map(searchTerm));
   score+=matched.filter(k=>titleKeys.has(k)).length*2;
   for(const t of parsed.terms)if(searchTerm(t)!==t){
    if(postings.get(t).has(id))score+=.5;
    if(titleTerms.has(t))score+=.5;
   }
   if(normalizePhrase(d.title)===parsed.phrase)score+=5;
   if(pdf)score+=3;
   const assessment=hasAssessments?assess.get(id,d.revision):null;
   const rank=rankedScore(score,{source_dates:d.source_date?[{value:d.source_date,basis:d.date_basis}]:[]},assessment,now,ranking);
   if(svc)rank.score*=.3;
   if(!hits.has(id)||hits.get(id).rank.score<rank.score){
    hits.set(id,{d,parsed,rank,score,svc,assetId,fallbackAsset,cardOnly:!quoted&&!hasOriginal,weights,
     time:ranking==='recent'?(dateMillis(d.source_date)??-Infinity):0});
   }
  }
 }
 const compare=(a,b)=>b.time-a.time||b.rank.score-a.rank.score||a.d.id.localeCompare(b.d.id);
 const sorted=[...hits.values()].sort(compare);
 if(dense){
  const scores=fuse(sorted,dense,context.requested);
  for(const item of dense){
   let hit=hits.get(item.id);
   // Weak similarities can reinforce a lexical hit but cannot introduce a new source.
   if(!hit&&item.rerankOnly)continue;
   if(!hit){
    const d=active.get(item.id);
    if(!d)continue;
    const svc=d.provider==='email'?serviceOf.get(d.id):null;
    hit={d,parsed:variants[0],svc,score:0,semanticOnly:true,rank:{score:0,freshness_factor:1,usefulness_factor:1},
     time:ranking==='recent'?(dateMillis(d.source_date)??-Infinity):0};
    sorted.push(hit);
   }
   if(!item.rerankOnly)hit.semantic=item;
  }
  for(const [i,hit] of sorted.entries())hit.fused=scores.get(hit.d.id)??1/(i+1);
  sorted.sort((a,b)=>b.time-a.time||b.fused-a.fused);
 }
 const start=Math.max(0,Number(offset)||0),page=sorted.slice(start,start+Math.max(1,Math.min(100,limit)));
 const detail=db.prepare('SELECT * FROM sources WHERE id=? AND revision=?');
 const results=page.map(hit=>{
  hit.d=detail.get(hit.d.id,hit.d.revision);
  return present(store,hit,readBody,readAsset);
 });
 const search_mode=dense?'local-'+context.requested:question?'indexed-bm25-question':'indexed-bm25-all-terms';
 return {query,results,total:sorted.length,search_mode,
  ...(context?{semantic_status:context.reason||context.index.state,requested_mode:context.requested,local_embeddings:dense?1:0}:{}),
  ...(question?{evidence_status:'candidates_only'}:{}),morphology:'russian-snowball-v1',ranking,model_calls:0};
}
