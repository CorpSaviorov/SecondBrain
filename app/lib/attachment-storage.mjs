import { createHash } from 'node:crypto';

export function bodyHash(text) {
  return createHash('sha256').update(text).digest('hex');
}

export function initializeAttachmentStorage(store) {
  const {db} = store;
  if (db.prepare("SELECT 1 FROM brain_meta WHERE key='attachment_bodies_v1'").get()) return;

  store.transaction(() => {
    if (db.prepare("SELECT 1 FROM brain_meta WHERE key='attachment_bodies_v1'").get()) return;
    db.exec(`
      CREATE TABLE asset_text_bodies(hash TEXT PRIMARY KEY, text TEXT NOT NULL);
      ALTER TABLE asset_text ADD COLUMN body_hash TEXT REFERENCES asset_text_bodies(hash);
      ALTER TABLE asset_text ADD COLUMN file_hash TEXT;
      ALTER TABLE asset_text ADD COLUMN extraction_profile TEXT;
      ALTER TABLE asset_text ADD COLUMN retain_original INTEGER NOT NULL DEFAULT 0;
      CREATE INDEX asset_text_by_body ON asset_text(body_hash);
      CREATE INDEX asset_text_by_file ON asset_text(file_hash,extraction_profile)
        WHERE error IS NULL AND body_hash IS NOT NULL;
      CREATE TRIGGER asset_text_drop_body AFTER DELETE ON asset_text
        WHEN OLD.body_hash IS NOT NULL
      BEGIN
        DELETE FROM asset_text_bodies WHERE hash=OLD.body_hash
          AND NOT EXISTS (SELECT 1 FROM asset_text WHERE body_hash=OLD.body_hash);
      END;
      CREATE TRIGGER asset_text_replace_body AFTER UPDATE OF body_hash ON asset_text
        WHEN OLD.body_hash IS NOT NULL AND OLD.body_hash IS NOT NEW.body_hash
      BEGIN
        DELETE FROM asset_text_bodies WHERE hash=OLD.body_hash
          AND NOT EXISTS (SELECT 1 FROM asset_text WHERE body_hash=OLD.body_hash);
      END;
    `);
    const scan = db.prepare("SELECT rowid,asset_id,text FROM asset_text WHERE rowid>? AND text<>'' ORDER BY rowid LIMIT 100");
    const put = db.prepare('INSERT OR IGNORE INTO asset_text_bodies VALUES(?,?)');
    const link = db.prepare("UPDATE asset_text SET body_hash=?,text='' WHERE asset_id=?");
    let position = 0;
    for (let rows; (rows = scan.all(position)).length;) {
      for (const row of rows) {
        const digest = bodyHash(row.text);
        put.run(digest,row.text);
        link.run(digest,row.asset_id);
        position = row.rowid;
      }
    }
    db.prepare("INSERT INTO brain_meta VALUES('attachment_bodies_v1','1')").run();
  });
}
