# START HERE: installing SecondBrain

English | [Русский](START_HERE.md)

This guide is written for a local AI installation assistant or a user following the steps. Windows 10/11 is the primary desktop target. The core is portable; see [remote and Linux deployment](docs/REMOTE.en.md).

## Rules

Ask the user which sources and integrations they want. Explain installation and remote access before making system changes; get approval where required. The user enters credentials, authorizes logins and confirms OAuth codes directly, never in a chat. Do not copy private logs, databases or secrets to a repository or external service. Do not overwrite or delete the user's existing archive. Test with fictional data, not the live store.

## Step 1. Environment and location

Use a short installation path (for example Documents\SecondBrain). Very long Windows paths can break Electron. Check versions:

    node --version
    python --version

Node.js 24+ and Python 3.10+ are required. If missing, with user approval:

    winget install OpenJS.NodeJS.LTS
    winget install Python.Python.3.12

Restart the terminal if PATH changes. Optionally install pypdf for PDF extraction:

    python -m pip install pypdf

## Step 2. Packages and unit tests

From the repository root:

    npm run setup
    npm test

Setup includes the mail dependencies and Electron account login helper (a significant download). Tests must pass before moving on.

## Step 3. Demo verification

    npm run check

The check creates a temporary database with fictional records and exercises the complete local workflow. It must report success. Do not use the person's store for this check.

## Step 4. Start and optional Windows startup

For manual use:

    npm start

Open http://127.0.0.1:8877. If automatic startup is desired, register the scheduled task:

    powershell -NoProfile -ExecutionPolicy Bypass -File app\Install-SecondBrain-Startup.ps1

Check the service:

    Invoke-RestMethod http://127.0.0.1:8877/api/stats | Select-Object app,sources

The app field must be secondbrain-local-v1. Existing local Codex and Claude Code sessions in %USERPROFILE%\.codex and %USERPROFILE%\.claude\projects are collected automatically.

## Step 5. Connect local assistant clients (MCP)

Streamable HTTP at http://127.0.0.1:8877/mcp, loopback only, no local authorization.

    claude mcp add --transport http --scope user secondbrain http://127.0.0.1:8877/mcp
    codex mcp add secondbrain --url http://127.0.0.1:8877/mcp

For Cursor and similar clients add a server named secondbrain with URL http://127.0.0.1:8877/mcp. Give the user the prompt in [AI guide section 0](AI_GUIDE.en.md) to add to their client instructions (CLAUDE.md or AGENTS.md). Restart the client. Verify brain_overview, brain_search and brain_get_record are available; brain_overview returns totals.

## Step 6. Sources

The UI currently uses Russian labels; the English descriptions below include the relevant original labels. Enable only the requested sources.

| Source | Setup |
| --- | --- |
| Codex and Claude Code | Local sessions automatically collected every 15 minutes. |
| ChatGPT and Claude account chats | Sources (Источники) → provider → Account login (Вход в аккаунт) → Sign in (Войти в …). The user signs in personally in the dedicated window, then clicks Check login (Проверить вход). Initial batch collection followed by incremental read-only sync every 15 minutes. |
| Obsidian or Markdown | Sources → Obsidian → Source folders (Папки источника); default Documents\Obsidian Vault. Or set BRAIN_OBSIDIAN_ROOT. Read only; no mirrored copy to notes. |
| Gmail or Yandex Mail | Sources → provider → Open connection (Открыть подключение). The user creates an app password and enters it and their address in the dashboard. Read-only IMAP; optional date filter. |
| Antigravity | Enable local transcript source; see [Antigravity](docs/ANTIGRAVITY.en.md). |
| ChatGPT Dots | Experimental import; requires an authorized message producer. See [Dots](docs/DOTS.en.md). |
| Telegram (optional) | User creates a bot and enters its token under Sources → Telegram → Bot and chats (Бот и чаты). Save and check (Сохранить и проверить), send /start and confirm the six-digit code. See [Telegram](docs/TELEGRAM.en.md). No bot is preconfigured. |
| Historical exports | Use provider's official data export; unpack then run npm run import -- "<export folder>" or dashboard Import JSON (Импорт JSON). Telegram Desktop export must use JSON. Repeated imports deduplicate. |

Verify providers in /api/stats. Check account source status and search for a known conversation with brain_search.

## Step 7. Cloud ChatGPT / Claude access (optional gateway)

Only if requested. Tailscale Funnel publishes the read-only OAuth gateway on 8787; dashboard/API on 8877 and private control 8788 must never be published. The computer must remain online.

1. Install Tailscale; the user signs into their own account and enables HTTPS/Funnel when prompted.

       winget install Tailscale.Tailscale

2. Configure and verify the gateway.

       npm run setup:gateway
       npm run check:gateway
       npm run gateway:setup
       powershell -NoProfile -ExecutionPolicy Bypass -File gateway\Install-Gateway-Startup.ps1
       tailscale funnel --bg 8787

   Check npm run gateway:status returns 200, and https://<host>.<tailnet>.ts.net/healthz returns ok:true from a different network.

3. The user creates a connector named SecondBrain with OAuth and URL https://<host>.<tailnet>.ts.net/mcp. In Claude web, Settings → Connectors → Add custom connector. In ChatGPT web, Settings → Apps → Advanced settings → Developer mode → Create (if available). In ChatGPT desktop, use Integrations/Plugins → Add → Add custom MCP server (HTTP URL, OAuth), not a command or plugin archive. Menu names and plan availability can change.

4. Within 10 minutes of Connect, run:

       npm run gateway:approve

   The user compares the terminal and browser codes and personally confirms. Never approve for the user. Authorization lasts 90 days. Revoke all connections when explicitly requested with:

       node gateway/control.mjs revoke-all

5. Disable competing note search connectors if requested, rather than deleting them. Add the [persistent AI prompt](AI_GUIDE.en.md) to the client's instructions.
6. In a new conversation, enable the connector and call brain_overview. Verify tool_called in gateway/private/events.jsonl. If the client cached an old tool list, reconnect the connector and repeat owner approval.

## Step 8. Optional model cards

Collection, search, graph and MCP work without a model key. Cards require an independently configured API (or local compatible model). Read [model guide](docs/MODEL.en.md). Enter the key in Settings (Настройки) → Luna model (Модель Luna), not in chat. Check connection before enabling Processing (Обработка).

The original guide uses Tooken Club with API endpoint https://tooken.club/v1, model gpt-6-luna, low reasoning, Responses format. This is an example, not a requirement or current price guarantee. For its balance-coefficient billing, use the provider's current coefficient, calculate RUB per million units from the actual top-up, set safety margin (original default 1.25), monthly ceiling (original default 450 RUB) and current RUB/USD conversion. Processing will not start without valid cost inputs.

Other OpenAI-compatible endpoints can use input/output prices in USD per million tokens. For local Ollama use http://localhost:11434/v1 and Chat Completions. Test one record; then enable background processing. Verify the queue decreases and brain_search returns summary and atoms.

## Step 9. Installation handoff

Report the dashboard address and shortcut, enabled sources and counts, connected local and cloud clients, whether card processing is enabled, model and budget if applicable, and data location (store/ next to this guide). Never publish store/. Link the [remote guide](docs/REMOTE.en.md).

## Troubleshooting

| Symptom | Action |
| --- | --- |
| node:sqlite test error | Upgrade to Node.js 24+. |
| Electron V8 startup snapshot error | Move to a shorter path and run npm run setup:cloud. |
| Account login window not installed | npm run setup:cloud. |
| Account source requests verification | User opens login window, completes verification, clicks Check login. |
| Port 8877 occupied | Check /api/stats; do not kill unknown processes. Set BRAIN_PORT if appropriate. |
| MCP tools missing | Restart client and verify /api/stats. |
| OAuth approval timed out | Restart connection and approve within ten minutes after matching codes. |
| Public gateway unavailable | tailscale funnel status should show proxy http://127.0.0.1:8787. Check HTTPS/Funnel and host. |
| Client sees obsolete brain_* tools | Recreate connector and approve again; open a new chat. |
| Assistant searches unrelated notes | Configure the persistent prompt; disable redundant connectors if desired. |
| Local MCP visible only in coding mode | Cloud chat needs public OAuth gateway; localhost is not reachable by the cloud service. |
| Gateway host changed | Reconfigure gateway; if old authorization needs reset, obtain owner consent before removing gateway/private/state.json; recreate connections. |
| Telegram issue | See [Telegram troubleshooting](docs/TELEGRAM.en.md). |
| Broken Cyrillic in Git Bash curl | Use PowerShell Invoke-RestMethod or Node fetch. |
| PDF search missing | Install pypdf and see [attachments](docs/ATTACHMENTS.en.md). |
| No Windows notifications | Settings → Windows notifications → Test notification; check OS permissions and Do Not Disturb. |
| Auto-projects stalled | Projects → Automatic projects (Автопроекты); check API key, enabled processing and budget. Runs every 10 minutes or on demand. |
| Model provider unreachable | Record stays queued; three failures within 30 minutes pause processing for 15 minutes. Check network and provider balance if persistent. |
