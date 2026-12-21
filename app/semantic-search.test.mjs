import {mkdtempSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {localEncoder,vector} from './lib/semantic-encoder.mjs';
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {BrainStore} from './store.mjs';
import {RecordViews} from './record-view.mjs';
import {SemanticIndex,prepareSearch} from './lib/semantic-index.mjs';
import {dialogueEvidence} from './lib/dialogue-evidence.mjs';
import {changeRecords} from './record-deletion.mjs';

const encode=t=>{
 const v=new Float32Array(384);
 v[/bicycle|велосипед|транспорт/i.test(t)?0:/coffee|кофе/i.test(t)?1:2]=1;
 return v;
};
function setup(t){
 const store=new BrainStore(':memory:');
 const encoder={async encode(texts){return texts.map(encode);},close(){}};
 const index=new SemanticIndex(store,encoder);
 t.after(()=>{index.close();store.close();});
 const add=(id,body,overrides={})=>store.ingest({provider:'demo',external_id:id,title:'',body,source_date:'2025-01-01',
  messages:[{role:'user',text:body,id:'first'}],...overrides});
 const run=async(query,options={})=>store.search(query,await prepareSearch(index,query,{mode:'hybrid',...options}));
 const build=async()=>{while(await index.batch()){}};
 return {store,index,encoder,add,build,run};
}

test('hybrid and semantic modes use local vectors and preserve literal constraints',async t=>{
 const {store,add,build,index,run}=setup(t);
 const bike=add('bike','Починили велосипед'),other=add('other','Купили кофе');
 assert.equal((await run('bicycle')).semantic_status,'building');
 await build();
 assert.equal(index.status().indexed,2);
 assert.equal(store.search('bicycle',{mode:'question'}).total,0);
 const semantic=await run('bicycle',{mode:'semantic'});
 assert.equal(semantic.results[0].id,bike.id);
 assert.equal(semantic.search_mode,'local-semantic');
 assert.equal(semantic.results[0].match_type,'semantic');
 assert.equal((await run('bicycle')).results[0].id,bike.id);
 assert.equal((await run('"bicycle"')).total,0);
 assert.equal((await run('bicycle || кофе')).results[0].id,other.id);
 assert.equal((await run('кофе')).results[0].score,2);
 assert.equal((await run('bicycle',{allowed_ids:new Set([other.id])})).total,0);
 assert.equal((await run('bicycle',{provider:'email'})).total,0);
 assert.equal((await run('bicycle',{since:'2026-01-01'})).total,0);
 const opts=await prepareSearch(index,'bicycle',{mode:'hybrid',q:'bicycle'});
 const page=new RecordViews(store).records(opts);
 assert.equal(page.results[0].id,bike.id);
 assert.equal(page.results[0].match_offset,0);
 assert.equal(page.local_embeddings,1);
 const disabled=await prepareSearch(null,'кофе',{mode:'hybrid'});
 assert.equal(store.search('кофе',disabled).semantic_status,'unavailable');
 assert.equal(store.search('кофе',disabled).results[0].id,other.id);
});
test('filters and mail policy apply before nearest-neighbor cutoff',async t=>{
 const {store,add,build,run}=setup(t);
 for(let i=0;i<30;i++)add('a'+i,'велосипед');
 const target=add('z','велосипед',{source_path:'notes/a.md'});
 const code=add('code','велосипед',{provider:'email',kind:'email'});
 store.db.prepare("insert into mail_categories values(?, 'code', 'one-time', '2025-02-01')").run(code.id);
 await build();
 assert.equal((await run('bicycle',{mode:'semantic'})).total,20);
 assert.equal((await run('bicycle',{folder:'notes/'})).results[0].id,target.id);
 assert.equal((await run('bicycle',{provider:'email'})).total,0);
 assert.equal((await run('bicycle',{allowed_ids:new Set([target.id])})).results[0].id,target.id);
});
test('new revisions and deletions invalidate vectors, including edits during CPU inference',async t=>{
 const {store,add,build,index,run,encoder}=setup(t);
 const old=add('a','велосипед');
 const encodeBatch=encoder.encode;
 encoder.encode=async texts=>{add('a','кофе');return encodeBatch(texts);};
 await index.batch();
 assert.equal(index.status().indexed,0);
 encoder.encode=encodeBatch;
 await build();
 assert.equal((await run('bicycle')).total,0);
 assert.equal((await run('coffee')).results[0].id,old.id);
 assert.throws(()=>store.transaction(()=>{add('a','велосипед');throw Error('abort');}),/abort/);
 assert.equal(index.status().indexed,1);
 const current=store.detail(old.id);
 changeRecords(store,{forget:[current]});
 assert.equal(index.status().indexed,0);
 assert.equal((await run('coffee')).total,0);
});
test('invisible chat roles never enter the vector input and long document endings are searchable',async t=>{
 const {store,add,build,run,index}=setup(t);
 add('tools','велосипед',{messages:[{role:'tool',id:'hidden',text:'велосипед'}]});
 const late=add('late','Начало. '.repeat(400)+'велосипед');
 await build();
 assert.equal(index.status().indexed,1);
 const hits=(await run('bicycle')).results;
 assert.equal(hits.length,1);assert.equal(hits[0].id,late.id);
 assert.equal(hits[0].semantic.window,'tail');
 const evidence=dialogueEvidence(store,'bicycle',hits).get(late.id);
 assert.match(evidence[0].quote,/велосипед/);
});
test('weak similarities can only rerank lexical candidates, encoder errors degrade to question mode',async t=>{
 const {add,build,index,run,encoder}=setup(t);
 add('x','кофе');
 await build();
 assert.equal((await run('bicycle')).total,0);
 assert.equal((await run('bicycle',{mode:'semantic'})).total,0);
 encoder.encode=async()=>{throw Error('offline');};
 const hit=await run('кофе');
 assert.equal(hit.semantic_status,'unavailable');
 assert.equal(hit.local_embeddings,0);
 assert.equal(hit.results[0].id,'demo:x');
 assert.equal((await run('"кофе"')).semantic_status,'literal');
 assert.equal(index.status().indexed,1);
});
test('external edits, restart and deletion keep current revisions only and leave main schema unchanged',async t=>{
 const file=join(mkdtempSync(join(tmpdir(),'brain-index-')),'db.sqlite');
 const store=new BrainStore(file),writer=new BrainStore(file);
 const row=body=>({provider:'demo',external_id:'1',title:'',body,messages:[{role:'user',text:body,id:'1'}]});
 const make=()=>new SemanticIndex(store,{async encode(texts){return texts.map(encode);},close(){}});
 let index=make();
 t.after(()=>{index.close();store.close();writer.close();});
 const lookup=async q=>store.search(q,await prepareSearch(index,q,{mode:'semantic'}));
 const build=async()=>{while(await index.batch()){}};
 await build();
 writer.ingest(row('велосипед'));
 await build();
 assert.equal((await lookup('bicycle')).total,1);
 writer.ingest(row('кофе'));
 assert.equal((await lookup('bicycle')).total,0);
 await build();
 assert.equal((await lookup('coffee')).total,1);
 index.close();index=make();
 assert.equal(index.status().processed,0);
 await build();
 assert.equal((await lookup('coffee')).total,1);
 changeRecords(writer,{forget:[writer.detail('demo:1')]});
 assert.equal((await lookup('coffee')).total,0);
 await build();
 assert.equal(index.status().processed,0);
 assert.equal(store.db.prepare("SELECT count(*) n FROM main.sqlite_master WHERE name LIKE 'semantic_%'").get().n,0);
 assert.equal(store.db.prepare('PRAGMA integrity_check').get().integrity_check,'ok');
});
test('missing Python and malformed model output never become valid embeddings',async()=>{
 const encoder=localEncoder('.',join(tmpdir(),'secondbrain-nonexistent-python'));
 try{await assert.rejects(encoder.encode(['demo']),/unavailable|not ready/);}
 finally{encoder.close();}
 assert.throws(()=>vector(Buffer.alloc(2)),/length/);
 assert.throws(()=>vector(Buffer.alloc(384*4)),/norm/);
});
