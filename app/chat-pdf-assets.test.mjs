import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { AttachmentIndex } from './attachment-index.mjs';
import { backfillChatAttachmentReferences, pendingCloudAttachments, registerChatAttachments, resolveChatAttachments } from './chat-attachments.mjs';
import { importPayload } from './formats.mjs';
import { BrainStore } from './store.mjs';

test('imported PDFs only store text, remain searchable when the chat body matches, and are not imported twice', async () => {
  const store = new BrainStore(':memory:');
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'secondbrain-pdf-test-'));
  const name = 'Расшифровка.pdf';
  const original = path.join(directory, name);
  const bytes = Buffer.from('%PDF-1.4 fixture');
  const text = 'Иван, смотрите, по ценам. Вы хотите сразу цену услышать.';
  try {
    await fs.writeFile(original, bytes);
    const raw = { conversation_id: 'chat-pdf', title: 'Длинная беседа', messages: [{
      id: 'm1', role: 'user', text,
      metadata: { attachments: [
        { id: 'file-0123456789', name, size: bytes.length },
        { id: 'file-0123456790', name: '../secret.pdf', size: bytes.length },
      ] },
    }] };
    const source = importPayload(store, raw, { provider: 'chatgpt' }).results[0].id;
    assert.equal(registerChatAttachments(store, source, raw), 0);
    assert.equal(backfillChatAttachmentReferences(store, source).registered, 0);
    assert.equal(pendingCloudAttachments(store, 'chatgpt', 'personal').length, 1);
    const index = new AttachmentIndex(store, { runner: async batch => batch.map(asset => ({ id: asset.id, kind: 'pdf', text })) });
    const options = { roots: [directory], index, cloudInbox: path.join(directory, 'spool') };
    assert.equal((await resolveChatAttachments(store, options)).matched, 1);
    const asset = store.db.prepare('SELECT * FROM assets WHERE source_id=?').get(source);
    assert.equal(asset.state, 'text-only');
    assert.equal(asset.path, null);
    assert.equal(index.read(asset.id).body, text);
    assert.equal(pendingCloudAttachments(store, 'chatgpt', 'personal').length, 0);
    assert.equal((await resolveChatAttachments(store, options)).matched, 0);
    assert.deepEqual(await fs.readFile(original), bytes);
    for (const query of ['Иван цены', '"хотите сразу цену услышать"']) {
      const hit = store.search(query).results[0];
      assert.equal(hit.attachment.id, asset.id);
      assert.equal(hit.match_type, 'attachment');
    }
  } finally {
    store.close();
    await fs.unlink(original).catch(error => { if (error.code !== 'ENOENT') throw error; });
    await fs.rmdir(directory);
  }
});
