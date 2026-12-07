import fs from 'node:fs/promises';
import { createReadStream } from 'node:fs';
import { createHash, randomUUID } from 'node:crypto';
import path from 'node:path';
import os from 'node:os';
import { hash, json } from './store.mjs';
import { importPolicy } from './record-deletion.mjs';
import { AttachmentIndex } from './attachment-index.mjs';

export const MAX_CLOUD_ATTACHMENT_BYTES = 60 * 1024 * 1024;
const MAX_LOCAL_ATTACHMENT_BYTES = 512 * 1024 * 1024;
const extensions = new Set(('pdf doc docx docm odt txt md xls xlsx xlsm ods csv tsv ppt pptx pptm odp html htm json xml yaml yml srt vtt png jpg jpeg gif webp bmp tif tiff heic mp3 wav m4a aac ogg opus flac wma mp4 mov mkv webm avi m4v').split(' '));
const ext = name => path.extname(name).slice(1).toLowerCase();
export const supportedChatAttachment = name => typeof name === 'string' && name.length <= 240 &&
  !/[/\\\u0000-\u001f]/u.test(name) && extensions.has(ext(name));
const slow = /\.(?:mp3|wav|m4a|aac|ogg|opus|flac|wma|mp4|mov|mkv|webm|avi|m4v)$/i;
const trackClause = "(json_extract(a.metadata,'$.chat_attachment')=1 OR json_extract(a.metadata,'$.chat_pdf')=1)";
const uuid = value => typeof value === 'string' && /^[a-f\d]{8}(?:-[a-f\d]{4}){3}-[a-f\d]{12}$/i.test(value);
const normalizedName = name => name.normalize('NFC').toLowerCase();
const fileKey = (name, bytes) => `${normalizedName(name)}\u0000${bytes}`;
const ignored = new Set(['ENOENT', 'EACCES', 'EPERM', 'ENOTDIR']);

export function registerChatAttachments(store, sourceId, raw) {
  const source = store.db.prepare('SELECT provider FROM sources WHERE id=?').get(sourceId);
  if (!['chatgpt', 'claude'].includes(source?.provider) || importPolicy(store.db, sourceId)) return 0;
  const messages = raw.mapping ? Object.values(raw.mapping).map(node => node?.message).filter(Boolean)
    : raw.messages ?? raw.chat_messages;
  if (!Array.isArray(messages)) return 0;
  const existing = new Set(store.db.prepare("SELECT name,bytes FROM assets WHERE source_id=? AND (path IS NOT NULL OR state='text-only')")
    .all(sourceId).map(a => fileKey(a.name, a.bytes)));
  const add = store.db.prepare('INSERT OR IGNORE INTO assets(id,source_id,name,path,mime,bytes,state,metadata) VALUES(?,?,?,NULL,?,?,?,?)');
  const previousInline = store.db.prepare(`SELECT 1 FROM assets WHERE id=? AND
    (json_extract(metadata,'$.sha256')=? OR json_extract(metadata,'$.inline_text')=?)`);
  let count = 0;
  const seen = new Set();
  for (const message of messages) {
    if (!['user', 'human'].includes(message?.author?.role ?? message?.role ?? message?.sender)) continue;
    for (const list of [message?.metadata?.attachments, message?.attachments, message?.files]) {
      if (!Array.isArray(list)) continue;
      for (const ref of list) {
        const name = ref?.name ?? ref?.filename ?? ref?.file_name;
        const reportedSize = Number(ref?.size ?? ref?.bytes ?? ref?.file_size ?? ref?.size_bytes);
        const inline = source.provider==='claude' && !uuid(ref?.file_uuid) &&
          typeof ref?.extracted_content==='string' && ref.extracted_content.trim() &&
          typeof name==='string' && ['txt','md','csv','tsv','srt','vtt'].includes(ext(name))
          ? ref.extracted_content : null;
        const bytes = inline===null?reportedSize:Buffer.byteLength(inline);
        if (ref?.success === false || !supportedChatAttachment(name) || !Number.isSafeInteger(bytes) ||
            bytes <= 0 || bytes > MAX_LOCAL_ATTACHMENT_BYTES) continue;
        const fileId = source.provider==='claude'
          ? (uuid(ref.file_uuid) ? ref.file_uuid : null)
          : (typeof ref.id === 'string' && /^file[-_][0-9A-Za-z]{10,64}$/.test(ref.id) ? ref.id : null);
        const previousId=hash({sourceId,fileId,name,bytes});
        const inlineHash=inline===null?null:hash(inline);
        const id=inlineHash&&!previousInline.get(previousId,inlineHash,inline)
          ?hash({sourceId,inlineHash,name,bytes}):previousId;
        if ((!fileId&&inline===null&&existing.has(fileKey(name, bytes))) || seen.has(id)) continue;
        const mime = ext(name)==='pdf'?'application/pdf':'application/octet-stream';
        const organization = [raw._secondbrain_org_uuid, raw.organization_uuid, raw.organization?.uuid].find(uuid);
        if (add.run(id, sourceId, name, mime, bytes, 'missing',
          json({ chat_attachment:true, provider:source.provider, provider_file_id:fileId, organization:organization||null,
            ...(inline===null?{}:{inline_text:inline}) })).changes) count++;
        seen.add(id);
      }
    }
  }
  return count;
}

export async function registerInboxAttachments(store, inbox) {
  const known = store.db.prepare("SELECT metadata FROM assets WHERE json_extract(metadata,'$.local_fingerprint')=?");
  const add = store.db.prepare('INSERT OR IGNORE INTO assets(id,source_id,name,path,mime,bytes,state,metadata) VALUES(?,?,?,NULL,?,?,?,?)');
  let count=0;
  for await (const file of localFiles(inbox)) {
    try {
      const {size,mtimeMs,ctimeMs}=await fs.lstat(file);
      if(size<=0||size>MAX_LOCAL_ATTACHMENT_BYTES) continue;
      const name=path.basename(file),relative=path.relative(inbox,file);
      const fingerprint=hash({relative,size,mtimeMs,ctimeMs});
      if(known.get(fingerprint))continue;
      const digest=await fileDigest(file,{name,bytes:size});
      if(!digest)continue;
      const external_id=hash({relative,digest});
      const receipt=store.ingest({provider:'file',external_id,kind:'note',title:name,
        body:'Вложение: '+name,messages:[],source_date:new Date(mtimeMs).toISOString(),date_basis:'file-modified',
        coverage:{saved_text:false},metadata:{ingest:'attachment-inbox'}});
      if(receipt.skipped||!receipt.id)continue;
      const mime=ext(name)==='pdf'?'application/pdf':'application/octet-stream';
      const assetId=hash({sourceId:receipt.id,name,bytes:size});
      if(add.run(assetId,receipt.id,name,mime,size,'missing',
        json({chat_attachment:true,local_file:file,local_fingerprint:fingerprint})).changes)count++;
      else store.db.prepare("UPDATE assets SET metadata=json_set(metadata,'$.local_fingerprint',?,'$.local_file',?) WHERE id=?")
        .run(fingerprint,file,assetId);
    }catch(error){if(!ignored.has(error.code))throw error;}
  }
  return count;
}

export function backfillChatAttachmentReferences(store, onlySource) {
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
      try { registered += registerChatAttachments(store, row.id, JSON.parse(typeof raw === 'string' ? raw : Buffer.from(raw).toString('utf8'))); }
      catch (error) { if (!(error instanceof SyntaxError)) throw error; }
    }
  }
  return { sources: rows.length, registered };
}

function pending(store, onlySource) {
  return store.db.prepare(`SELECT a.id,a.source_id,a.name,a.bytes,a.metadata FROM assets a
    JOIN sources s ON s.id=a.source_id WHERE a.path IS NULL AND a.state='missing' AND ${trackClause}
    AND (? IS NULL OR a.source_id=?) ORDER BY s.source_date DESC, a.id`).all(onlySource ?? null, onlySource ?? null);
}

export function pendingCloudAttachments(store, provider, account) {
  return store.db.prepare(`SELECT a.id,a.name,a.bytes,s.external_id chat_id,json_extract(a.metadata,'$.provider_file_id') file_id,
    json_extract(a.metadata,'$.organization') organization
    FROM assets a JOIN sources s ON s.id=a.source_id
    WHERE a.path IS NULL AND a.state='missing' AND s.provider=? AND s.account=? AND a.bytes<=?
    AND ${trackClause}
    AND json_extract(a.metadata,'$.provider_file_id') IS NOT NULL
    AND json_extract(a.metadata,'$.failed_sha256') IS NULL
    AND NOT EXISTS(SELECT 1 FROM record_redactions r WHERE r.id=s.id)
    ORDER BY s.source_date DESC,a.id LIMIT 200`).all(provider,account,MAX_CLOUD_ATTACHMENT_BYTES);
}

async function* localFiles(dir) {
  let entries;
  try { entries = await fs.readdir(dir, { withFileTypes: true }); }
  catch (error) { if (ignored.has(error.code)) return; throw error; }
  for (const entry of entries) {
    const file = path.join(dir, entry.name);
    if (entry.isDirectory()) yield* localFiles(file);
    else if (entry.isFile() && supportedChatAttachment(entry.name)) yield file;
  }
}

async function fileDigest(file, asset) {
  const before = await fs.lstat(file);
  if (!before.isFile() || before.size !== asset.bytes) return null;
  const digest = createHash('sha256');
  let bytes=0;
  for await (const chunk of createReadStream(file)) {
    if (!bytes && ext(asset.name)==='pdf' && !chunk.subarray(0,1024).includes('%PDF-')) return null;
    bytes+=chunk.length;
    if (bytes>asset.bytes) return null;
    digest.update(chunk);
  }
  const after = await fs.lstat(file);
  if (bytes!==asset.bytes || after.size!==bytes || before.mtimeMs!==after.mtimeMs) return null;
  return digest.digest('hex');
}

async function retainOriginal(store, asset) {
  const folder=path.join(path.dirname(store.filename),'assets'),target=path.join(folder,asset.sha256);
  const temporary=path.join(folder,'.incoming-'+randomUUID());
  await fs.mkdir(folder,{recursive:true});
  try {
    await fs.copyFile(asset.path,temporary);
    if (await fileDigest(temporary,asset)!==asset.sha256) throw Error('Attachment changed during copy');
    try { await fs.link(temporary,target); }
    catch (error) { if (error.code!=='EEXIST') throw error; }
  } finally { await fs.rm(temporary,{force:true}); }
  if (await fileDigest(target,asset)!==asset.sha256) throw Error('Archived attachment hash mismatch');
  return target.replaceAll('\\','/');
}

async function clearImportedCloudFiles(store, cloudInbox) {
  let entries;
  try { entries = await fs.readdir(cloudInbox, { withFileTypes: true }); }
  catch (error) { if (ignored.has(error.code)) return; throw error; }
  const isPending = store.db.prepare("SELECT 1 FROM assets WHERE id=? AND path IS NULL AND state='missing'");
  for (const entry of entries) {
    if (!entry.isFile()) continue;
    const file = path.join(cloudInbox, entry.name);
    const match = /^([a-f0-9]{64})\.(?:pdf|attachment)$/.exec(entry.name);
    if (match && !isPending.get(match[1])) await fs.rm(file, { force: true });
    if (/^\.incoming-[a-f0-9-]{36}$/.test(entry.name)) {
      try { if (Date.now() - (await fs.stat(file)).mtimeMs > 3600000) await fs.rm(file, { force: true }); }
      catch (error) { if (!ignored.has(error.code)) throw error; }
    }
  }
}

export async function resolveChatAttachments(store, {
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
  const providerIdsByName = new Map();
  for (const asset of refs) {
    const {provider,provider_file_id}=JSON.parse(asset.metadata);
    if(!provider_file_id)continue;
    const key=fileKey(asset.name,asset.bytes),ids=providerIdsByName.get(key)??new Set();
    ids.add(provider+':'+provider_file_id);
    providerIdsByName.set(key,ids);
  }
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
    let cloudFile = path.join(cloudInbox, asset.id + '.attachment');
    const details = JSON.parse(asset.metadata);
    if(typeof details.inline_text==='string'){
      await fs.mkdir(cloudInbox,{recursive:true});
      await fs.writeFile(cloudFile,details.inline_text,{flag:'wx',mode:0o600}).catch(error=>{if(error.code!=='EEXIST')throw error;});
    }
    const candidates=details.local_file?[details.local_file]:[cloudFile,path.join(cloudInbox,asset.id+'.pdf')];
    for (const candidate of candidates) {
      try {
        const sha256=await fileDigest(candidate,asset);
        if(sha256){selected=candidate;digest=sha256;if(!details.local_file)cloudFile=candidate;break;}
        if(!details.local_file&&(await fs.lstat(candidate)).isFile())await fs.rm(candidate,{force:true});
      } catch (error) { if (!ignored.has(error.code)) throw error; }
    }
    if (!selected && !details.local_file && (providerIdsByName.get(fileKey(asset.name,asset.bytes))?.size??0)<2) {
      for (const file of files.get(fileKey(asset.name, asset.bytes)) ?? []) {
        try {
          const sha256 = await fileDigest(file,asset);
          if (!sha256) continue;
          if (digest && digest !== sha256) { conflict = true; break; }
          selected = file; digest = sha256;
        } catch (error) { if (!ignored.has(error.code)) throw error; }
      }
    }
    if (conflict) { ambiguous++; continue; }
    if (selected && details.failed_sha256 !== digest) {
      ready.push({ ...asset, path: selected, sha256: digest, temporary: selected === cloudFile, textOnly: true });
    } else if (selected === cloudFile && !details.inline_text) await fs.rm(cloudFile, { force: true });
  }
  const batches=[];
  let ordinary=[];
  let slowAsset=null;
  for (const asset of ready) {
    if (slow.test(asset.name)) { slowAsset??=asset; continue; }
    ordinary.push(asset);
    if (ordinary.length>=10) { batches.push(ordinary); ordinary=[]; }
  }
  if(ordinary.length)batches.push(ordinary);
  if(slowAsset)batches.push([slowAsset]);
  for (const batch of batches) {
    try {
      const output = new Map((await index.extract(batch)).map(row => [row.id, row]));
      for (const asset of batch) {
        const row = output.get(asset.id);
        if (!row?.text?.trim() && !row?.retain_original) {
          noText++;
          if (row && (!row.error || row.error === 'no-extractable-text')) {
            store.db.prepare("UPDATE assets SET metadata=json_set(metadata,'$.failed_sha256',?) WHERE id=? AND path IS NULL AND state='missing'")
              .run(asset.sha256, asset.id);
          }
          continue;
        }
        try {
          if (await fileDigest(asset.path,asset)!==asset.sha256 || importPolicy(store.db, asset.source_id)) continue;
          if(row.retain_original)asset.retainedPath=await retainOriginal(store,asset);
          if(index.save(asset,row)){
            if(asset.temporary)await fs.rm(asset.path,{force:true});
            matched++;
          }
        } catch (error) { if (!ignored.has(error.code)) throw error; }
      }
    } finally { index.release(batch); }
  }
  return { matched, pending: refs.length - matched, ambiguous, noText };
}
