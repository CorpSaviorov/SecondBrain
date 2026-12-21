# Optional local semantic retrieval

[Русский](SEMANTIC.md)

Experimental and off by default. Once enabled, choose «По смыслу» for semantic retrieval or «Гибридный» for hybrid in Records. Try finding «Починили велосипед в мастерской» with `bicycle repair`. Prefer strict matching for exact identifiers.

## Setup

Place [model_quantized.onnx](https://huggingface.co/Xenova/paraphrase-multilingual-MiniLM-L12-v2/resolve/2c4055b12046f11709e9df2c122e59ffbdc2f900/onnx/model_quantized.onnx) and [tokenizer.json](https://huggingface.co/Xenova/paraphrase-multilingual-MiniLM-L12-v2/resolve/2c4055b12046f11709e9df2c122e59ffbdc2f900/tokenizer.json) directly inside `sb-model` next to the repository. Allow 129 MiB plus a dedicated Python environment. The worker checks both SHA-256 digests in `app/python/semantic.py` at startup. The server never downloads the files.

The [base model](https://huggingface.co/sentence-transformers/paraphrase-multilingual-MiniLM-L12-v2) lists Apache-2.0. The [ONNX conversion](https://huggingface.co/Xenova/paraphrase-multilingual-MiniLM-L12-v2) does not identify a separate license in its card. The weights, tokenizer and Python packages are distributed separately.

PowerShell example from the repository root with Python 3.12. To try it on a copy set `BRAIN_DB` to the test database before starting. Otherwise the server opens your usual database. Linux users can create the environment with `python3.12 -m venv ../sb-venv`, use `../sb-venv/bin/python` and export the same variables with absolute paths. Installation is needed only once.

```powershell
py -3.12 -m venv ..\sb-venv
..\sb-venv\Scripts\python.exe -m pip install numpy==2.5.5 onnxruntime==1.32.0 tokenizers==0.23.3
$env:BRAIN_SEMANTIC_PYTHON = (Resolve-Path ..\sb-venv\Scripts\python.exe).Path
$env:BRAIN_SEMANTIC_DIR = (Resolve-Path ..\sb-model).Path
npm start
```

Check `semantic` in `GET /api/stats` for state, model, processed and indexed counts and raw vector bytes. On failure check paths, versions and file hashes, then restart. Remove `BRAIN_SEMANTIC_DIR` and restart to disable.

## Interpreting results

- Use `{"query":"bicycle repair","mode":"hybrid"}` with MCP brain_search. Both `/api/search` and `/api/records` accept the same modes with `q`. Default is `strict`. Modes `semantic` and `hybrid` accept up to 512 characters.
- Check `search_mode` and `semantic_status`. Expect `ready` or partial coverage during `building`. With no vectors yet, on errors (`unavailable`), with an empty index (`empty`) or for double quotes and ` || ` alternatives (`literal`), the server uses BM25 question mode. Generative `model_calls` remain zero. `local_embeddings` indicates whether a local query vector was used.
- Cosine similarity is not a probability. A `basis: "semantic_window"` preview is context. Verify the revision, speaker, date and wording with brain_get_record. Say when evidence is insufficient.
- Input covers current notes, email bodies and user/assistant turns. Attachments and verified cards remain lexical. The worker takes the first 2048 UTF-16 units and, for longer records, the final 480. Only the first 128 tokens per window reach the model. The middle may be missed.
- Exact scanning selects up to 20 neighbors after filtering. Hybrid sums reciprocal one-based ranks over the first 20 results per channel, keeping other lexical matches. Similarity below 0.35 can rerank an existing lexical candidate but cannot add a source. Recent sorting prioritizes date.

## Resources and lifecycle

A local CPU worker uses standard streams. Background indexing covers the entire open archive including service mail. Retrieval applies the visibility filters. MCP clients retain their existing access and receive result excerpts.

Enabling this feature creates a persistent `semantic_cache` table and two triggers in the main SQLite database. Vectors are sensitive and travel with archive backups. Disabling the model preserves the cache. Source deletion and revision changes invalidate the corresponding rows even while disabled. A model version change rebuilds incompatible vectors.

With an up-to-date cache, startup and lexical searches leave Python stopped. The model loads for semantic or hybrid queries and for background batches of up to eight missing or changed records. Initial indexing covers the entire archive. The worker exits five minutes after the last computation completes. Allow for cold start latency on the next request. Check `semantic.worker_running` and `semantic.idle_seconds` in `GET /api/stats`. The index stays ready while the worker is unloaded.

Allow extra disk space. Each vector costs 1536 bytes before table overhead, with two vectors for long documents. Budget separately for the Python worker. Scans are linear. Revision checks reject stale vectors from external edits. After initial indexing, changes are polled about every five seconds. Local deletes invalidate vectors in the same transaction. Measure large archives on a copy first.
