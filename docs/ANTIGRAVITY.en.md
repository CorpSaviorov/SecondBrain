# Antigravity and SecondBrain

English | [Русский](ANTIGRAVITY.md)

## Import conversations

The Antigravity source reads local application and CLI logs on Windows. Enable Antigravity on the Sources page. Collection runs as part of the normal application cycle. To perform the initial import into a running instance, run `python app/tools/import_antigravity.py`. On older versions this registers the source for direct import; after updating the server it switches to automatic collection.

The adapter checks `~/.gemini/antigravity`, `~/.gemini/antigravity-cli` and `~/.gemini/antigravity-ide`. Session IDs are listed in `conversations`. Visible messages come from `brain/<id>/.system_generated/logs/transcript_full.jsonl`. User messages are extracted from USER_REQUEST blocks and assistant replies from the content field of completed PLANNER_RESPONSE steps. System events, internal fields and tool calls are skipped.

Each local session gets one key, `antigravity:<id>`. Step indexes preserve message order. Changes create a new revision of the existing record. If the session database exists but the full log is missing, collection waits. Conflicting copies of the same ID across directories are held for review. Coverage is limited to local profiles and available full transcripts.

## Search before answering

`python app/tools/setup_antigravity.py` checks local MCP search and configures the user's Antigravity profile. Use `--check` to preview changes or `--workspace <path>` to configure just one project. Open a new conversation after updating the profile.

The global MCP configuration is in `~/.gemini/config/mcp_config.json`. The always_on rule is in `~/.gemini/config/rules/secondbrain-first.md`. It asks Antigravity to call brain_search first and read the original with brain_get_record when necessary. The script checks tool availability by querying SecondBrain. Inspect the new conversation log to verify actual tool-call ordering.

[MCP configuration](https://antigravity.google/docs/mcp/) · [Antigravity rules](https://antigravity.google/docs/rules/)
