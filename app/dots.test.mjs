import {test} from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import {BrainStore} from './store.mjs';
import {importPayload} from './formats.mjs';
import {collectDots,importDot} from './connectors/dots.mjs';
import {ConnectorRegistry} from './connectors/registry.mjs';

const account='test',opts={account,name:'Example'};
const one={id:'a',role:'user',text:'Question'},two={id:'b',role:'assistant',text:'Answer'};
const chat={conversation_id:'thread',update_time:1700000000,messages:[one]};
const next={...chat,update_time:1700000010,messages:[one,two]};
const dbFor=t=>{const s=new BrainStore(':memory:');t.after(()=>s.close());return s;};
const count=s=>s.db.prepare('select count(*) n from sources').get().n;
test('preview, replay, append, stale, restart-safe revisions',t=>{
 const s=dbFor(t);
 assert.equal(importDot(s,chat,{...opts,preview:true}),'created');
 assert.equal(count(s),0);
 for(const [data,state] of [[chat,'created'],[chat,'unchanged'],[next,'extended'],[chat,'stale'],[next,'unchanged']])
  assert.equal(importDot(s,data,opts),state);
 assert.equal(count(s),1);
 assert.equal(s.db.prepare('select count(*) n from versions').get().n,2);
 assert.equal(s.db.prepare('select count(*) n from source_fts where body like ?').get('%Answer%').n,1);
});
test('existing chat is labelled in place, normal updates keep label, truncated updates rejected',t=>{
 const s=dbFor(t);
 importPayload(s,chat,{account,provider:'chatgpt'});
 assert.equal(importDot(s,chat,opts),'labelled');
 assert.equal(importPayload(s,next,{account,provider:'chatgpt'}).changed,1);
 const r=importPayload(s,{...chat,update_time:1700000020},{account,provider:'chatgpt'});
 assert.equal(r.results[0].skipped,'dot-history-conflict');
 assert.equal(count(s),1);
 const row=s.db.prepare('select kind,metadata from sources').get();
 assert.equal(row.kind,'dot');assert.equal(JSON.parse(row.metadata).dot_name,'Example');
});
test('conflicts, cut pages, invalid timestamps, incomplete branches',t=>{
 const s=dbFor(t);importDot(s,next,opts);
 for(const patch of [{page_info:{has_previous_page:true}},{page_info:{has_next_page:true}},{messages:[]},{mapping:{}},{update_time:'bad'},{messages:[two,one]},{messages:[one]},{messages:[one,{...one,text:'changed'}]}])
  assert.throws(()=>importDot(s,{...next,...patch},opts));
 assert.equal(count(s),1);
});
test('overlap between IDs blocked, isolated accounts allowed',t=>{
 const s=dbFor(t);importDot(s,chat,opts);
 assert.throws(()=>importDot(s,{...next,conversation_id:'other'},opts),/overlap/);
 assert.equal(importPayload(s,{...next,conversation_id:'other'},{account,provider:'chatgpt'}).results[0].skipped,'dot-history-conflict');
 assert.equal(count(s),1);
 assert.equal(importDot(s,chat,{...opts,account:'two'}),'created');
});
test('forgotten and redacted threads stay protected',t=>{
 const s=dbFor(t);
 s.db.prepare('insert into forgotten_records values(?,?)').run('chatgpt:test:thread','2026');
 s.db.prepare('insert into record_redactions values(?,?)').run('chatgpt:test:other','["secret"]');
 for(const conversation_id of ['thread','other'])assert.equal(importDot(s,{...chat,conversation_id},opts),'protected');
 assert.equal(count(s),0);
});
test('selection, branch, broken sibling, connector disabled and offline cloud',async t=>{
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'brain-dot-'));
 const s=new BrainStore(path.join(dir,'brain.sqlite'));
 t.after(()=>{s.close();fs.rmSync(dir,{recursive:true,force:true});});
 const reg=new ConnectorRegistry(s),c=reg.get('chatgpt');
 const root=path.join(dir,'dots','chatgpt');
 fs.mkdirSync(root,{recursive:true});
 const write=(f,v)=>fs.writeFileSync(path.join(root,f),JSON.stringify(v));
 const threads=[{id:'thread',name:'Example',file:'export.json'},{id:'missing',name:'Bad',file:'bad.json'}];
 write('export.json',[{...chat,current_node:'n',mapping:{n:{message:one},sibling:{message:two}}},{...next,conversation_id:'ignore'}]);
 assert.equal(collectDots(s,c),null);
 write('selection.json',{account:'wrong',threads});
 assert.equal(collectDots(s,c).errors[0].error,'account-mismatch');
 write('selection.json',{account:c.config.account,threads});
 assert.equal(collectDots(s,{...c,enabled:false}),null);
 assert.equal(collectDots(s,c,{preview:true}).changed,1);assert.equal(count(s),0);
 reg.drivers.set('cloud-account',async()=>({collect:async()=>{throw Error('offline');}}));
 const r=await reg.collect('chatgpt');
 assert.equal(r.error,'offline');assert.equal(r.dots.changed,1);assert.equal(r.dots.errors.length,1);
 assert.equal(count(s),1);assert.doesNotMatch(s.db.prepare('select body from source_fts').get().body,/Answer/);
 assert.equal(collectDots(s,c).changed,0);
 write('selection.json',{account:c.config.account,threads:[{...threads[0],file:'../x.json'}]});
 assert.equal(collectDots(s,c).errors[0].error,'invalid-selection');
});
import {appendDot,cursor} from './tools/dot-ingest.mjs';
test('Dot resumes by exact cursor, preserves equal microsecond times and refuses gaps or rewrites',t=>{
 const s=dbFor(t);
 new ConnectorRegistry(s);
 const thread='a'.repeat(32);
 const msg=(n,role='user')=>({id:'Sentinel_'+String(n).padStart(32,'0'),role,time:'2026-01-02T03:04:05.001234+00:00',text:'Исходный текст '+n});
 const first={thread,messages:[msg(1),msg(2,'assistant')]};
 assert.equal(appendDot(s,first,{preview:true}).added,2);
 assert.equal(cursor(s.db,thread).after,null);
 assert.equal(appendDot(s,first).added,2);
 const second={thread,after:msg(2).id,messages:[msg(3)]};
 assert.equal(appendDot(s,second).added,1);
 assert.equal(appendDot(s,second).added,0);
 assert.equal(appendDot(s,first).after,msg(3).id);
 assert.throws(()=>appendDot(s,{...second,after:msg(8).id}),/missing-cursor/);
 assert.throws(()=>appendDot(s,{...second,messages:[msg(4)]}),/history-conflict/);
 assert.throws(()=>appendDot(s,{...second,messages:[msg(4,'system')]}),/bad-message/);
 assert.deepEqual(cursor(s.db,thread).prior,[...first.messages,...second.messages]);
 assert.equal(count(s),1);
});
