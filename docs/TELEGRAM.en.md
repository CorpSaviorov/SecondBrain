# Telegram to SecondBrain (optional)

English | [Русский](TELEGRAM.md)

This is an optional integration; there is no preconfigured bot. Messages you send or forward to your own bot, or to a confirmed group/channel containing it, become searchable records alongside chats, mail and notes.

SecondBrain polls Telegram; no public address, domain or Tailscale is required. Only confirmed chats are saved. A six-digit confirmation code is sent to the chat and entered in the dashboard. Each chat/day is one record; new messages and edits update it. Forwarded messages retain the original date and source label. Documents, photos, voice and video up to the supported Telegram bot download limit (20 MB in this implementation) are attachments; PDF/DOCX/XLSX text is searchable. Oversize files are noted by name. The token is stored in store/secrets/telegram-bot.json, not exposed to the UI or AI responses.

## Setup

### 1. Create your own bot

1. Open the verified @BotFather account in Telegram; press Start and send /newbot.
2. Choose a display name, then a unique Latin username ending in bot.
3. Save the API token privately. Never share it in AI chats or with anyone else.

Use a separate bot for SecondBrain: only one program may consume its polling updates at a time.

### 2. Configure SecondBrain

Open http://127.0.0.1:8877 → Sources (Источники) → Telegram → Bot and chats (Бот и чаты). Enter the token and click Save and check (Сохранить и проверить). The source enables once the connection is verified.

### 3. Confirm a chat

Direct: send /start to the bot; it replies with a six-digit code. Enter it under Pending confirmation (Ждут подтверждения) on the Telegram source card and press Confirm (Подтвердить). The list refreshes every five seconds.

Group: add the bot. To see all messages, either grant necessary administrator privileges or use BotFather's /setprivacy → Disable, then remove and re-add the bot. Send a message and confirm the code. Tell participants that their messages will be archived.

Channel: add the bot as an administrator, publish a post and confirm the code.

### 4. Check

Send /status in the confirmed chat to see today's saved-message count. Ask your connected assistant to find something you forwarded today.

## Older chat history

The bot only receives new messages. In Telegram Desktop, open the chat → menu → Export chat history; use JSON, not HTML. Exported media files are not imported by this adapter; their names are retained. For all chats, open Settings → Advanced → Export Telegram data → JSON. Enable the Telegram source by saving a token and run:

    npm run import -- "C:\path\to\export"

Export and bot messages from the same chat and day merge into one record; repeated imports do not duplicate them.

## Troubleshooting

| Symptom | Action |
| --- | --- |
| Invalid token format | Copy the entire token without surrounding text. |
| Telegram rejects token | Check BotFather → /mybots → API Token; it may have been revoked or the bot deleted. |
| Webhook active | Use a separate bot. Disable the webhook only if no other service needs it. |
| Another poller in use | Stop the other program/instance or use a different bot. |
| Cannot reach api.telegram.org | Check network access on the host running SecondBrain. |
| Rate limit | Wait; the poller retries automatically. |
| No code received | Check that the source and local service are running; check the last Telegram check and send another message. |
| Invalid or expired code | Codes expire after 30 minutes. Send a new message. |
| Only group commands saved | Disable privacy mode and re-add the bot, or configure the appropriate admin privileges. |
| Messages before confirmation missing | Expected: resend or import an export. |
| Host offline for more than a day | Undelivered bot messages may expire; import the missing history. |
| File exceeds download limit | Save it manually and place it in an appropriate local source folder. |
| Deleted Telegram message remains | Bots do not receive ordinary deletion notifications; remove the record locally if needed. |
| Bot removed from group | Re-add and reconfirm; existing records remain. |
| Group changes to supergroup | Confirmation is migrated automatically. |
| Import asks to enable Telegram | Configure the token first. |
| Export cannot be parsed | Export JSON, not HTML. |
| Stop archiving a chat | Telegram card → Connected chats (Подключённые чаты) → Disconnect (Отключить). Existing records remain. Turn off the source to stop all Telegram collection. |

## Security

A token grants control over your bot. If exposed, revoke it in BotFather and replace it in the dashboard. The bot cannot read unrelated private chats. Messages traverse Telegram's servers. Obtain consent before archiving messages from other people.
