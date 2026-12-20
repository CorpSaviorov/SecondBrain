# Optional model API: purpose, cost and alternatives

English | [Русский](MODEL.md)

SecondBrain works without a model API. A separate model can create compact, source-linked memory cards in the background without consuming the allowance of your ordinary AI subscription. API costs vary by archive size, provider and prices.

## What works without a model?

| Capability | Without a model |
| --- | --- |
| Collect ChatGPT, Claude, Codex and Claude Code sessions, mail and notes | Yes |
| Store the archive locally | Yes |
| Search the archive with morphological matching (including Russian) | Yes |
| Let supported AI clients search and read via MCP | Yes |
| Browse records, source projects and links between notes | Yes |

## What a model adds

Instead of reading hundreds of pages of original conversation, an assistant can first retrieve a short card created once per record revision:

- A two-to-three-sentence summary.
- Facts with exact supporting quotations checked against the original; unmatched evidence is discarded.
- Separation between what you said or decided and what the assistant suggested.
- Keywords and likely questions for retrieval.
- Automatic project assignment for conversations, notes and email without a source project.
- Semantic links in the graph and common topics in the overview.

The original is retained, and you should still verify important facts against it.

## Why a separate API?

Processing a large archive needs many long requests. An API model runs separately in the background and charges according to usage rather than consuming your interactive ChatGPT or Claude allowance. Consumer subscriptions do not themselves supply programmatic API access. Search and collection do not need this API.

## Cost and budget

The original development example was about 100–200 RUB/month budgeted for maintenance; a typical month was estimated at USD 0.30. An initial archive of about 1,500 records (roughly 4,000 cards) cost around USD 4.50 in one observed configuration; project assignment cost about USD 0.015. These are historical examples, not current prices, promises or universal limits.

Set the monthly spending ceiling in Settings (original default: 450 RUB). Processing pauses until the next month when the configured budget is reached; queued records remain. Paid processing will not start until model pricing is configured.

## API providers

Use an OpenAI-compatible API supporting your selected request format and structured outputs. Examples include OpenAI, OpenRouter and third-party compatible endpoints. The original Russian guide describes Tooken Club with GPT-6 Luna as one configuration; verify availability, privacy and actual prices yourself. See [setup step 8](../START_HERE.en.md).

## What is sent to the model?

Only the record being processed; for automatic projects, a short summary or title and initial text plus the list of project names. Credentials detected in conversations are masked before submission, but automated redaction cannot guarantee removal of all sensitive information. Search, collection, graphs and MCP connections do not invoke the background model. Disable it in Processing at any time.

## Run without a paid API

1. Leave the key unset. Search and original records remain available. Cards, evidence extraction, automatic projects and semantic links are absent.
2. Run a local model with [Ollama](https://ollama.com). Install a model and set the endpoint to `http://localhost:11434/v1` with Chat Completions in Settings. A capable machine (typically 16 GB RAM or more and preferably a GPU) is recommended. Small models can be slower or produce fewer valid evidence items.
3. Start without a key and add it later. New records are queued, so eligible records can be processed after you configure the model.

Start with search alone. Add optional card processing if long originals, retrieval quality or interactive context usage become a problem.
