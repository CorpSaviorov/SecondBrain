import { BrainStore } from '../store.mjs';
import { backfillChatAttachmentReferences, resolveChatAttachments } from '../chat-attachments.mjs';

const store = new BrainStore();
try {
  const registered = backfillChatAttachmentReferences(store);
  const indexed = await resolveChatAttachments(store);
  console.log(JSON.stringify({ ...registered, ...indexed }));
} finally {
  store.close();
}
