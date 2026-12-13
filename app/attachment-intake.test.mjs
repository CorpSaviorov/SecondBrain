import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { AttachmentIndex } from './attachment-index.mjs';
import { pendingCloudAttachments, registerInboxAttachments, resolveChatAttachments } from './chat-attachments.mjs';
import { importPayload } from './formats.mjs';
import { BrainStore } from './store.mjs';

test('native Claude, ChatGPT and local files reach the same extractor and index', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'secondbrain-intake-'));
  const store = new BrainStore(path.join(dir, 'test.sqlite'));
  const spool = path.join(dir, 'spool');
  const inbox = path.join(dir, 'files');
  const claudeFile = 'aa0e55d7-17be-421c-b56e-c5409451bcce';
  const org = '2a50bf92-2131-4aba-8a69-309bb1494333';
  const rows = new Map([
    ['claude.txt', 'first segment\nUnique source independent text\nfinal segment'],
    ['inline.txt', 'Unique inline receipt value'],
    ['chatgpt.txt', 'Unique chat receipt value'],
    ['local.txt', 'Unique local receipt value'],
  ]);
  try {
    await fs.mkdir(spool);
    await fs.mkdir(inbox);
    const claude = importPayload(store, {
      uuid: 'claude-test', name: 'Claude capture', _secondbrain_org_uuid: org,
      chat_messages: [{ uuid: 'one', sender: 'human', text: 'Uploaded files', files: [
        { file_uuid: claudeFile, file_name: 'claude.txt', size_bytes: Buffer.byteLength(rows.get('claude.txt')), success: true },
      ], attachments: [
        { file_name: 'inline.txt', file_size: 20, extracted_content: rows.get('inline.txt') },
      ] }],
    }, { provider: 'claude' }).results[0].id;
    importPayload(store, {
      conversation_id: 'chatgpt-test', title: 'ChatGPT capture', messages: [{ id: 'one', role: 'user', text: 'Uploaded a file',
        attachments: [{ id: 'file-0123456789', name: 'chatgpt.txt', size: Buffer.byteLength(rows.get('chatgpt.txt')) }] }],
    }, { provider: 'chatgpt' });
    const [claudeCandidate] = pendingCloudAttachments(store, 'claude', 'personal');
    assert.equal(claudeCandidate.file_id, claudeFile);
    assert.equal(claudeCandidate.organization, org);
    const [chatgptCandidate] = pendingCloudAttachments(store, 'chatgpt', 'personal');
    for (const candidate of [claudeCandidate, chatgptCandidate]) {
      await fs.writeFile(path.join(spool, candidate.id + '.attachment'), rows.get(candidate.name));
    }
    await fs.writeFile(path.join(inbox, 'local.txt'), rows.get('local.txt'));
    assert.equal(await registerInboxAttachments(store, inbox), 1);
    assert.equal(await registerInboxAttachments(store, inbox), 0);
    const index = new AttachmentIndex(store);
    const outcome = await resolveChatAttachments(store, { index, roots: [], cloudInbox: spool });
    assert.equal(outcome.matched, rows.size);
    for (const asset of store.db.prepare('SELECT id,name,path,state FROM assets').all()) {
      assert.equal(asset.state, 'text-only');
      assert.equal(asset.path, null);
      assert.equal(index.read(asset.id).body, rows.get(asset.name));
    }
    assert.equal(store.search('"source independent text"').results[0].id, claude);
    assert.equal(await fs.readFile(path.join(inbox, 'local.txt'), 'utf8'), rows.get('local.txt'));
    assert.deepEqual(await fs.readdir(spool), []);
  } finally {
    store.close();
    await fs.rm(dir, { recursive: true, force: true });
  }
});
