# Fact history in retrieved chats

[Русский](FACT_HISTORY.md)

## Automatic extraction

A chat card can retain grounded fact candidates even when the main item list is empty. In that case the generated search terms are discarded. At validation and retrieval the system checks the source turn for conditions and retractions, and the sentence containing the quote for negations and questions. These Russian and English patterns may miss an implicit qualifier or suppress an unrelated fact. Check the original turn before relying on a candidate.

The API model that creates each chat card also proposes facts. New requests follow the current card model settings. Extraction requires no separate local LLM. Quote validation and search over saved facts run locally.

Call brain_search with `{"query":"Atlas","mode":"question","limit":8,"discover_facts":true}` or GET /api/search?q=Atlas&discover_facts=true. This opt-in response can expose additional personal details within retrieved conversations. Avoid secrets in URLs. Inspect subject, field, value, origin and evidence in fact_candidates.candidates. Check partial. Up to 24 examples from the first eight hits are returned. Use the resulting key, for example `Atlas / owner`, in a separate fact query. When both features are requested, known_on also limits candidates by message date. Only history uses as_of.

Local rules scan current user turns sentence by sentence at retrieval. They cover selected English and Russian expressions for database, budget, deadline, owner, region and personal attributes such as `self / city`, `self / employer`, `self / occupation`, `self / name` and `self / favorite color`. A report of an activity, purchase, education or preference requires source review and cannot replace a profile value. Wording and date coverage are limited.

If chat card processing is already enabled, the existing request can additionally propose up to six facts about arbitrary fields per window. They are stored in the full or part card. No extra API call or historical reprocessing is scheduled. Prompt, schema and output token usage may increase. Each proposal must have a matching revision and user message with a unique quote containing both subject and value. The field and interpretation remain unverified. These proposals carry origin card and status review. A new unsupported reading blocks a stale unambiguous answer. Inspect fact_history.review and the original source. No model proposal can overwrite a decision on its own.

## State on a date

Use `brain_search` with a broad project query such as `{"query":"Atlas","fact":"Atlas / database","as_of":"2025-02-28","known_on":"2025-03-05","limit":8}`. For GET /api/search use q instead of query. Omitting all history parameters preserves the original response.

If the owner wrote “We chose SQLite for Atlas” in January and “From 2025-02-01 we switched to Redis for Atlas” on March 5, the query returns Redis. A known_on cutoff of February 28 gives SQLite. A correction instead of a change revises the earlier statement retroactively and keeps both quotes.

Dates are inclusive calendar days at UTC+3, defaulting to today. as_of selects the effective day and known_on limits message dates. Without an explicit start, the message timestamp is used. Import dates cannot substitute for missing message dates. The since filter can exclude older sources before reconstruction.

## Explicit notation

Use one standalone user turn per event. For any field, use `Atlas / owner = Ari`, `Change: From 2025-02-01 Atlas / owner = Rae`, `Correction: Atlas / owner = Mika` or `Revoke: Atlas / owner`. Corrections target the preceding event for the same key in the same chat. A correction with an explicit date requires one matching start day. Limited English and Russian templates cover database, budget, storage and cache, including “Atlas budget is 500 EUR” and “Atlas: use Redis for cache”. Values compare literally.

## Reading fact_history

Only stated supplies a single reported value. For conflict, cite competing values and dates. Revoked means the value ended. Unknown means no recognized state on that day. For review, inspect warnings and review excerpts. Check event evidence against brain_get_record using id, offset and revision. Intervals use UTC timestamps with inclusive start and exclusive end. References into events, including corrects and corrected_by, are zero-based.

Reconstruction uses current revisions of up to eight returned chats, 2 MiB of serialized messages per chat and 24 recognized events. Only user turns qualify. Filtering, missed wording and unreturned chats can hide changes. The message cutoff is not a historical snapshot of the database. No new persistent tables, writes to source records or additional model calls are required.
