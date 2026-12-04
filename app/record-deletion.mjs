import fs from 'node:fs';
import path from 'node:path';

const derived = ['versions', 'capture_receipts', 'terms', 'cards', 'card_evidence', 'card_terms',
 'assessments', 'links', 'pending_captures', 'pending_capture_resolutions', 'processing_queue',
 'processing_snapshots', 'processing_attempts', 'legacy_cards_archive', 'card_queue_migration',
 'auto_projects', 'source_fts'];
const recordData = ['aliases', 'project_assignments', 'record_annotations', 'record_annotation_history',
 'mail_locations', 'mail_categories', 'mail_signals', 'asset_terms', 'asset_text', 'assets'];

export function initializeDeletion(db) {
 db.exec(`CREATE TABLE IF NOT EXISTS forgotten_records(id TEXT PRIMARY KEY, deleted_at TEXT NOT NULL);
  CREATE TABLE IF NOT EXISTS record_redactions(id TEXT PRIMARY KEY, terms TEXT NOT NULL);`);
}

export function importPolicy(db, id) {
 if (db.prepare('SELECT 1 FROM forgotten_records WHERE id=?').get(id)) return {forgotten:true};
 const rule = db.prepare('SELECT terms FROM record_redactions WHERE id=?').get(id);
 return rule ? {redact:redactor(JSON.parse(rule.terms))} : null;
}

function redactor(terms) {
 if (!Array.isArray(terms) || !terms.length || terms.length > 40 ||
     terms.some(term => typeof term !== 'string' || !/^[\p{L}\p{N}][\p{L}\p{N} _.-]{1,79}$/u.test(term))) {
  throw Error('Укажите от 1 до 40 буквальных названий длиной 2–80 символов.');
 }
 const variants = terms.slice().sort((a,b) => b.length-a.length)
  .map(term => term.trim().split(/[ _.-]+/u).join('[\\s_.-]*'));
 const pattern = new RegExp('(?<![\\p{L}\\p{N}])(?:'+variants.join('|')+')(?![\\p{L}\\p{N}])','giu');
 function redact(value) {
  if (typeof value === 'string') return value.replace(pattern, '[удалено]');
  if (Array.isArray(value)) return value.map(redact);
  if (value && typeof value === 'object') return Object.fromEntries(Object.entries(value).map(([k,v])=>[redact(k),redact(v)]));
  return value;
 }
 return redact;
}

function table(db, name) {
 return Boolean(db.prepare("SELECT 1 FROM sqlite_schema WHERE name=? AND type='table'").get(name));
}

function discard(db, id, entire) {
 const raw = db.prepare(`SELECT raw_hash FROM capture_receipts WHERE source_id=?
  UNION SELECT raw_hash FROM pending_captures WHERE source_id=?`).all(id,id);
 const paths = entire ? db.prepare(`SELECT DISTINCT a.path FROM assets a WHERE a.source_id=? AND a.path IS NOT NULL
  AND NOT EXISTS (SELECT 1 FROM assets b WHERE b.path=a.path AND b.source_id IS NOT ?)`).all(id,id).map(r=>r.path) : [];
 if (table(db,'processing_drafts') && table(db,'processing_attempts')) {
  db.prepare('DELETE FROM processing_drafts WHERE attempt_id IN (SELECT id FROM processing_attempts WHERE source_id=?)').run(id);
 }
 if (entire) {
  db.prepare('DELETE FROM asset_text WHERE asset_id IN (SELECT id FROM assets WHERE source_id=?)').run(id);
  db.prepare('DELETE FROM asset_terms WHERE asset_id IN (SELECT id FROM assets WHERE source_id=?)').run(id);
  db.prepare('DELETE FROM links WHERE target=?').run(id);
 }
 for (const name of entire ? [...derived,...recordData] : derived) {
  if (table(db,name)) db.prepare(`DELETE FROM ${name} WHERE source_id=?`).run(id);
 }
 const dropRaw = db.prepare(`DELETE FROM raw_captures WHERE hash=?
  AND NOT EXISTS (SELECT 1 FROM capture_receipts WHERE raw_hash=raw_captures.hash)
  AND NOT EXISTS (SELECT 1 FROM pending_captures WHERE raw_hash=raw_captures.hash)`);
 for (const {raw_hash} of raw) dropRaw.run(raw_hash);
 db.prepare('DELETE FROM sources WHERE id=?').run(id);
 return paths;
}

function current(db, id, revision) {
 if (typeof id !== 'string' || !id || id.length > 1000 || typeof revision !== 'string' || !/^[0-9a-f]{64}$/.test(revision)) {
  throw Object.assign(Error('Нужны ID и полная версия записи.'),{statusCode:400});
 }
 const record = db.prepare('SELECT * FROM sources WHERE id=?').get(id);
 if (!record) throw Object.assign(Error('Запись не найдена.'),{statusCode:404});
 if (record.revision !== revision) throw Object.assign(Error('Запись обновилась. Откройте её заново.'),{statusCode:409});
 return record;
}

function removeAssetFiles(filename, files) {
 if (!files.length || filename === ':memory:') return {removed_files:0, failed_files:0};
 const root = path.resolve(path.dirname(filename),'assets');
 let removed = 0, failed = 0;
 for (const file of files) {
  const absolute = path.resolve(file), name = path.relative(root,absolute);
  if (!/^[a-f0-9]{64}$/.test(name)) continue;
  try {
   if (path.relative(fs.realpathSync(root),fs.realpathSync(absolute)) !== name) continue;
   fs.unlinkSync(absolute);
   removed++;
  } catch (error) {
   if (error.code !== 'ENOENT') failed++;
  }
 }
 return {removed_files:removed,failed_files:failed};
}

export function changeRecords(store, {forget=[], redact=[]} = {}) {
 const db = store.db;
 const ids = [...forget,...redact].map(row=>row.id);
 if (!ids.length || new Set(ids).size !== ids.length) throw Error('Выберите записи без повторов.');
 const secure = db.prepare('PRAGMA secure_delete').get().secure_delete;
 db.exec('PRAGMA secure_delete=ON');
 let result;
 try {
  result = store.transaction(()=>{
   const files = [], forgotten = [], redacted = [];
   for (const {id, revision} of forget) {
    current(db,id,revision);
    db.prepare('INSERT INTO forgotten_records VALUES (?,?)').run(id,new Date().toISOString());
    db.prepare('DELETE FROM record_redactions WHERE id=?').run(id);
    files.push(...discard(db,id,true));
    forgotten.push(id);
   }
   for (const {id, revision, terms} of redact) {
    const source = current(db,id,revision);
    const policy = db.prepare('SELECT terms FROM record_redactions WHERE id=?').get(id);
    const allTerms = [...new Set([...(policy ? JSON.parse(policy.terms) : []),...terms])];
    const clean = redactor(allTerms);
    const versions = db.prepare('SELECT * FROM versions WHERE source_id=? ORDER BY (revision=?) ASC, created_at, revision').all(id,revision);
    const aliases = db.prepare('SELECT alias FROM aliases WHERE source_id=?').all(id).map(row=>row.alias);
    // Keep annotations, assignments and attachment records attached to the same source ID.
    db.prepare('DELETE FROM aliases WHERE source_id=?').run(id);
    discard(db,id,false);
    db.prepare('INSERT INTO record_redactions VALUES (?,?) ON CONFLICT(id) DO UPDATE SET terms=excluded.terms').run(id,JSON.stringify(allTerms));
    const metadata=JSON.parse(source.metadata), coverage=JSON.parse(source.coverage);
    const restoreDate=db.prepare('UPDATE versions SET created_at=min(created_at,?) WHERE source_id=? AND revision=?');
    for (const version of versions) {
     const receipt=store.ingest({...source,title:version.title,body:version.body,messages:JSON.parse(version.messages),
      aliases, metadata, coverage},{transport:'local-redaction'});
     restoreDate.run(version.created_at,id,receipt.revision);
    }
    db.prepare('UPDATE sources SET first_seen=? WHERE id=?').run(source.first_seen,id);
    for (const name of ['record_annotations','record_annotation_history']) {
     if (!table(db,name)) continue;
     const notes = db.prepare(`SELECT rowid, note FROM ${name} WHERE source_id=?`).all(id);
     for (const note of notes) db.prepare(`UPDATE ${name} SET note=? WHERE rowid=?`).run(clean(note.note),note.rowid);
    }
    redacted.push(id);
   }
   return {files,forgotten,redacted};
  });
 } finally {
  db.exec(`PRAGMA secure_delete=${Number(secure)}`);
 }
 return {forgotten:result.forgotten,redacted:result.redacted,...removeAssetFiles(store.filename,result.files)};
}
