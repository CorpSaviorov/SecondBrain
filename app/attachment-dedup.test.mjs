import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {DatabaseSync} from 'node:sqlite';
import {test} from 'node:test';
import {AttachmentIndex} from './attachment-index.mjs';
import {changeRecords} from './record-deletion.mjs';
import {BrainStore} from './store.mjs';

function register(store,id,provider,name,file,bytes){
  const receipt=store.ingest({provider,external_id:id,title:'Test '+id,body:'Attachment fixture',messages:[]});
  store.db.prepare('INSERT INTO assets VALUES(?,?,?,?,?,?,?,?)')
    .run(id,receipt.id,name,file,'text/plain',bytes,'saved-unread','{}');
  return {id,source_id:receipt.id,revision:receipt.revision,name,path:file,bytes};
}

test('one extraction and body serve different sources and persist across restart',async()=>{
  const dir=await fs.mkdtemp(path.join(os.tmpdir(),'brain-dedup-'));
  const dbPath=path.join(dir,'brain.sqlite');
  const shared='A single transcript. Shared search marker.';
  const distinct='Z'+shared.slice(1);
  const original=path.join(dir,'original.txt'),second=path.join(dir,'duplicate.txt'),edited=path.join(dir,'edited.txt');
  let store=new BrainStore(dbPath);
  try{
    await Promise.all([fs.writeFile(original,shared),fs.writeFile(second,shared),fs.writeFile(edited,distinct)]);
    const a=register(store,'first','claude','Transcript.txt',original,Buffer.byteLength(shared));
    const b=register(store,'second','email','Forwarded.TXT',second,Buffer.byteLength(shared));
    const c=register(store,'different','file','Transcript.txt',edited,Buffer.byteLength(distinct));
    const calls=[];
    const index=new AttachmentIndex(store,{runner:async items=>{
      calls.push(...items.map(item=>item.id));
      return Promise.all(items.map(async item=>({id:item.id,kind:'txt',text:await fs.readFile(item.path,'utf8')})));
    }});
    const batches=[[a,c],[b]];
    try{
      const results=await Promise.all(batches.map(batch=>index.extract(batch)));
      for(const [i,batch] of batches.entries()){
        for(const [j,asset] of batch.entries())assert.equal(index.save(asset,results[i][j]),true);
      }
    }finally{for(const batch of batches)index.release(batch);}
    assert.equal(calls.length,2);
    assert.equal(store.db.prepare('SELECT count(*) n FROM asset_text_bodies').get().n,2);
    const linked=store.db.prepare("SELECT count(DISTINCT body_hash) n FROM asset_text WHERE asset_id IN ('first','second')").get();
    assert.equal(linked.n,1);
    assert.equal(index.read('different').body,distinct);
    assert.deepEqual(new Set(store.search('"single transcript"').results.map(hit=>hit.id)),new Set([a.source_id,b.source_id,c.source_id]));
    store.close();
    store=new BrainStore(dbPath);
    const d=register(store,'third','file','Renamed.txt',second,Buffer.byteLength(shared));
    const reopened=new AttachmentIndex(store,{runner:()=>{throw Error('repeated extraction after restart');}});
    assert.deepEqual(await reopened.run(),{checked:1,with_text:1});
    assert.equal(reopened.read(d.id).body,shared);
    for(const asset of [a,b,d]){
      changeRecords(store,{forget:[{id:asset.source_id,revision:asset.revision}]});
      assert.equal(reopened.read(asset.id),null);
      if(asset!==d)assert.equal(reopened.read(d.id).body,shared);
    }
    assert.equal(store.db.prepare('SELECT count(*) n FROM asset_text_bodies').get().n,1);
    assert.equal(reopened.read(c.id).body,distinct);
  }finally{store.close();await fs.rm(dir,{recursive:true,force:true});}
});

test('migration shares exact existing text without changing text variants or attachment IDs',async()=>{
  const dir=await fs.mkdtemp(path.join(os.tmpdir(),'brain-dedup-legacy-'));
  const dbPath=path.join(dir,'brain.sqlite');
  let store;
  try{
    const legacy=new DatabaseSync(dbPath);
    legacy.exec('CREATE TABLE asset_text(asset_id TEXT PRIMARY KEY,source_id TEXT,kind TEXT,chars INTEGER NOT NULL,text TEXT NOT NULL,error TEXT,extracted_at TEXT NOT NULL);');
    const put=legacy.prepare('INSERT INTO asset_text VALUES(?,?,?,?,?,?,?)');
    put.run('first','chatgpt:first','pdf',5,'Привет'.slice(0,5),null,'2026-12-01');
    put.run('second','email:second','pdf',5,'Привет'.slice(0,5),null,'2026-12-01');
    put.run('different','file:different','pdf',6,'Привет','Страница пропущена','2026-12-01');
    legacy.close();
    store=new BrainStore(dbPath);
    const index=new AttachmentIndex(store);
    for(const [id,provider] of [['first','chatgpt'],['second','email'],['different','file']])register(store,id,provider,'x.pdf',null,10);
    assert.equal(index.read('first').body,'Приве');
    assert.equal(index.read('second').body,'Приве');
    assert.equal(index.read('different').body,'Привет');
    assert.equal(index.read('different').extraction_warning,'Страница пропущена');
    assert.equal(store.db.prepare('SELECT count(*) n FROM asset_text_bodies').get().n,2);
    assert.equal(store.db.prepare("SELECT count(*) n FROM asset_text WHERE text<>''").get().n,0);
  }finally{store?.close();await fs.rm(dir,{recursive:true,force:true});}
});
