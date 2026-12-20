import {test} from 'node:test';import assert from 'node:assert/strict';import {syncAccount,joinChatPages} from './cloud-collector/sync.mjs';
const id='12345678-1234-1234-1234-123456789abc',message=(id,text)=>({id,author:{role:'user'},content:{parts:[text]}}),main={conversation_id:id,messages:[message('new','Новое сообщение')],page_info:{has_previous_page:true,start_cursor:'cursor1'},update_time:1794800000};
function fixture(){const calls=[],saved=[];let checkpoint={};const get=async p=>{calls.push(p);if(p.startsWith('/backend-api/gizmos/snorlax/sidebar'))return {items:[],cursor:null};if(p.startsWith('/backend-api/conversations?')){const u=new URL(p,'http://local');return {items:!u.searchParams.get('conversation_origin')&&u.searchParams.get('is_archived')==='false'?[{id,update_time:'2026-11-16T12:00:00Z'}]:[],total:!u.searchParams.get('conversation_origin')&&u.searchParams.get('is_archived')==='false'?1:0};}if(p.includes('/messages?before=cursor1'))return {messages:[message('older','Старое сообщение')],page_info:{has_previous_page:true,start_cursor:'cursor2'}};if(p.includes('/messages?before=cursor2'))return {messages:[message('oldest','Первое сообщение')],page_info:{has_previous_page:false}};return structuredClone(main);};const ingest=async r=>{saved.push(r);return r.page_info.has_previous_page?{pending:1,imported:0}:{pending:0,imported:1,changed:1};};return {calls,saved,get,ingest,save:cp=>checkpoint=structuredClone(cp),cp:()=>checkpoint};}
test('direct account fetch covers standard/tpp/archive lanes and all older message pages',async()=>{const f=fixture(),r=await syncAccount({provider:'chatgpt',get:f.get,ingest:f.ingest,save:f.save});assert.equal(r.captured,1);assert.equal(f.saved[0].messages.length,3);assert.equal(f.saved[0].messages[0].id,'oldest');assert.equal(f.saved[0].page_info.has_previous_page,false);assert.equal(f.calls.filter(p=>p.startsWith('/backend-api/conversations?')).length,4);});
test('large chat checkpoints and canonical partial packet resume without losing earlier pages',async()=>{const f=fixture(),first=await syncAccount({provider:'chatgpt',get:f.get,ingest:f.ingest,save:f.save,maxRequests:6});assert.equal(first.partial,1);assert.equal(f.saved[0].messages.length,2);assert.equal(f.saved[0].page_info.has_previous_page,true);const callsBefore=f.calls.length,r=await syncAccount({provider:'chatgpt',get:f.get,ingest:f.ingest,save:f.save,checkpoint:f.cp()});assert.equal(r.captured,1);assert.equal(f.saved.at(-1).messages.length,3);assert.ok(!f.calls.slice(callsBefore).some(p=>p.includes('/messages?before=cursor1')));});
test('changed overlapping messages reject a mixed source version',()=>{assert.throws(()=>joinChatPages(main,[{messages:[message('new','Изменённая версия')]}]),/changed/);});
test('disabled account stops before data requests or ingestion; unchanged source skips detail fetch',async()=>{const f=fixture();await assert.rejects(syncAccount({provider:'chatgpt',get:f.get,ingest:f.ingest,isEnabled:async()=>false}),/disabled/);assert.equal(f.calls.length,0);const r=await syncAccount({provider:'chatgpt',get:f.get,ingest:f.ingest,known:[{id,updated:'2026-11-16T12:00:00Z',partial:false}]});assert.equal(r.captured,0);assert.equal(f.calls.length,5);});
test('nonadvancing catalog cannot be reported as a complete scan',async()=>{await assert.rejects(syncAccount({provider:'chatgpt',get:async()=>({items:[],total:10}),ingest:async()=>{throw Error('must not ingest');}}),/pagination/);});
test('a forgotten chat is skipped in the catalog and in a concurrent final receipt',async()=>{
 const f=fixture(),checkpoint={pending:[{id,updated:'2026-11-16T12:00:00Z'}],progress:{[id]:{}}};
 const excluded=await syncAccount({provider:'chatgpt',get:f.get,ingest:f.ingest,known:[{id,excluded:true}],checkpoint});
 assert.equal(excluded.remaining,0);assert.equal(f.saved.length,0);assert.equal(checkpoint.progress[id],undefined);
 const forgotten=await syncAccount({provider:'chatgpt',get:f.get,ingest:async()=>({pending:0,imported:0,results:[{skipped:'forgotten-record'}]})});
 assert.equal(forgotten.remaining,0);assert.equal(forgotten.captured,0);
});
test('Claude scans readable organizations and archived lists independently',async()=>{
 const org1='aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa',org2='bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb',calls=[],saved=[];
 const r=await syncAccount({provider:'claude',get:async p=>{calls.push(p);if(p==='/api/organizations')return [{uuid:org1,capabilities:['chat']},{uuid:org2,capabilities:['chat']}];if(p.includes('chat_conversations_v2'))return {data:p.includes(org2)&&p.includes('archived=true')?[{uuid:id,updated_at:'2026-11-16T12:00:00Z'}]:[],has_more:false};return {uuid:id,chat_messages:[]};},ingest:async raw=>{saved.push(raw);return {imported:1,changed:1};}});
 assert.equal(r.captured,1);assert.ok(calls.some(p=>p.includes(`/organizations/${org2}/chat_conversations/${id}`)));assert.equal(calls.filter(p=>p.includes('chat_conversations_v2')).length,4);assert.equal(r.catalog_scan_complete,true);
});
test('backfill also checks newest catalog page, and quiet time defers an actively changing chat',async()=>{
 const f=fixture(),cp={offsets:{main:20},pending:[],progress:{}};await syncAccount({provider:'chatgpt',get:f.get,ingest:f.ingest,checkpoint:cp});assert.ok(f.calls.some(p=>new URL(p,'http://x').searchParams.get('offset')==='0'));assert.ok(f.calls.some(p=>new URL(p,'http://x').searchParams.get('offset')==='20'));
 const recent=fixture();await syncAccount({provider:'chatgpt',get:async p=>{const v=await recent.get(p);if(v.items?.length)v.items[0].update_time=new Date().toISOString();return v;},ingest:recent.ingest});assert.equal(recent.saved.length,0);
});
test('ChatGPT project chats missing from the general list are found through each project list',async()=>{
 const pid='g-p-'+'a'.repeat(32),hidden='abcdefab-1234-1234-1234-123456789abc',calls=[],saved=[];
 const get=async p=>{calls.push(p);if(p.startsWith('/backend-api/conversations?'))return {items:[],total:0};
  if(p.startsWith('/backend-api/gizmos/snorlax/sidebar'))return {items:[{gizmo:{gizmo:{id:pid,display:{name:'English '}}},conversations:{items:[],cursor:null}}],cursor:null};
  if(p.startsWith('/backend-api/gizmos/'+pid+'/conversations?cursor=0'))return {items:[{id:hidden,update_time:'2026-11-06T18:08:59Z'}],cursor:'next'};
  if(p.startsWith('/backend-api/gizmos/'+pid+'/conversations?cursor=next'))return {items:[],cursor:null};
  return {...structuredClone(main),conversation_id:hidden,page_info:{has_previous_page:false}};};
 const r=await syncAccount({provider:'chatgpt',get,ingest:async raw=>{saved.push(raw);return {imported:1,changed:1};}});
 assert.equal(r.captured,1);assert.equal(saved[0]._secondbrain_project_name,'English');assert.equal(r.catalog_scan_complete,true);assert.match(r.catalog_coverage,/1 projects/);
 assert.equal(calls.filter(p=>p.includes('/gizmos/'+pid)).length,2);
});
test('a broken project list is reported, not counted as a complete scan',async()=>{
 const r=await syncAccount({provider:'chatgpt',get:async p=>p.startsWith('/backend-api/conversations?')?{items:[],total:0}:{unexpected:true},ingest:async()=>({imported:1})});
 assert.equal(r.catalog_scan_complete,false);assert.equal(r.errors[0].scope,'projects');
});

test('ChatGPT skips a missing queued chat and keeps collecting; a newer revision is tried',async()=>{
 const f=fixture();
 const missingId='aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa';
 let updated='2026-11-17T12:00:00Z',missing=true,detailRequests=0;
 const get=async route=>{
  if(route.includes('/conversations/'+missingId)){
   detailRequests++;
   if(missing)throw Object.assign(Error('Not found'),{status:404,phase:'resource'});
   return {...structuredClone(main),conversation_id:missingId,page_info:{has_previous_page:false}};
  }
  const page=await f.get(route);
  if(route.startsWith('/backend-api/conversations?')&&page.items.length){
   page.items.push({id:missingId,update_time:updated});
   page.total++;
  }
  return page;
 };
 const run=checkpoint=>syncAccount({provider:'chatgpt',get,ingest:f.ingest,checkpoint,
  save:f.save,known:f.saved.map(chat=>({id:chat.conversation_id,updated,partial:false}))});
 const first=await run({});
 assert.equal(first.skipped_not_found,1);
 assert.equal(first.captured,1);
 assert.equal(first.remaining,0);
 assert.equal(f.saved[0].conversation_id,id);
 assert.equal(f.cp().unavailable[missingId].updated,updated);
 assert.equal((await run(f.cp())).skipped_not_found,0);
 assert.equal(detailRequests,1);
 updated='2026-11-18T12:00:00Z';
 missing=false;
 assert.equal((await run(f.cp())).captured,1);
 assert.equal(f.saved.at(-1).conversation_id,missingId);
 assert.equal(f.cp().unavailable[missingId],undefined);
});

test('Claude skips a deleted queued chat (404) and still collects the others; a newer revision is tried',async()=>{
 const org='11111111-1111-4111-8111-111111111111',gone='bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb',ok='cccccccc-cccc-4ccc-8ccc-cccccccccccc';
 let updated='2026-12-07T17:43:35Z',missing=true,reads=0;const saved=[];
 const get=async route=>{
  if(route==='/api/organizations')return [{uuid:org,capabilities:['chat']}];
  if(route.includes('/chat_conversations_v2'))return new URL(route,'http://x').searchParams.get('archived')==='true'?{data:[],has_more:false}:{data:[{uuid:gone,updated_at:updated},{uuid:ok,updated_at:'2026-12-07T10:00:00Z'}],has_more:false};
  if(route.includes('/chat_conversations/'+gone)){reads++;if(missing)throw Object.assign(Error('Ошибка чтения аккаунта (404)'),{status:404,phase:'resource'});return {uuid:gone,chat_messages:[]};}
  if(route.includes('/chat_conversations/'+ok))return {uuid:ok,chat_messages:[]};
  throw Error('unexpected '+route);};
 let cp={};const run=()=>syncAccount({provider:'claude',get,ingest:async raw=>{saved.push(raw.uuid);return {imported:1,changed:1};},checkpoint:cp,save:c=>{cp=c;},quietSeconds:0,known:saved.map(id=>({id,updated:'2026-12-07T10:00:00Z',partial:false}))});
 const first=await run();
 assert.equal(first.skipped_not_found,1);assert.deepEqual(saved,[ok]);assert.equal(first.remaining,0);assert.equal(cp.unavailable[gone].updated,updated);
 assert.equal((await run()).skipped_not_found,0);assert.equal(reads,1);
 updated='2026-12-07T19:00:00Z';missing=false;await run();
 assert.deepEqual(saved,[ok,gone]);assert.equal(cp.unavailable[gone],undefined);
});

test('ChatGPT still reports 404s from the catalog or account session',async()=>{
 const f=fixture();
 for(const [prefix,phase] of [['/backend-api/conversations?','resource'],['/backend-api/conversations/'+id,'session']]){
  const error=Object.assign(Error('Not found'),{status:404,phase});
  const get=route=>route.startsWith(prefix)?Promise.reject(error):f.get(route);
  await assert.rejects(syncAccount({provider:'chatgpt',get,ingest:f.ingest}),e=>e===error);
 }
 assert.equal(f.saved.length,0);
});
test('history pass reads up to five pages per run and is not restarted within a week',async()=>{
 const id=n=>'00000000-0000-4000-8000-'+String(n).padStart(12,'0'),all=Array.from({length:100},(_,i)=>({id:id(i),update_time:'2026-11-01T00:00:00Z'})),calls=[];
 const isMain=p=>{const u=new URL(p,'http://x');return p.startsWith('/backend-api/conversations?')&&!u.searchParams.get('conversation_origin')&&u.searchParams.get('is_archived')==='false';};
 const get=async p=>{calls.push(p);if(p.startsWith('/backend-api/gizmos/snorlax/sidebar'))return {items:[],cursor:null};if(p.startsWith('/backend-api/conversations?')){const off=Number(new URL(p,'http://x').searchParams.get('offset'));return isMain(p)?{items:all.slice(off,off+20),total:all.length}:{items:[],total:0};}throw Error('unexpected '+p);};
 const known=all.map(c=>({id:c.id,updated:c.update_time,partial:false})),cp={offsets:{main:20},pending:[],progress:{}};
 const r=await syncAccount({provider:'chatgpt',get,ingest:async()=>({imported:1}),known,checkpoint:cp});
 assert.deepEqual(calls.filter(isMain).map(p=>new URL(p,'http://x').searchParams.get('offset')),['0','20','40','60','80']);
 assert.equal(cp.offsets.main,0);assert.ok(cp.backfillDone.main);assert.equal(r.catalog_scan_complete,true);
 calls.length=0;const r2=await syncAccount({provider:'chatgpt',get,ingest:async()=>({imported:1}),known,checkpoint:cp});
 assert.deepEqual(calls.filter(isMain).map(p=>new URL(p,'http://x').searchParams.get('offset')),['0']);assert.equal(cp.offsets.main,0);assert.equal(r2.catalog_scan_complete,true);
});
test('a conflicting Dot does not block the next ChatGPT conversation',async()=>{
 const f=fixture(),other='22345678-1234-1234-1234-123456789abc';
 const cp={pending:[{id:other,updated:'2026-11-15T12:00:00Z'}]};
 const get=async p=>{
  const r=await f.get(p);
  if(p.includes(other))r.conversation_id=other;
  return r;
 };
 const r=await syncAccount({provider:'chatgpt',get,checkpoint:cp,ingest:async raw=>raw.conversation_id===id?
  {results:[{skipped:'dot-history-conflict'}],imported:0}:f.ingest(raw)});
 assert.equal(r.errors[0].scope,'dots');assert.equal(r.remaining,0);assert.equal(r.captured,1);
 assert.equal(f.saved[0].conversation_id,other);assert.ok(cp.unavailable[id]);
});
