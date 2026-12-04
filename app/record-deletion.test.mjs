import assert from 'node:assert/strict';
import {test} from 'node:test';
import {BrainStore} from './store.mjs';
import {importPayload} from './formats.mjs';
import {changeRecords} from './record-deletion.mjs';
import {CardWorker} from './card-worker.mjs';
import {RecordViews} from './record-view.mjs';

const note=(id, text)=>({provider:'claude-code',external_id:id,title:'Test '+id,body:text,messages:[{id:'m',role:'user',text}],source_date:'2026-12-03T10:00:00Z'});

test('deletion removes derived data, preserves shared raw data, and blocks reimport',()=>{
 const s=new BrainStore(':memory:');
 try{
  new CardWorker(s,{});new RecordViews(s);
  const a=note('a','remove phrase'),b=note('b','keep entire second record');
  const first=s.ingest(a,{raw:'shared'}),second=s.ingest(b,{raw:'shared'});
  s.ingest({...a,body:'remove phrase now'},{raw:'unique'});
  const current=s.detail(first.id);
  assert.throws(()=>changeRecords(s,{forget:[first]}),/обновилась/);
  s.db.prepare('INSERT INTO processing_attempts VALUES (?,?,?,?,?,?,?,?,?,?)').run('attempt','run',first.id,current.revision,'full','complete',null,null,'now','now');
  s.db.prepare('INSERT INTO processing_drafts VALUES (?,?,?)').run('attempt','{}','now');
  s.db.prepare('INSERT INTO record_annotations VALUES (?,?,?,?,?,?)').run(first.id,'note',1,1,current.revision,'now');
  assert.deepEqual(changeRecords(s,{forget:[current]}).forgotten,[first.id]);
  assert.equal(s.detail(first.id),null);assert.equal(s.search('remove phrase').total,0);
  assert.equal(s.detail(second.id).body,b.body);
  assert.equal(s.db.prepare('SELECT count(*) n FROM raw_captures').get().n,1);
  assert.equal(s.db.prepare('SELECT count(*) n FROM processing_drafts').get().n,0);
  assert.equal(s.db.prepare('SELECT count(*) n FROM record_annotations').get().n,0);
  assert.equal(s.ingest(a,{raw:'unique'}).skipped,'forgotten-record');
  const pending=importPayload(s,{...a,schema:'secondbrain-source-v1',coverage:{partial:true}});
  assert.equal(pending.pending,0);assert.equal(pending.results[0].skipped,'forgotten-record');
 }finally{s.close();}
});

test('redaction preserves the rest of the record and does not store unredacted imports',()=>{
 const s=new BrainStore(':memory:');
 try{
  const a=note('mixed','Budget and schedule. Project Falcon.');
  s.ingest({...a,body:'Old ProjectFalcon.'},{raw:'old capture Project Falcon'});
  const latest=s.ingest(a,{raw:'later capture Project Falcon'});
  assert.deepEqual(changeRecords(s,{redact:[{...latest,terms:['Project Falcon']}]}).redacted,[latest.id]);
  assert.equal(s.detail(latest.id).body,'Budget and schedule. [удалено].');
  assert.equal(s.search('Budget').total,1);assert.equal(s.search('Falcon').total,0);
  assert.equal(s.db.prepare('SELECT count(*) n FROM versions').get().n,2);
  assert.equal(s.db.prepare("SELECT count(*) n FROM versions WHERE lower(body) LIKE '%falcon%' OR lower(messages) LIKE '%falcon%'").get().n,0);
  assert.equal(s.db.prepare('SELECT count(*) n FROM raw_captures').get().n,0);
  s.ingest(note('mixed','Other text. PROJECT_FALCON.'),{raw:'Project Falcon'});
  assert.equal(s.detail(latest.id).body,'Other text. [удалено].');
  assert.equal(s.db.prepare('SELECT count(*) n FROM raw_captures').get().n,0);
 }finally{s.close();}
});
