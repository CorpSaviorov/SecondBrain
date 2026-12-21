# Changelog

English | [Русский](CHANGELOG.md)

## Unreleased

- In question mode MCP returns up to two verbatim excerpts per matching conversation with speaker role, message ID, dialogue offset and source revision.
- Local search supports full questions in Records, HTTP and MCP via `mode=question`. Strict matching remains the default. Unquoted queries load full texts only for the selected page. Compare modes on public LongMemEval S with `node app/tools/benchmark-search.mjs path-to-dataset.json`.
- Imports reject an existing ID owned by a different source. Undated revisions are archived when the current version has a known date. Reimporting the same version without a date preserves the existing date.
- First-time imports skip a redundant FTS5 scan. Updates still replace the previous indexed text.

- Experimental Dots snapshot and incremental text import with stable message IDs, replay protection and a read-only preview. Requires a separate authorized way to obtain messages.
- Local Antigravity transcript collection and memory-first MCP configuration.
- Improved Obsidian note dates and last-30-days record statistics.
- English-first documentation with Russian README retained.

## In development

- Duplicate attachments share extracted text and reuse successful extraction of identical files. Existing duplicate text is consolidated without losing references.
- Unified attachment processing for ChatGPT, Claude, email, Telegram and a local folder. More Office formats, local OCR and audio/video transcription with timestamps. Results are available through existing brain_search and brain_get_record tools. PDFs with complete extracted text use compact storage.

## 1.4.0 — December 7, 2026

- Searchable PDFs from ChatGPT account collection and Claude files located in Downloads or Inbox by exact name and size. Extracted text is retained; temporary ChatGPT downloads are deleted and original user files are untouched. For existing chats, run `node app/tools/backfill-chat-pdfs.mjs`.
- Deleted ChatGPT or Claude chats no longer stop collection with repeated 404 errors. Retry after a day or when the chat changes.
- Records previously deleted from SecondBrain are skipped if their original chats update.
- Mail connection failures now report a network error, log its reason code and stop scanning other folders for that pass.

## 1.3.0 — December 4, 2026

- Delete a record from SecondBrain through the record card. Revisions, cards, index data and local attachments are removed; the original is untouched and will not be collected again. For batch operations run `node app/tools/record-deletion.mjs plan.json` (preview by default, `--apply` to execute). A redact operation replaces specified words with a deletion marker, including on re-collection.
- Automatic project assignment resumes after an empty run.
- Model responses are discarded if the corresponding record changes or is deleted during processing.

## 1.2.0 — November 27, 2026

- Two Liquid Glass themes (dark Graphite and Day Glass), smooth animations and loading indicators without refresh flicker.
- Faster record, graph, list and filter views.
- Automatic assignment of ungrouped records to projects based on their summaries.
- Windows notifications for source login/collection issues, paused processing, budget limits, review items, backups, gateway access, disk space and startup failures.
- RUB display and input for spending and the monthly budget.
- Provider network failures no longer send records to manual review; faster ChatGPT history checks; old drafts and database journal growth addressed.
- [Optional API model guide](docs/MODEL.en.md).

## 1.1.0

- First public release: ChatGPT, Claude, Codex, Claude Code, email, notes and Telegram collection; Russian morphological search; evidence-checked cards; MCP and gateway for ChatGPT and Claude.
