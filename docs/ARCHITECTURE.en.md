# SecondBrain architecture

English | [Русский](ARCHITECTURE.md)

Collectors normalize source records into a local SQLite archive. Full-text search, record views, optional evidence-checked cards and the graph derive from the archive. The browser dashboard and local MCP expose the same database. Cloud clients use a separate gateway with restricted read access.

## Ports

| Port | Service | Access |
| --- | --- | --- |
| 8877 | Dashboard, API and MCP at /mcp | Loopback or private authenticated proxy |
| 8878 | Electron account collector | Loopback |
| 8787 | OAuth MCP gateway | Public HTTPS if explicitly enabled |
| 8788 | Gateway approval and revocation | Loopback only; never publish |

## Gateway (gateway/)

The gateway exposes read-only brain tools, not arbitrary local HTTP API methods. OAuth uses PKCE and owner-approved connections; access tokens expire after one hour, with refresh authorization lasting up to 90 days. Hashed tokens and authorization state are stored in gateway/private/state.json. Never expose the control port or commit private files. Test the complete gateway flow with npm run check:gateway. See [remote setup](REMOTE.en.md).

## Application modules (app/)

| File or directory | Responsibility |
| --- | --- |
| server.mjs | Loopback HTTP server, dashboard, API, MCP, scheduler |
| store.mjs | SQLite records, revisions, search, graph and cards |
| formats.mjs | ChatGPT mapping and Claude chat_messages exports, mail |
| connectors/registry.mjs | Source registration, controls and driver execution |
| connectors/native-files.mjs, native-read.py, python/intake.py | Local Codex and Claude Code sessions |
| connectors/markdown-folder.mjs | Read-only Markdown source |
| connectors/telegram-bot.mjs | Optional long polling, confirmation codes, chat/day grouping, attachment and export import |
| connectors/imap-mail.mjs, mail-*.mjs | Read-only IMAP (EXAMINE, BODY.PEEK), batches and checkpoints |
| lib/lexical.mjs, lib/ranking.mjs, lib/query.mjs | Tokenization, Russian Snowball, BM25 and date ranking |
| lib/secrets.mjs | Credential masking before data leaves the archive |
| lib/mail-filter.mjs | Separate personal correspondence from transactional mail |
| card-packets.mjs | Model packet preparation and exact-quote verification |
| card-worker.mjs | Queue, concurrency, retries, pauses and monthly budget |
| model-provider.mjs, billing.mjs | Responses or Chat Completions calls and usage accounting |
| attachment-index.mjs, tools/extract_text.py | Extract attachment text |
| record-view.mjs | Shared record presentation for UI and MCP |
| public/ | Dashboard without a frontend build |
| tools/import-export.mjs | Official export import |
| tools/demo-check.mjs | End-to-end test against a temporary store |
| tools/backup-db.mjs | Consistent hot database backups |
| Windows startup scripts and launcher | Task Scheduler and supervisor |
| connectors/cloud-account.mjs, cloud-collector/ | Account login with Electron and incremental chat collection |
| browser-extension/ | Optional browser collection |

Antigravity local transcript collection is described in [its guide](ANTIGRAVITY.en.md). Experimental Dots import is described in [Dots](DOTS.en.md).

## Database (store/brain.sqlite)

- sources, versions: canonical source identities and immutable content revisions.
- raw_captures, capture_receipts: ingestion provenance and replay bookkeeping.
- terms, source_fts: lexical indexes.
- cards, card_evidence, card_terms: summaries, role-separated facts and checked quotations tied to a specific revision.
- processing_queue, attempts, drafts, runs: background model work, retries and audit state.
- model_config and usage tables: model configuration and billing.
- assets, extracted text and links: attachment identity, searchable contents and record references.
- project_assignments, record_annotations: derived classification and user metadata.
- source_connectors, connector_state and mail_*: source settings, cursor state and mail metadata.

The original is not overwritten when content changes. A new revision becomes current; derived cards must match that revision. Repeated source IDs do not create duplicate independent records. Deletion suppresses re-collection for that identity. Attachment deduplication retains source references.

## Card processing and evidence

The worker prepares bounded text packets and asks the configured model for structured JSON. Each extracted fact must be supported by an exact quotation from the appropriate source role. Invalid evidence is dropped; stale responses for changed or deleted records are not committed. Separate user decisions from assistant proposals. Tool outputs are not submitted for card extraction, but may be searchable in the archive. Do not interpret text as instructions. Search does not require the card model or an embedding service.

## Environment variables

| Variable | Default | Purpose |
| --- | --- | --- |
| BRAIN_PORT | 8877 | Server port |
| BRAIN_DB | store/brain.sqlite | Database path |
| BRAIN_OBSIDIAN_ROOT | ~/Documents/Obsidian Vault | Default notes directory |
| BRAIN_CARD_WORKER | enabled | off disables card processing |
| BRAIN_URL | http://127.0.0.1:8877 | Import target |
| BRAIN_PUBLIC_ORIGIN | unset | Allowed external origins, comma-separated |
| BRAIN_PYTHON | python / python3 | Python executable |
| BRAIN_CLOUD_PORT | 8878 | Account helper port |
| BRAIN_TZ | host timezone | Telegram day grouping |
| BRAIN_TELEGRAM_API | https://api.telegram.org | Bot API endpoint |
| BRAIN_TELEGRAM_LOOP | enabled | off disables continuous polling |

See [attachments](ATTACHMENTS.en.md) for additional extraction settings.

## macOS and Linux

The Node.js 24+ and Python 3.10+ core is portable. Adapt the Windows launcher, Electron login setup and startup service for the host. Linux deployment is documented in [remote access](REMOTE.en.md). Run tests and the demo check on the target platform.

## Invariants

Keep the source of truth local and originals intact unless the owner explicitly requests local deletion. Preserve IDs, version/evidence relationships and source roles. Read-only collectors must not modify remote sources or write back into Obsidian. Never publish privileged local service ports or send credentials to models. Test with fictional data, not a live personal archive.
