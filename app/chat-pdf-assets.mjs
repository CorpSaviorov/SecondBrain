import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { hash, json } from './store.mjs';
import { importPolicy } from './record-deletion.mjs';
import { AttachmentIndex } from './attachment-index.mjs';

export const MAX_CHAT_PDF_BYTES = 60 * 1024 * 1024;
const pdfName = name => typeof name === 'string' && name.length <= 240 &&
  !/[/\\\u0000-\u001f]/u.test(name) && /\.pdf$/iu.test(name);
const normalizedName = name => name.normalize('NFC').toLowerCase();
const fileKey = (name, bytes) => `${normalizedName(name)}\u0000${bytes}`;
const ignored = new Set(['ENOENT', 'EACCES', 'EPERM', 'ENOTDIR']);

export function registerChatPdfs(store, sourceId, raw) {
  const source = store.db.prepare('SELECT provider FROM sources WHERE id=?').get(sourceId);
  if (!['chatgpt', 'claude'].includes(source?.provider) || importPolicy(store.db, sourceId)) return 0;
  const messages = raw.mapping ? Object.values(raw.mapping).map(node => node?.message).filter(Boolean)
    : raw.messages ?? raw.chat_messages;
  if (!Array.isArray(messages)) return 0;
  const existing = new Set(store.db.prepare('SELECT name,bytes FROM assets WHERE source_id=? AND path IS NOT NULL')
    .all(sourceId).map(a => fileKey(a.name, a.bytes)));
  const add = store.db.prepare('INSERT OR IGNORE INTO assets(id,source_id,name,path,mime,bytes,state,metadata) VALUES(?,?,?,NULL,?,?,?,?)');
  let count = 0;
  const seen = new Set();
  for (const message of messages) {
    if (!['user', 'human'].includes(message?.author?.role ?? message?.role ?? message?.sender)) continue;
    for (const list of [message?.metadata?.attachments, message?.attachments, message?.files]) {
      if (!Array.isArray(list)) continue;
      for (const ref of list) {
        const name = ref?.name ?? ref?.filename ?? ref?.file_name;
        const bytes = ref?.size ?? ref?.bytes ?? ref?.file_size;
        if (!pdfName(name) || !Number.isSafeInteger(bytes) || bytes <= 0 || bytes > MAX_CHAT_PDF_BYTES) continue;
        const fileId = typeof ref.id === 'string' && /^[a-z0-9_-]{1,128}$/i.test(ref.id) ? ref.id : null;
        const id = hash({ sourceId, fileId, name, bytes });
        if (existing.has(fileKey(name, bytes)) || seen.has(id)) continue;
        if (add.run(id, sourceId, name, 'application/pdf', bytes, 'missing',
          json({ chat_pdf: true, provider: source.provider, provider_file_id: fileId })).changes) count++;
        seen.add(id);
      }
    }
  }
  return count;
}

export function backfillChatPdfReferences(store, onlySource) {
  const rows = store.db.prepare(`SELECT s.id, (
    SELECT c.raw_hash FROM capture_receipts c JOIN raw_captures r ON r.hash=c.raw_hash
    WHERE c.source_id=s.id AND c.revision=s.revision AND r.mime='application/json'
    ORDER BY c.received_at DESC LIMIT 1
  ) raw_hash FROM sources s WHERE s.provider IN ('chatgpt','claude') AND (? IS NULL OR s.id=?)`).all(onlySource ?? null, onlySource ?? null);
  const read = store.db.prepare('SELECT payload FROM raw_captures WHERE hash=?');
  let registered = 0;
  for (const row of rows) {
    if (!row.raw_hash || importPolicy(store.db, row.id)) continue;
    const raw = read.get(row.raw_hash)?.payload;
    if (raw != null) {
      try { registered += registerChatPdfs(store, row.id, JSON.parse(typeof raw === 'string' ? raw : Buffer.from(raw).toString('utf8'))); }
      catch (error) { if (!(error instanceof SyntaxError)) throw error; }
    }
  }
  return { sources: rows.length, registered };
}

function pending(store, onlySource) {
  return store.db.prepare(`SELECT a.id,a.source_id,a.name,a.bytes,a.metadata FROM assets a
    JOIN sources s ON s.id=a.source_id WHERE a.path IS NULL AND a.state='missing' AND json_extract(a.metadata,'$.chat_pdf')=1
    AND (? IS NULL OR a.source_id=?) ORDER BY s.source_date DESC, a.id`).all(onlySource ?? null, onlySource ?? null);
}

export function pendingChatGptPdfs(store, account) {
  return store.db.prepare(`SELECT a.id,a.bytes,s.external_id chat_id,json_extract(a.metadata,'$.provider_file_id') file_id
    FROM assets a JOIN sources s ON s.id=a.source_id
    WHERE a.path IS NULL AND a.state='missing' AND s.provider='chatgpt' AND s.account=?
    AND json_extract(a.metadata,'$.chat_pdf')=1
    AND json_extract(a.metadata,'$.provider_file_id') IS NOT NULL
    AND json_extract(a.metadata,'$.failed_sha256') IS NULL
    AND NOT EXISTS(SELECT 1 FROM record_redactions r WHERE r.id=s.id)
    ORDER BY s.source_date DESC,a.id LIMIT 200`).all(account);
}

async function* localFiles(dir) {
  let entries;
  try { entries = await fs.readdir(dir, { withFileTypes: true }); }
  catch (error) { if (ignored.has(error.code)) return; throw error; }
  for (const entry of entries) {
    const file = path.join(dir, entry.name);
    if (entry.isDirectory()) yield* localFiles(file);
    else if (entry.isFile() && pdfName(entry.name)) yield file;
  }
}

async function pdfBytes(file, bytes) {
  const handle = await fs.open(file, 'r');
  try {
    const before = await handle.stat();
    if (!before.isFile() || before.size !== bytes) return null;
    const content = Buffer.alloc(bytes);
    for (let offset = 0; offset < bytes;) {
      const { bytesRead } = await handle.read(content, offset, bytes - offset, offset);
      if (!bytesRead) return null;
      offset += bytesRead;
    }
    const after = await handle.stat();
    if (after.size !== bytes || before.mtimeMs !== after.mtimeMs || !content.subarray(0, 1024).includes('%PDF-')) return null;
    return content;
  } finally { await handle.close(); }
}

async function clearImportedCloudFiles(store, cloudInbox) {
  let entries;
  try { entries = await fs.readdir(cloudInbox, { withFileTypes: true }); }
  catch (error) { if (ignored.has(error.code)) return; throw error; }
  const isPending = store.db.prepare("SELECT 1 FROM assets WHERE id=? AND path IS NULL AND state='missing'");
  for (const entry of entries) {
    if (!entry.isFile()) continue;
    const file = path.join(cloudInbox, entry.name);
    const match = /^([a-f0-9]{64})\.pdf$/.exec(entry.name);
    if (match && !isPending.get(match[1])) await fs.rm(file, { force: true });
    if (/^\.incoming-[a-f0-9-]{36}$/.test(entry.name)) {
      try { if (Date.now() - (await fs.stat(file)).mtimeMs > 3600000) await fs.rm(file, { force: true }); }
      catch (error) { if (!ignored.has(error.code)) throw error; }
    }
  }
}

export async function resolveChatPdfs(store, {
  roots = [path.join(process.env.USERPROFILE || os.homedir(), 'Downloads'),
    path.join(path.dirname(path.dirname(store.filename)), 'Inbox')].filter(Boolean),
  cloudInbox = path.join(path.dirname(store.filename), 'cloud-browser', 'pdf-inbox'),
  index = new AttachmentIndex(store),
  onlySource,
} = {}) {
  await clearImportedCloudFiles(store, cloudInbox);
  const refs = pending(store, onlySource);
  if (!refs.length) return { matched: 0, pending: 0, ambiguous: 0 };
  const names = new Set(refs.map(a => normalizedName(a.name)));
  const keys = new Set(refs.map(a => fileKey(a.name, a.bytes)));
  const files = new Map();
  for (const root of roots) {
    for await (const file of localFiles(root)) {
      const name = path.basename(file);
      if (!names.has(normalizedName(name))) continue;
      try {
        const { size } = await fs.stat(file);
        const key = fileKey(name, size);
        if (!keys.has(key)) continue;
        if (!files.has(key)) files.set(key, []);
        files.get(key).push(file);
      } catch (error) { if (!ignored.has(error.code)) throw error; }
    }
  }
  const ready = [];
  let matched = 0, ambiguous = 0, noText = 0;
  for (const asset of refs) {
    if (importPolicy(store.db, asset.source_id)) continue;
    let selected = null, digest = null, conflict = false;
    const cloudFile = path.join(cloudInbox, asset.id + '.pdf');
    const details = JSON.parse(asset.metadata);
    if (details.provider === 'chatgpt') {
      try {
        if ((await fs.lstat(cloudFile)).isFile()) {
          const bytes = await pdfBytes(cloudFile, asset.bytes);
          if (bytes) { selected = cloudFile; digest = hash(bytes); }
          else await fs.rm(cloudFile, { force: true });
        }
      } catch (error) { if (!ignored.has(error.code)) throw error; }
    }
    if (!selected) {
      for (const file of files.get(fileKey(asset.name, asset.bytes)) ?? []) {
        try {
          const bytes = await pdfBytes(file, asset.bytes);
          if (!bytes) continue;
          const sha256 = hash(bytes);
          if (digest && digest !== sha256) { conflict = true; break; }
          selected = file; digest = sha256;
        } catch (error) { if (!ignored.has(error.code)) throw error; }
      }
    }
    if (conflict) { ambiguous++; continue; }
    if (selected && details.failed_sha256 !== digest) {
      ready.push({ ...asset, path: selected, sha256: digest, temporary: selected === cloudFile, textOnly: true });
    } else if (selected === cloudFile) await fs.rm(cloudFile, { force: true });
  }
  for (let offset = 0; offset < ready.length; offset += 20) {
    const batch = ready.slice(offset, offset + 20);
    try {
      const output = new Map((await index.extract(batch)).map(row => [row.id, row]));
      for (const asset of batch) {
        const row = output.get(asset.id);
        if (!row?.text?.trim()) {
          noText++;
          if (row && (!row.error || row.error === 'no-extractable-text')) {
            store.db.prepare("UPDATE assets SET metadata=json_set(metadata,'$.failed_sha256',?) WHERE id=? AND path IS NULL AND state='missing'")
              .run(asset.sha256, asset.id);
          }
          continue;
        }
        try {
          const bytes = await pdfBytes(asset.path, asset.bytes);
          if (!bytes || hash(bytes) !== asset.sha256 || importPolicy(store.db, asset.source_id)) continue;
          if (index.save(asset, row)) matched++;
        } catch (error) { if (!ignored.has(error.code)) throw error; }
      }
    } finally {
      for (const asset of batch) if (asset.temporary) await fs.rm(asset.path, { force: true });
    }
  }
  return { matched, pending: refs.length - matched, ambiguous, noText };
}
