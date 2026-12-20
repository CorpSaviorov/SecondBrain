# Attachments

English | [Русский](ATTACHMENTS.md)

## Add a file

Supported account collectors can fetch available chat attachments, while email and the optional Telegram bot supply attachments from their own sources. The cloud collector processes up to three files per pass with a 60 MiB limit. For local files use Inbox/Files (up to 512 MiB) or set BRAIN_ATTACHMENT_INBOX. Backfill existing chat PDF references with:

    node app/tools/backfill-chat-pdfs.mjs

Do not delete or rename user originals automatically. The application deduplicates identical content by hash and format and preserves every record's reference to it. Successful text extraction can be reused. Extracted text is indexed in SQLite and the relevant portions are returned through brain_search and brain_get_record. Keep the database and asset directory together when transferring or backing up the archive.

## Formats and settings

| Content | Requirements and coverage |
| --- | --- |
| PDF | Python and pypdf. Scanned pages require Tesseract and PyMuPDF or Poppler (pdftoppm). |
| DOCX, XLSX, PPTX, DOCM, XLSM, PPTM | Text, tables, captions, cell values/formulas, slides and speaker notes. Macros are not executed. |
| DOC, XLS, PPT, ODT, ODS, ODP | LibreOffice conversion; specify soffice with BRAIN_SOFFICE if necessary. |
| TXT, MD, CSV, TSV, HTML, JSON, XML, YAML, SRT, VTT | Text; table rows and fields receive searchable labels. |
| PNG, JPEG, GIF, WEBP, BMP, TIFF, HEIC | Tesseract with language data and suitable codec support. BRAIN_TESSERACT specifies executable; BRAIN_OCR_LANG defaults to rus+eng. |
| MP3, WAV, M4A, AAC, OGG, OPUS, FLAC, WMA; MP4, MOV, MKV, WEBM, AVI, M4V | FFmpeg, whisper-cli and Whisper model. Set BRAIN_FFMPEG, BRAIN_WHISPER and BRAIN_WHISPER_MODEL as needed. BRAIN_WHISPER_LANGUAGE defaults to automatic language detection. Video OCR samples every 5 seconds by default (BRAIN_VIDEO_OCR_SECONDS). Supported tdrz models can mark speaker changes. |

Partial or failed extraction is reported; missing tools, unsupported codecs, password-protected documents and low-quality scans may prevent accurate reading. Searchable text is not a substitute for checking the source. Store and protect assets and the SQLite database together.
