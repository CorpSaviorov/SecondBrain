# Fact history in retrieved chats

[Русский](FACT_HISTORY.md)

Use `brain_search` with a broad project query such as `{"query":"Atlas","fact":"Atlas / database","as_of":"2025-02-28","known_on":"2025-03-05","limit":8}`. For GET /api/search use q instead of query. Omitting all history parameters preserves the original response.

If the owner wrote “We chose SQLite for Atlas” in January and “From 2025-02-01 we switched to Redis for Atlas” on March 5, the query returns Redis. A known_on cutoff of February 28 gives SQLite. A correction instead of a change revises the earlier statement retroactively and keeps both quotes.

Dates are inclusive calendar days at UTC+3, defaulting to today. as_of selects the effective day and known_on limits message dates. Without an explicit start, the message timestamp is used. Import dates cannot substitute for missing message dates. The since filter can exclude older sources before reconstruction.

## Explicit notation

Use one standalone user turn per event. For any field, use `Atlas / owner = Ari`, `Change: From 2025-02-01 Atlas / owner = Rae`, `Correction: Atlas / owner = Mika` or `Revoke: Atlas / owner`. Corrections target the preceding event for the same key in the same chat. A correction with an explicit date requires one matching start day. Limited English and Russian templates cover database, budget, storage and cache, including “Atlas budget is 500 EUR” and “Atlas: use Redis for cache”. Values compare literally.

## Reading fact_history

Only stated supplies a single reported value. For conflict, cite competing values and dates. Revoked means the value ended. Unknown means no recognized state on that day. For review, inspect warnings and review excerpts. Check event evidence against brain_get_record using id, offset and revision. Intervals use UTC timestamps with inclusive start and exclusive end. References into events, including corrects and corrected_by, are zero-based.

Reconstruction uses current revisions of up to eight returned chats, 2 MiB of serialized messages per chat and 24 recognized events. Only user turns qualify. Filtering, missed wording and unreturned chats can hide changes. The message cutoff is not a historical snapshot of the database. No new persistent tables, writes to source records or additional model calls are required.
