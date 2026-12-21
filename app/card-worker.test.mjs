import {test} from 'node:test';import assert from 'node:assert/strict';import fs from 'node:fs';import os from 'node:os';import path from 'node:path';
import {BrainStore} from './store.mjs';import {ModelProvider} from './model-provider.mjs';import {CardWorker,SCHEDULED_UNITS,PARALLEL_LANES} from './card-worker.mjs';import {freezeSource,reviewPacket,validateReview} from './card-packets.mjs';
const source=(id,text='Пользователь выбрал локальную базу данных для проекта.')=>({provider:'chatgpt',external_id:id,title:'Тест '+id,body:text,messages:[{id:'m1',role:'user',text}]});
function answer(packet){if(packet.schema==='canonical-synthesis-packet-v1'){const c=[...(packet.previous?.candidates||[]),...packet.parts.flatMap(p=>p.candidates)][0];return {title:'Сводная карточка',questions:['Что выбрано?'],keywords:['локальная база'],uncertainties:[],items:c?[{kind:c.kind,text:c.text,refs:[c.id]}]:[]};}
 // Like the real model: find the unit by its visible header in the text, quote the start of that message.
 const u=packet.units.find(u=>['user','assistant','note','email'].includes(u.role)),h=u?packet.text.indexOf('['+u.id+' '):-1,from=h<0?0:packet.text.indexOf('\n',h)+1,stop=packet.text.indexOf('\n\n',from),quote=u&&packet.text.slice(from,Math.min(stop<0?packet.text.length:stop,from+65));
 return {disposition:'card',title:'Проверенная карточка',questions:['Что выбрано?'],keywords:['локальная база'],uncertainties:[],items:[{kind:u.role==='note'?'note_statement':u.role==='email'?'source_statement':u.role==='assistant'?'assistant_suggestion':'user_goal',text:'Сведения с сохранённой атрибуцией',evidence:[{unit_id:u.id,role:u.role,quote}]}]};}
function fixture({reply=answer,store=new BrainStore(':memory:'),clock=()=>Date.now()}={}){let calls=0;const p=new ModelProvider(store,{secretDir:fs.mkdtempSync(path.join(os.tmpdir(),'brain-worker-key-')),fetchImpl:async(_url,options)=>{calls++;const body=JSON.parse(options.body),packet=JSON.parse(body.input[1].content[0].text),value=await reply(packet);return new Response(JSON.stringify({status:'completed',usage:{input_tokens:100,output_tokens:150},output:[{type:'message',content:[{type:'output_text',text:JSON.stringify(value)}]}]}));}});p.save({model:'gpt-6-luna',api_key:'fixture-key-only',input_usd_per_million:1,output_usd_per_million:1,automatic:true});const w=new CardWorker(store,p,{now:clock});return {s:store,p,w,calls:()=>calls};}
test('cutover does not enqueue historical archive; new captures automatically enter persistent queue',()=>{const s=new BrainStore(':memory:');s.ingest(source('old'));const f=fixture({store:s});assert.equal(f.w.status().counts.historical,1);s.ingest(source('new'));assert.equal(f.w.status().counts.waiting,1);s.ingest(source('new'));assert.equal(f.w.status().counts.waiting,1);s.close();});
test('one run processes at most two units, saves exact frozen citations and BM25, original stays unchanged',async()=>{const f=fixture();const a=f.s.ingest(source('a'));f.s.ingest(source('b'));f.s.ingest(source('c'));const before=f.s.detail(a.id).body,r=await f.w.run();assert.equal(r.units,2);assert.equal(r.changed_cards,2);assert.equal(f.calls(),2);assert.equal(f.w.status().counts.waiting,1);const card=f.s.detail(a.id).card;assert.equal(card.reviewer,'gpt-6-luna');assert.equal(card.items[0].evidence[0].message_id,'m1');const evidence=f.s.db.prepare('SELECT text FROM card_evidence WHERE source_id=? AND original_hash=?').get(a.id,card.sha256);assert.ok(evidence.text.includes(card.items[0].evidence[0].quote));assert.equal(f.s.detail(a.id).body,before);assert.equal(f.s.search('локальная база').total,3);f.s.close();});
test('invalid citation is not stored or automatically retried; empty review after validation failure remains blocked',async()=>{let n=0;const f=fixture({reply:p=>{n++;const r=answer(p);if(n===1)r.items[0].evidence[0].quote='Выдуманная цитата отсутствует';else{r.disposition='no-useful-content';r.items=[];r.questions=[];r.keywords=[];}return r;}});const a=f.s.ingest(source('a'));assert.equal((await f.w.run()).errors,1);assert.equal(f.s.stats().cards,0);await f.w.run();assert.equal(f.calls(),1);f.w.retry(a.id);assert.equal((await f.w.run()).errors,1);assert.equal(f.s.stats().cards,0);assert.equal(f.w.status().counts['needs-review'],1);f.s.close();});
test('source changed during request cannot receive a stale card',async()=>{let f;f=fixture({reply:p=>{f.s.ingest(source('a','Новая версия источника, изменённая во время запроса.'));return answer(p);}});f.s.ingest(source('a'));await f.w.run();assert.equal(f.s.db.prepare('SELECT count(*) n FROM cards WHERE source_id=? AND revision<>?').get('chatgpt:a',f.s.db.prepare('SELECT revision FROM sources WHERE id=?').get('chatgpt:a').revision).n,0);assert.ok(f.w.status().counts.superseded);f.s.close();});
test('long sources resume from saved parts and receive bounded synthesis without rereading source',async()=>{const f=fixture(),text=Array.from({length:420},(_,i)=>`Фрагмент ${String(i).padStart(6,'0')}: сведения проекта и уникальное окно проверки.\n`).join('');const a=f.s.ingest(source('long',text));for(let i=0;i<12&&!f.w.status().counts.complete;i++)await f.w.run();assert.equal(f.w.status().counts.complete,1,JSON.stringify(f.w.status()));const c=f.s.detail(a.id).card;assert.equal(c.schema,'source-card-synthesis-v1');assert.equal(c.synthesis_complete,true);assert.ok(c.items[0].evidence[0].quote);assert.ok(f.calls()>2);f.s.close();});
test('scheduler has one lock and skips hourly catch-up; disabled connectors do not invoke model',async()=>{let time=Date.now();const f=fixture({clock:()=>time});f.s.ingest(source('a'));f.s.ingest(source('b'));f.s.ingest(source('c'));const first=await f.w.run('scheduled');assert.equal(first.units,3);assert.equal((await f.w.run('scheduled')).idle,true);assert.equal(f.calls(),3);f.s.ingest(source('d'));assert.equal((await f.w.run('scheduled')).units,1);assert.equal(f.calls(),4);assert.equal(f.s.db.prepare('SELECT count(*) n FROM processing_runs').get().n,2);f.s.close();});
test('missing rates block before network; queue survives reopening without starting historical work',async()=>{const root=fs.mkdtempSync(path.join(os.tmpdir(),'brain-worker-db-')),file=path.join(root,'brain.sqlite');let f=fixture({store:new BrainStore(file)});f.p.save({input_usd_per_million:null});f.s.ingest(source('a'));assert.equal((await f.w.run()).blocked,true);assert.equal(f.calls(),0);f.s.close();f=fixture({store:new BrainStore(file)});assert.equal(f.w.status().counts.waiting,1);await f.w.run();assert.equal(f.w.status().counts.complete,1);f.s.close();});
test('authoritative roles and window reject converting assistant advice into a user decision',()=>{const d={...source('a'),id:'chatgpt:a',revision:'rev',kind:'chat'},v={messages:JSON.stringify([{id:'m',role:'assistant',text:'Предлагаю хранить записи в локальной базе данных.'}]),body:''},s=freezeSource(d,v),p=reviewPacket(s,0),r=answer(p);r.items[0].kind='accepted_decision';assert.throws(()=>validateReview(r,s,0),/роль|автора|сообщение/);});
test('one existing card request extracts grounded candidates and updates on the next revision',async t=>{
 const {discoverFacts}=await import('./lib/fact-extraction.mjs');
 const f=fixture({reply:p=>{
  assert.ok(p.output_contract.facts);
  const r=answer(p),q=r.items[0].evidence[0];
  r.facts=[{kind:'change',subject:'Vega',field:'palette',value:q.quote.includes('синюю')?'синюю':'белую',unit_id:q.unit_id,quote:q.quote}];
  return r;
 }});
 t.after(()=>f.s.close());
 const sent=[],transport=f.p.fetch;
 f.p.fetch=(url,options)=>{
  sent.push(JSON.parse(options.body).model);
  return transport(url,options);
 };
 for(const [i,value] of ['синюю','белую'].entries()){
  const model='fixture-card-'+i;
  f.p.save({model,input_usd_per_million:1,output_usd_per_million:1});
  const {id}=f.s.ingest(source('branding','Для Vega утвердили '+value+' палитру.'));
  assert.equal((await f.w.run()).changed_cards,1);
  assert.equal(sent[i],model);
  assert.equal(f.s.detail(id).card.reviewer,model);
  const found=discoverFacts(f.s,f.s.search('Vega'));
  assert.deepEqual(found.candidates.map(c=>c.value),[value]);
  assert.equal(f.calls(),i+1);
 }
});
test('separate worker instances share one lock and cannot charge concurrently',async()=>{
 let release;const f=fixture({reply:async p=>{await new Promise(r=>release=r);return answer(p);}});f.s.ingest(source('a'));const first=f.w.run('manual',{maxUnits:1});while(!release)await new Promise(r=>setImmediate(r));const second=new CardWorker(f.s,f.p);assert.equal((await second.run()).busy,true);assert.equal(f.calls(),1);release();assert.equal((await first).changed_cards,1);f.s.close();
});
test('disabled connector preserves queued source without sending it; expired request returns to the queue (bounded)',async()=>{
 const f=fixture();f.s.db.exec('CREATE TABLE source_connectors(id TEXT PRIMARY KEY,provider TEXT,enabled INTEGER,config TEXT)');f.s.db.prepare('INSERT INTO source_connectors VALUES(?,?,?,?)').run('chatgpt','chatgpt',0,'{"account":"personal"}');const a=f.s.ingest(source('a'));assert.equal((await f.w.run()).units,0);assert.equal(f.calls(),0);
 f.s.db.prepare("UPDATE processing_queue SET status='processing' WHERE source_id=?").run(a.id);new CardWorker(f.s,f.p);assert.equal(f.w.status().counts['needs-review'],undefined);assert.equal(f.w.status().counts.waiting,1);assert.equal(f.calls(),0);f.s.close();
});
test('verified claims survive an invalid sibling with visible omissions; all-invalid never becomes empty success',async()=>{
 const f=fixture({reply:p=>{const v=answer(p);v.items.push({...v.items[0],text:'Неподтверждённый пункт',evidence:[{unit_id:p.units[0].id,role:'user',quote:'Цитата отсутствует в исходнике'}]});return v;}});const r=f.s.ingest(source('mixed'));const result=await f.w.run('manual',{maxUnits:1});assert.equal(result.changed_cards,1);const c=f.s.detail(r.id).card;assert.equal(c.items.length,1);assert.equal(c.validation.rejected_items,1);assert.ok(c.items[0].evidence[0].quote);assert.equal(f.w.status().counts.complete,1);f.s.close();
});
const chat=(id,n,{edit=-1}={})=>{const messages=Array.from({length:n},(_,i)=>({id:'m'+i,role:i%2?'assistant':'user',text:`Сообщение ${String(i).padStart(4,'0')}${i===edit?' (исправлено)':''}: `+'подробности проекта и уникальные сведения окна. '.repeat(18)}));return {provider:'chatgpt',external_id:id,title:'Длинный '+id,body:messages.map(m=>m.text).join('\n'),messages};};
async function drain(f,id){for(let i=0;i<40;i++){const st=f.s.db.prepare("SELECT status FROM processing_queue q JOIN sources s ON s.id=q.source_id AND s.revision=q.revision WHERE q.source_id=?").get(id)?.status;if(st==='complete')return;await f.w.run();}throw Error('not complete: '+JSON.stringify(f.w.status().counts));}
test('appended long chat inherits byte-identical validated windows; only changed tail and synthesis are re-read',async()=>{const f=fixture();const a=f.s.ingest(chat('grow',40));await drain(f,a.id);const first=f.calls(),parts1=f.s.db.prepare("SELECT count(*) n FROM cards WHERE source_id=? AND card_key LIKE 'part:%'").get(a.id).n;assert.ok(parts1>=4,'expected several windows, got '+parts1);
 f.s.ingest(chat('grow',41));await drain(f,a.id);const rev=f.s.db.prepare('SELECT revision FROM sources WHERE id=?').get(a.id).revision;
 const cards=f.s.db.prepare("SELECT card_key,payload FROM cards WHERE source_id=? AND revision=?").all(a.id,rev).map(r=>({key:r.card_key,...JSON.parse(r.payload)}));const inherited=cards.filter(c=>c.inherited_from&&c.key.startsWith('part:'));
 assert.ok(inherited.length>=parts1-2,'inherited '+inherited.length+' of '+parts1);const evidence=f.s.db.prepare('SELECT text FROM card_evidence WHERE source_id=? AND revision=?').get(a.id,rev).text;
 for(const c of cards.filter(c=>c.key.startsWith('part:')))for(const it of c.items)for(const e of it.evidence)assert.equal(evidence.slice(e.start_char,e.end_char),e.quote);
 for(const c of inherited){assert.equal(c.revision,rev);assert.equal(c.sha256,cards.find(x=>x.key==='synthesis').sha256);}
 const second=f.calls()-first;assert.ok(second<first,`re-read ${second} units vs ${first} initially`);assert.equal(cards.find(x=>x.key==='synthesis').synthesis_complete,true);f.s.close();});
test('edit inside an early message stops inheritance at that window; later windows are re-read',async()=>{const f=fixture();const a=f.s.ingest(chat('edit',40));await drain(f,a.id);const first=f.calls();
 f.s.ingest(chat('edit',40,{edit:1}));await drain(f,a.id);const rev=f.s.db.prepare('SELECT revision FROM sources WHERE id=?').get(a.id).revision;
 assert.equal(f.s.db.prepare("SELECT count(*) n FROM cards WHERE source_id=? AND revision=? AND payload LIKE '%inherited_from%'").get(a.id,rev).n,0);assert.ok(f.calls()-first>=first-1);f.s.close();});
test('a source that receives a new revision keeps its queue position instead of moving behind newer arrivals',async()=>{const order=[];const f=fixture({reply:p=>{order.push(p.source_id);return answer(p);}});const tick=()=>new Promise(r=>setTimeout(r,15));f.s.ingest(source('first'));await tick();f.s.ingest(source('second'));await tick();f.s.ingest(source('first','Обновлённая версия первого источника с новым текстом.'));const r=await f.w.run();assert.equal(r.units,2);assert.deepEqual(order,['chatgpt:first','chatgpt:second']);f.s.close();});
test('manual pass stays at two units while scheduled pass may take up to the configured limit and renews its lock',async()=>{let time=Date.now();const f=fixture({clock:()=>time});for(const id of ['a','b','c','d','e'])f.s.ingest(source(id));assert.equal((await f.w.run()).units,2);await assert.rejects(f.w.run('manual',{maxUnits:SCHEDULED_UNITS+1}));const r=await f.w.run('scheduled');assert.equal(r.units,3);assert.equal(f.w.status().unit_limit,SCHEDULED_UNITS);f.s.close();});
test('continuous drain: productive passes chain immediately; an all-error pass backs off for an hour',async()=>{let time=Date.now(),fail=false;const f=fixture({clock:()=>time,reply:p=>{if(fail){const r=answer(p);r.items[0].evidence[0].quote='Выдуманная цитата отсутствует';return r;}return answer(p);}});
 for(let i=0;i<SCHEDULED_UNITS+5;i++)f.s.ingest(source('q'+i));assert.equal((await f.w.run('scheduled')).units,SCHEDULED_UNITS);assert.equal((await f.w.run('scheduled')).units,5);
 fail=true;f.s.ingest(source('bad'));assert.equal((await f.w.run('scheduled')).errors,1);f.s.ingest(source('next'));assert.equal((await f.w.run('scheduled')).busy,true);time+=3601000;fail=false;assert.equal((await f.w.run('scheduled')).units,1);f.s.close();});
test('parallel lanes process different sources concurrently and never the same source twice at once',async()=>{let active=0,peak=0;const seen=new Set(),dup=[];const f=fixture({reply:async p=>{if(seen.has(p.source_id))dup.push(p.source_id);seen.add(p.source_id);active++;peak=Math.max(peak,active);await new Promise(r=>setTimeout(r,20));active--;seen.delete(p.source_id);return answer(p);}});
 for(let i=0;i<8;i++)f.s.ingest(source('p'+i));const text=Array.from({length:420},(_,i)=>`Фрагмент ${String(i).padStart(6,'0')}: сведения проекта и уникальное окно проверки.
`).join('');f.s.ingest(source('long',text));
 const r=await f.w.run('scheduled');assert.ok(peak>1&&peak<=PARALLEL_LANES,'peak '+peak);assert.deepEqual(dup,[]);assert.equal(r.errors,0);assert.ok(r.units>=9);f.s.close();});
test('a request with no response keeps retrying across outages and goes to manual review only after more than 12 failures',async()=>{let time=Date.now(),n=0;const f=fixture({clock:()=>time,reply:()=>{n++;throw Error('network down');}});const a=f.s.ingest(source('net'));
 for(let i=0;i<6;i++){await f.w.run('scheduled');time+=3601000;}assert.equal(n,13);assert.equal(f.w.status().counts['needs-review'],1);f.s.close();});
test('stored drafts recover items that the old exact-only validator omitted, without a model call',async()=>{const text='Сначала обсудили базу. Это вызов той самой функции `User`, только **особым** способом.';
 const f=fixture({reply:p=>{const u=p.units[0];return {disposition:'card',title:'Карточка',questions:['Что?'],keywords:['функция'],uncertainties:[],items:[{kind:'user_goal',text:'Первый пункт',evidence:[{unit_id:u.id,role:'user',quote:'Сначала обсудили базу.'}]},{kind:'user_goal',text:'Второй пункт',evidence:[{unit_id:u.id,role:'user',quote:'вызов той самой функции User, только особым способом.'}]}]};}});
 const a=f.s.ingest(source('md',text));await f.w.run();const rev=f.s.db.prepare('SELECT revision FROM sources WHERE id=?').get(a.id).revision;
 const row=f.s.db.prepare("SELECT payload FROM cards WHERE source_id=? AND revision=? AND card_key='full'").get(a.id,rev),card=JSON.parse(row.payload);assert.equal(card.items.length,2);assert.equal(card.items[1].evidence[0].located,'markdown-insensitive');
 const shrunk={...card,items:[card.items[0]],validation:{status:'verified-with-omissions',rejected_items:1,errors:[]}};f.s.attachCards(a.id,rev,[{key:'full',payload:shrunk,reviewed_at:new Date().toISOString()}],card.sha256);f.s.db.prepare("UPDATE processing_attempts SET status='complete-with-omissions' WHERE source_id=?").run(a.id);
 const calls=f.calls(),r=f.w.recoverOmissions();assert.deepEqual(r,{recovered:1,items:1});assert.equal(f.calls(),calls);
 const after=JSON.parse(f.s.db.prepare("SELECT payload FROM cards WHERE source_id=? AND revision=? AND card_key='full'").get(a.id,rev).payload);assert.equal(after.items.length,2);assert.equal(f.s.detail(a.id).body,text);assert.deepEqual(f.w.recoverOmissions(),{recovered:0,items:0});f.s.close();});
test('item-less answers become empty reviews without generated terms; empty title is accepted',async()=>{let n=0;const f=fixture({reply:p=>{n++;return n===1?{disposition:'card',title:'Личная переписка',questions:['Что?'],keywords:['термин'],uncertainties:[],items:[]}:{disposition:'no-useful-content',title:'',questions:[],keywords:[],uncertainties:[],items:[]};}});
 const a=f.s.ingest(source('e1','Короткий текст без полезных фактов для карточки.'));const b=f.s.ingest(source('e2','Ещё один короткий текст без полезных сведений.'));await f.w.run();
 assert.equal(f.w.status().counts['no-content'],2);assert.equal(f.s.db.prepare('SELECT count(*) n FROM card_terms').get().n,0);assert.equal(f.w.status().counts['needs-review']||0,0);f.s.close();});
test('stored empty first draft held by the old format rule is recovered at startup; empty after a citation failure stays held',async()=>{let n=0;const f=fixture({reply:p=>{n++;const r=answer(p);if(n===1)r.items[0].evidence[0].quote='Выдуманная цитата отсутствует';return r;}});
 const a=f.s.ingest(source('held'));await f.w.run();assert.equal(f.w.status().counts['needs-review'],1);
 const b=f.s.ingest(source('fmt','Источник, где Luna вернула пустой обзор с терминами.'));const id=f.s.db.prepare("SELECT revision FROM sources WHERE id='chatgpt:fmt'").get().revision;
 f.w.retry;const snap=(await import('./card-packets.mjs')).freezeSource(f.s.db.prepare("SELECT * FROM sources WHERE id='chatgpt:fmt'").get(),f.s.db.prepare("SELECT * FROM versions WHERE source_id='chatgpt:fmt'").get());
 f.s.db.prepare('INSERT INTO processing_snapshots VALUES(?,?,?)').run('chatgpt:fmt',id,JSON.stringify(snap));f.s.db.prepare("INSERT INTO processing_attempts VALUES('att-fmt','run-x','chatgpt:fmt',?,'full','invalid-output',NULL,'Пустой обзор не может добавлять поисковые термины','2026-11-17T23:00:00.000Z','2026-11-17T23:00:01.000Z')").run(id);
 f.s.db.prepare("INSERT INTO processing_drafts VALUES('att-fmt',?,'2026-11-17T23:00:01.000Z')").run(JSON.stringify({disposition:'card',title:'Тема',questions:['Q?'],keywords:['k'],uncertainties:[],items:[]}));f.s.db.prepare("UPDATE processing_queue SET status='needs-review' WHERE source_id='chatgpt:fmt'").run();
 assert.equal(f.w.recoverEmptyDrafts(),1);assert.equal(f.s.db.prepare("SELECT status FROM processing_queue WHERE source_id='chatgpt:a' OR source_id='chatgpt:held'").get().status,'needs-review');assert.equal(f.s.db.prepare("SELECT status FROM processing_queue WHERE source_id='chatgpt:fmt'").get().status,'no-content');assert.equal(f.w.recoverEmptyDrafts(),0);f.s.close();});
test('a 402 from the provider pauses the worker without marking sources for review or burning retries',async()=>{let time=Date.now(),n=0;const f=fixture({clock:()=>time});f.p.remote=async()=>{n++;throw Error('Провайдер отклонил запрос (402)');};for(const id of ['a','b','c'])f.s.ingest(source(id));
 const r=await f.w.run('scheduled');assert.ok(n>=1&&n<=4,'in-flight lanes only: '+n);const sent=n;assert.equal(f.w.status().counts['needs-review']||0,0);assert.equal(f.w.status().counts.waiting,3);assert.match(f.w.status().blocked_reason,/402/);
 assert.equal((await f.w.run('scheduled')).blocked,true);assert.equal(n,sent);time+=1800001;assert.equal(f.w.status().blocked_reason,null);f.s.close();});
test('Luna packets carry only user/assistant turns with compact headers; tool output stays searchable in the database',async()=>{const sent=[];const f=fixture({reply:p=>{sent.push(p);return answer(p);}});
 const msgs=[{id:'m1',role:'user',text:'Найди свежие новости про Vue 4 и кратко перескажи.'},{id:'t1',role:'tool',text:'Результаты веб-поиска: уникальныйтермин '+'длинный выдача '.repeat(300)},{id:'m2',role:'assistant',text:'Главное: вышла бета Vue 4 с новым компилятором.'},{id:'s1',role:'system',text:'системная служебная строка'}],a=f.s.ingest({provider:'chatgpt',external_id:'tools',title:'Поиск в сети',body:msgs.map(m=>m.text).join('\n\n'),messages:msgs});
 await f.w.run();const p=sent[0];assert.ok(!p.text.includes('уникальныйтермин'));assert.ok(!p.text.includes('системная служебная'));assert.match(p.text,/^\[u0 user\]\n/);assert.ok(p.text.includes('[u1 assistant]'));
 assert.deepEqual(Object.keys(p.units[0]).sort(),['id','role']);assert.equal(f.s.search('уникальныйтермин').total,1);assert.ok(f.s.detail(a.id).body.includes('уникальныйтермин'));
 const card=JSON.parse(f.s.db.prepare("SELECT payload FROM cards WHERE source_id=?").get(a.id).payload);assert.equal(card.items[0].evidence[0].message_id,'m1');f.s.close();});
test('raw notes get cards; only generated wiki notes and AGENTS.md are excluded',async()=>{const f=fixture();const note=(rel,kind='note')=>f.s.ingest({provider:'obsidian',account:'personal',external_id:rel,kind,title:rel,messages:[{id:'note',role:'note',text:'Клиент согласился на пилот при условии скидки.'}],body:'Клиент согласился на пилот при условии скидки.',source_path:rel,coverage:{saved_text:true},metadata:{}});
 const raw=note('notes/meetings/T1.md'),health=note('notes/personal/H1.md'),wiki=note('notes/generated/topic.md','wiki'),rules=note('notes/AGENTS.md');
 for(const d of [raw,health,wiki,rules])f.w.enqueue(d.id,{reason:'test'});await f.w.run('manual',{maxUnits:10});
 const st=id=>f.s.db.prepare('SELECT status FROM processing_queue WHERE source_id=?').get(id).status;
 assert.equal(st(raw.id),'complete');assert.equal(st(health.id),'complete');assert.equal(st(wiki.id),'excluded');assert.equal(st(rules.id),'excluded');f.s.close();});
test('lock of a dead process is released at once; interrupted unit returns to the queue, third interruption needs review',()=>{const s=new BrainStore(':memory:');const f=fixture({store:s});const d=s.ingest(source('cut'));f.w.enqueue(d.id,{reason:'test'});
 const crash=()=>{s.db.prepare("UPDATE processing_lock SET owner='4000000:dead',expires=? WHERE id='single'").run(Date.now()+900000);s.db.prepare("UPDATE processing_queue SET status='processing' WHERE source_id=?").run(d.id);s.db.prepare("INSERT INTO processing_attempts(id,run_id,source_id,revision,unit_key,status,started_at) VALUES(?,?,?,?,?,?,?)").run(Math.random().toString(36),'r',d.id,d.revision,'full','processing',new Date().toISOString());};
 const st=()=>s.db.prepare('SELECT status FROM processing_queue WHERE source_id=?').get(d.id).status;
 crash();f.w.recover();assert.equal(st(),'waiting');assert.equal(s.db.prepare("SELECT expires FROM processing_lock").get().expires,0);
 crash();f.w.recover();assert.equal(st(),'waiting');crash();f.w.recover();assert.equal(st(),'waiting');crash();f.w.recover();assert.equal(st(),'needs-review');
 s.db.prepare("UPDATE processing_lock SET owner=?,expires=? WHERE id='single'").run(process.pid+':alive',Date.now()+900000);s.db.prepare("UPDATE processing_queue SET status='processing' WHERE source_id=?").run(d.id);f.w.recover();assert.equal(st(),'processing');s.close();});
test('a pass interrupted before any unit completed does not trigger the one-hour error back-off',()=>{let t=Date.parse('2026-11-18T10:00:00Z');const f=fixture({clock:()=>t});f.s.db.prepare("INSERT INTO processing_runs(id,trigger,status,started_at,finished_at,units) VALUES('r1','scheduled','interrupted',?,?,0)").run('2026-11-18T09:59:00.000Z','2026-11-18T10:00:00.000Z');
 f.s.db.prepare("INSERT INTO processing_attempts(id,run_id,source_id,revision,unit_key,status,started_at) VALUES('a1','r1','x','y','full','interrupted','2026-11-18T09:59:01.000Z')").run();f.s.db.prepare("UPDATE processing_runs SET units=1 WHERE id='r1'").run();
 assert.equal(f.w.nextRunAt(),new Date(t).toISOString());f.s.close();});
test('a 429 from the provider pauses all lanes for a minute without counting a failed attempt',async()=>{let time=Date.now(),limited=true;const f=fixture({clock:()=>time});const real=f.p.fetch;f.p.fetch=async(u,o)=>limited?new Response('{}',{status:429}):real(u,o);const a=f.s.ingest(source('rl'));
 const r=await f.w.run('scheduled');assert.equal(r.units>=1,true);assert.match(f.w.status().blocked_reason,/частоту/);assert.equal(f.s.db.prepare('SELECT status FROM processing_queue WHERE source_id=?').get(a.id).status,'waiting');
 time+=61000;limited=false;await f.w.run('scheduled');assert.equal(f.s.db.prepare('SELECT status FROM processing_queue WHERE source_id=?').get(a.id).status,'complete');f.s.close();});
test('model pool: a throttled Luna pauses alone, Claude lanes finish the queue and every card names its author',async()=>{const f=fixture();f.p.save({extra_models:['claude-sonnet-5-5']});const real=f.p.fetch,seen=[];
 f.p.fetch=async(u,o)=>{const b=JSON.parse(o.body);seen.push({model:b.model,reasoning:b.reasoning});return b.model==='gpt-6-luna'?new Response('{}',{status:429}):real(u,o);};
 const ids=[];for(let i=0;i<5;i++)ids.push(f.s.ingest(source('pool'+i)).id);const r=await f.w.run('scheduled');
 for(const id of ids){assert.equal(f.s.db.prepare('SELECT status FROM processing_queue WHERE source_id=?').get(id).status,'complete');const c=JSON.parse(f.s.db.prepare("SELECT payload FROM cards WHERE source_id=? AND card_key='full'").get(id).payload);assert.equal(c.reviewer,'claude-sonnet-5-5');}
 assert.equal(f.w.status().blocked_reason,null);assert.deepEqual(f.w.status().models,['gpt-6-luna','claude-sonnet-5-5']);
 assert.ok(seen.some(s=>s.model==='claude-sonnet-5-5'&&s.reasoning===undefined));assert.equal(f.s.db.prepare("SELECT count(*) n FROM model_usage WHERE model='claude-sonnet-5-5'").get().n,5);
 assert.throws(()=>f.p.save({extra_models:['m1','m2','m3','m4']}),/дополнительные модели/);f.s.close();});
test('a key-queue 429 (queue_full) only delays that lane: no model pause, no failed attempt, the queue completes',async()=>{const f=fixture();const w=new CardWorker(f.s,f.p,{queueBackoffMs:0});const real=f.p.fetch;let rejected=0;
 f.p.fetch=async(u,o)=>rejected<3?(rejected++,new Response(JSON.stringify({error:{reason_code:'queue_full',scope:{type:'api_key'}}}),{status:429})):real(u,o);
 const ids=[0,1,2].map(i=>f.s.ingest(source('qf'+i)).id);await w.run('scheduled');
 for(const id of ids)assert.equal(f.s.db.prepare('SELECT status FROM processing_queue WHERE source_id=?').get(id).status,'complete');
 assert.equal(rejected,3);assert.equal(w.status().blocked_reason,null);assert.deepEqual(w.modelHolds,{});f.s.close();});
test('speed settings: lanes cap concurrency, an hourly limit stops the pass and delays the next one, estimate counts remaining requests',async()=>{let active=0,peak=0;const f=fixture({reply:async p=>{active++;peak=Math.max(peak,active);await new Promise(r=>setTimeout(r,15));active--;return answer(p);}});
 assert.throws(()=>f.w.configure({lanes:0}),/Потоков/);assert.throws(()=>f.w.configure({lanes:PARALLEL_LANES+1}),/Потоков/);assert.throws(()=>f.w.configure({hourly_limit:-1}),/Лимит/);
 for(let i=0;i<6;i++)f.s.ingest(source('sp'+i));const before=f.w.status();assert.equal(before.estimate.units,6);assert.equal(before.settings.lanes,PARALLEL_LANES);
 f.w.configure({lanes:2,hourly_limit:4});assert.deepEqual(f.w.status().settings,{lanes:2,hourly_limit:4});
 const r=await f.w.run('scheduled');assert.ok(peak<=2,'peak '+peak);assert.ok(r.units>=4&&r.units<=5,'units '+r.units);assert.ok(f.w.status().hour_cap_until);assert.ok(Date.parse(f.w.nextRunAt())>Date.now()+3000000);
 f.w.configure({hourly_limit:0});assert.equal(f.w.status().hour_cap_until,null);const r2=await f.w.run('scheduled');assert.equal(r.units+r2.units,6);assert.equal(f.w.status().estimate.units,0);f.s.close();});
test('queue: a switched-off source holds its records and is reported; records of an unclaimed account still run; a failed unit gets the second-opinion model',async()=>{
 const f=fixture();f.s.db.exec('CREATE TABLE source_connectors(id TEXT PRIMARY KEY,provider TEXT,enabled INTEGER,config TEXT,name TEXT)');
 f.s.db.prepare('INSERT INTO source_connectors VALUES(?,?,?,?,?)').run('chatgpt','chatgpt',1,'{"account":"secondbrain-windows"}','ChatGPT');
 f.s.db.prepare('INSERT INTO source_connectors VALUES(?,?,?,?,?)').run('email-yandex','email',0,'{"account":"me@yandex.ru"}','Яндекс Почта');
 const old=f.s.ingest(source('legacy')),mail=f.s.ingest({provider:'email',account:'me@yandex.ru',external_id:'m1',title:'Письмо',body:'Счёт на оплату.',messages:[{id:'e1',role:'email',text:'Счёт на оплату.'}]});
 assert.equal(f.w.enabled(f.s.db.prepare('SELECT * FROM sources WHERE id=?').get(old.id)),true);
 assert.deepEqual(f.w.status().held,[{name:'Яндекс Почта',count:1}]);
 await f.w.run('scheduled');assert.equal(f.s.db.prepare('SELECT status FROM processing_queue WHERE source_id=?').get(old.id).status,'complete');assert.equal(f.s.db.prepare('SELECT status FROM processing_queue WHERE source_id=?').get(mail.id).status,'waiting');
 // second opinion
 f.p.save({extra_models:['claude-sonnet-5-5']});const models=[];const real=f.p.fetch;let fail=true;
 f.p.fetch=async(u,o)=>{const b=JSON.parse(o.body);models.push(b.model);if(fail){fail=false;const packet=JSON.parse(b.input[1].content[0].text),v=answer(packet);v.items[0].evidence[0].quote='Такой цитаты в источнике нет совсем';return new Response(JSON.stringify({status:'completed',usage:{input_tokens:1,output_tokens:1},output:[{type:'message',content:[{type:'output_text',text:JSON.stringify(v)}]}]}));}return real(u,o);};
 const d=f.s.ingest(source('second'));await f.w.run('manual',{sourceId:d.id,maxUnits:1});assert.equal(f.s.db.prepare('SELECT status FROM processing_queue WHERE source_id=?').get(d.id).status,'waiting');
await f.w.run('manual',{sourceId:d.id,maxUnits:1});
 assert.deepEqual(models,['gpt-6-luna','claude-sonnet-5-5']);assert.equal(f.s.db.prepare('SELECT status FROM processing_queue WHERE source_id=?').get(d.id).status,'complete');f.s.close();});
test('an explicit requeue lifts the one-hour error back-off',async()=>{let time=Date.now();const f=fixture({clock:()=>time,reply:p=>{const r=answer(p);r.items[0].evidence[0].quote='Выдуманная цитата отсутствует';return r;}});
 const a=f.s.ingest(source('kick'));assert.equal((await f.w.run('scheduled')).errors,1);f.s.ingest(source('kick2'));assert.equal((await f.w.run('scheduled')).busy,true);
 await new Promise(r=>setTimeout(r,5));f.w.retryAll();assert.ok(Date.parse(f.w.nextRunAt())<=time+1000);f.s.close();});
test('after an all-error pass the scheduler waits 30 minutes, not an hour',async()=>{let time=Date.now();const f=fixture({clock:()=>time,reply:p=>{const r=answer(p);r.items[0].evidence[0].quote='Выдуманная цитата отсутствует';return r;}});
 f.s.ingest(source('half'));assert.equal((await f.w.run('scheduled')).errors,1);f.s.ingest(source('half2'));
 time+=29*60000;assert.equal((await f.w.run('scheduled')).busy,true);time+=2*60000;assert.equal((await f.w.run('scheduled')).units,1);f.s.close();});
test('a first citation failure is retried automatically by the second-opinion model; a second failure goes to manual review',async()=>{const f=fixture();f.p.save({extra_models:['claude-sonnet-5-5']});const real=f.p.fetch,models=[];let bad=2;
 f.p.fetch=async(u,o)=>{const b=JSON.parse(o.body);models.push(b.model);if(bad-->0){const v=answer(JSON.parse(b.input[1].content[0].text));v.items[0].evidence[0].quote='Такой цитаты в источнике нет совсем';return new Response(JSON.stringify({status:'completed',usage:{input_tokens:1,output_tokens:1},output:[{type:'message',content:[{type:'output_text',text:JSON.stringify(v)}]}]}));}return real(u,o);};
 const d=f.s.ingest(source('auto'));const st=()=>f.s.db.prepare('SELECT status FROM processing_queue WHERE source_id=?').get(d.id).status;
 await f.w.run('manual',{sourceId:d.id,maxUnits:1});assert.equal(st(),'waiting');await f.w.run('manual',{sourceId:d.id,maxUnits:1});assert.equal(st(),'needs-review');assert.deepEqual(models,['gpt-6-luna','claude-sonnet-5-5']);
 bad=0;f.w.retryAll();await f.w.run('manual',{sourceId:d.id,maxUnits:1});assert.equal(st(),'complete');f.s.close();});
test('provider outage keeps the record queued, pauses 15 minutes after repeated failures, then resumes by itself',async()=>{let down=true,t=Date.now();const f=fixture({clock:()=>t,reply:p=>{if(down)throw Error('connect failed');return answer(p);}});const a=f.s.ingest(source('net'));
 await f.w.run();await f.w.run();const st=f.w.status();assert.equal(st.counts['needs-review']||0,0);assert.equal(st.counts.waiting,1);assert.match(st.blocked_reason||'',/недоступен по сети/);
 assert.equal((await f.w.run()).blocked,true);t+=16*60000;down=false;const r=await f.w.run();assert.equal(r.changed_cards,1);assert.ok(f.s.detail(a.id).card);f.s.close();});

test('fact-only card survives the worker without promoting generated search terms',async t=>{
 const {discoverFacts}=await import('./lib/fact-extraction.mjs');
 const f=fixture({reply:p=>{
  const r=answer(p),q=r.items[0].evidence[0];
  return {...r,items:[],facts:[{kind:'assert',subject:'Vega',field:'palette',value:'Amber',unit_id:q.unit_id,quote:q.quote}]};
 }});
 t.after(()=>f.s.close());
 const {id}=f.s.ingest(source('palette','Vega uses Amber.'));
 await f.w.run();
 const card=f.s.detail(id).card;
 assert.equal(card?.empty_review,false);
 assert.deepEqual(card.items,[]);
 assert.deepEqual(card.keywords,[]);
 assert.deepEqual(card.questions,[]);
 assert.equal(discoverFacts(f.s,f.s.search('Vega')).candidates[0].value,'Amber');
 assert.equal(f.w.status().counts.complete,1);
 assert.equal(f.calls(),1);
});
