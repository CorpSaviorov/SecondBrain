# SecondBrain

**Your AI memory, across models. Your data, on your machine.**

English | [Русский](README.ru.md)

You spend months working with an AI assistant. It learns about your projects, clients, plans and decisions. Then you switch models, lose access to an account, or start a new chat. Suddenly you have to explain everything again.

SecondBrain is an open-source, local-first memory system for AI assistants. It collects conversations, notes, emails and documents into a searchable database and makes that knowledge available through the Model Context Protocol (MCP).

Use it for software projects, running a business, learning or simply managing several parts of your life.

## Why SecondBrain?

- **Keep context across AI tools.** Bring your past work into a new conversation without repeating your story.
- **Remember decisions and their sources.** Ask why a choice was made, what you promised a client, or where you left off. Retrieve the original dated record.
- **Collect automatically.** Supported connectors run in the background once configured. Use your normal tools as usual.
- **Search without paying for inference.** Local SQLite and BM25 full-text retrieval work without an LLM API key. English and Russian are supported. Try [optional local semantic and hybrid search](docs/SEMANTIC.en.md) for cross-language queries.
- **Own your archive.** The database, index and collected files are stored locally. Notes can be imported from Obsidian without mirroring the database back to it.
- **Keep facts grounded.** Optional AI-generated memory cards connect summaries and extracted facts to evidence. Review original records when accuracy matters.

## Supported sources

| Source | Collection method |
| --- | --- |
| ChatGPT and Claude | Account connection through a dedicated browser; periodic collection |
| Codex and Claude Code | Local session files |
| Antigravity | Local text transcripts; [setup](docs/ANTIGRAVITY.en.md) |
| ChatGPT Dots | Experimental local snapshot or incremental text import; [setup](docs/DOTS.en.md) |
| Obsidian / Markdown | Read-only import from a selected notes folder |
| Gmail and Yandex Mail | Read-only IMAP collection |
| Documents and attachments | Common text formats; optional local OCR and speech recognition |
| Telegram | Optional user-configured bot; [setup](docs/TELEGRAM.en.md) |

Dots support requires an authorized way to obtain original messages with stable IDs. The importer is implemented and tested; automatic retrieval from the Dots service is not built in. Attachments and alternative branches are not included in the Dots text adapter.

## How it works

```mermaid
flowchart TD
    A["AI chats and sessions"] --> B["Local collectors"]
    C["Notes, email and files"] --> B
    B --> D["SQLite archive and search index"]
    D --> E["Local dashboard"]
    D --> F["MCP: search and read"]
    F --> G["Your AI assistants"]
```

Search returns relevant records; open the original for evidence, dates and context. Optional background processing creates searchable memory cards and groups records by project. The assistant can retrieve your context before answering.

## Quick start

The main desktop setup targets Windows 10/11. The core also runs on macOS and Linux, but browser collection and automatic startup need platform-specific setup.

Requirements: Node.js 24+ and Python 3.10+.

```sh
git clone https://github.com/CorpSaviorov/SecondBrain.git
cd SecondBrain
npm run setup
npm test
npm run check
npm start
```

Open [http://127.0.0.1:8877](http://127.0.0.1:8877) to see the dashboard and connect your sources. The demo check uses fictional data in a temporary database.

Use Claude Code, Codex or another agent with local file access to help with installation. See the [detailed setup guide](START_HERE.en.md) for all components and verification steps.

### Connect your AI assistant

With the server running, connect Claude Code or Codex via MCP:

```sh
claude mcp add --transport http --scope user secondbrain http://127.0.0.1:8877/mcp
codex mcp add secondbrain --url http://127.0.0.1:8877/mcp
```

Other MCP clients can use the same local endpoint. For web-based ChatGPT and Claude, the optional gateway supports OAuth and owner-approved, read-only access. Read the [remote access guide](docs/REMOTE.en.md) before enabling it. Connector availability depends on the client and subscription.

A useful assistant instruction:

> Before answering questions about my projects, clients, plans or past decisions, search SecondBrain with brain_search. Read the original record with brain_get_record when needed. Use brain_overview for a high-level map. Cite the source and date, and say when evidence is missing.

## Privacy and limitations

- Local storage is the default. Do not commit the store/ directory, credentials or personal logs.
- Account collectors depend on the providers' web interfaces. Changes can interrupt collection; the official export importer is a fallback.
- Collection and search work without a paid LLM API key. Optional automatic cards need a separately configured model API and may transmit relevant record content to that provider. Review the settings before enabling it.
- Remote MCP access sends retrieved context to the connected AI client. Only enable remote access if you need it and trust the client.
- Search and extraction are imperfect. Check the original source for important decisions. Dots imports require a trusted message producer and cannot independently prove that every message was supplied.
- The desktop UI is currently in Russian. Setup and documentation are available in English and Russian; UI localization is welcome through contributions.

## Documentation

[English / Русский documentation index](docs/README.md)

## Contribute

Issues, bug reports and pull requests are welcome. Use the fictional data in demo/ when reproducing problems. Please never include personal chat logs, credentials or databases in an issue or pull request.

- [Report an issue or suggest an integration](https://github.com/CorpSaviorov/SecondBrain/issues)
- [Browse the source](app/)
- [Russian README](README.ru.md)
- [Architecture](docs/ARCHITECTURE.en.md)

If keeping your AI memory independent of a single provider matters to you, consider starring the project.

## License

[MIT](LICENSE)
