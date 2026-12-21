import {turns,quote} from './dialogue-evidence.mjs';
import {words,searchTerm} from './lexical.mjs';
import {isContentTerm} from './search.mjs';
import {mask} from './secrets.mjs';

// Preserve case, punctuation, signs and units inside the statement.
const literal=s=>s.trim().replace(/\.$/u,'');
const keys=s=>new Set(words(s).map(searchTerm).filter(isContentTerm));
const cues=[
 ['question',/[?？]/u],
 ['negation',/(?<![\p{L}\d])(?:не|нет|никогда|без|no|not|never|cannot|without)(?![\p{L}\d])|n['’]t\b/iu],
 ['uncertain',/(?<!\p{L})(?:если|возможно|наверное|предлагаю|планируем|может|кажется|if|maybe|might|could|perhaps|probably|suggest|would)(?!\p{L})/iu],
 ['correction',/(?<!\p{L})(?:отмен\p{L}*|ошиб\p{L}*|поправка|исправ\p{L}*|теперь|вместо|передум\p{L}*|correction|actually|instead|changed|cancelled|canceled|mistake|retract)(?!\p{L})/iu],
 ['reported_speech',/["«»“”]|^(?:>|\x60)|(?<!\p{L})(?:цитата|пример|example|quote)(?!\p{L})/iu]
];
const flags=s=>cues.filter(([,re])=>re.test(s)).map(([key])=>key);

// Bound both work and output. Never expand the search scope or read inactive revisions.
export function checkClaim(store,claim,hits){
 if(typeof claim!=='string'||claim.trim().length<6||claim.length>240||/[\r\n]/.test(claim)||!/\p{L}/u.test(claim))
  throw Error('claim must be a single line of 6–240 characters');
 const expected=literal(claim),terms=keys(expected);
 const labels=[...terms].filter(k=>!/^\d+$/.test(k));
 const warnings=new Set(),examples=new Map();
 const read=store.db.prepare('SELECT v.messages FROM versions v JOIN sources s ON s.id=v.source_id AND s.revision=v.revision WHERE s.id=? AND s.revision=? AND length(CAST(v.messages AS BLOB))<=2097152');
 const page=hits.results.slice(0,8);
 if(hits.total>page.length)warnings.add('more_results');
 let scanned=0;
 for(const hit of page){
  if(hit.attachment||['note','email'].includes(hit.kind)){warnings.add('unsupported_source');continue;}
  const row=read.get(hit.id,hit.revision);
  if(!row){warnings.add('unavailable_revision');continue;}
  scanned++;
  let previousExact=false;
  for(const turn of turns(JSON.parse(row.messages))){
   const text=turn.content;
   const exact=literal(text)===expected;
   if(turn.role!=='user'&&!exact)continue;
   const save=kind=>{
    if(!examples.has(kind))examples.set(kind,{kind,id:hit.id,revision:hit.revision,...quote(turn,0)});
   };
   if(turn.role==='assistant'){save('assistant');continue;}
   if(exact){
    save('user');
    for(const f of flags(text))warnings.add(f);
    if(terms.size<2||text.length>240||mask(text)!==text||/[.!]\s+\p{L}/u.test(text))warnings.add('check_context');
   }else{
    // A fragment may be quoted, conditional, negated or followed by a correction.
    // Point to its exact position for inspection without upgrading it to a user statement.
    const at=text.indexOf(expected);
    if(at>=0&&!examples.has('fragment')){
     warnings.add('partial_turn');
     examples.set('fragment',{kind:'fragment',id:hit.id,revision:hit.revision,role:turn.role,
      message_id:turn.id,...(turn.time?{time:turn.time}:{}),offset:turn.offset+at,
      quote:text.slice(at,at+expected.length),clipped:true});
    }
    const found=keys(text),shared=[...terms].filter(k=>found.has(k)).length;
    const risks=flags(text);
    // A changed decimal or date can replace multiple numeric tokens at once.
    const sameField=labels.length>=2&&labels.length<terms.size&&labels.every(k=>found.has(k));
    const close=sameField||shared>=Math.max(1,terms.size-1);
    // Similar wording is a reason for review, never an inferred replacement.
    const revisionCue=risks.some(f=>['correction','negation'].includes(f));
    const related=shared>=2&&shared>=terms.size/2;
    const followUp=previousExact&&(risks.includes('correction')||(risks.includes('negation')&&text.length<=100));
    if(close||(related&&revisionCue)||followUp){
     for(const f of risks)warnings.add(f);
     if(close&&!risks.length)warnings.add('other_wording');
     save('review');
    }
   }
   previousExact=exact;
  }
 }
 const status=examples.has('user')?(warnings.size?'review':'user_quote')
  :examples.has('fragment')?'review':examples.has('assistant')?'assistant_only':'insufficient';
 return {status,scope:'returned_chat_revisions',scanned,warnings:[...warnings],evidence:[...examples.values()]};
}
