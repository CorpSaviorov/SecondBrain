import { BrainStore } from '../store.mjs';
import { backfillChatPdfReferences, resolveChatPdfs } from '../chat-pdf-assets.mjs';

const store = new BrainStore();
try {
  const registered = backfillChatPdfReferences(store);
  const indexed = await resolveChatPdfs(store);
  console.log(JSON.stringify({ ...registered, ...indexed }));
} finally {
  store.close();
}
