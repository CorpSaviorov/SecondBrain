"""Extract searchable text with source locations. Process each attachment independently."""

import csv
from html.parser import HTMLParser
import importlib.util
import io
import json
import posixpath
from pathlib import Path
import re
import sys
from tempfile import TemporaryDirectory
import xml.etree.ElementTree as ET
import zipfile

_spec = importlib.util.spec_from_file_location("secondbrain_extract_media", Path(__file__).with_name("extract_media.py"))
media = importlib.util.module_from_spec(_spec)
_spec.loader.exec_module(media)

TEXT = {"md", "txt", "log", "json", "xml", "yaml", "yml", "js", "ts", "py", "css", "sql", "srt", "vtt"}
TABLE = {"csv", "tsv"}
HTML = {"html", "htm"}
OFFICE = {"docx", "xlsx", "pptx", "docm", "xlsm", "pptm"}
LEGACY = {"doc": "docx", "xls": "xlsx", "ppt": "pptx", "odt": "docx", "ods": "xlsx", "odp": "pptx"}
MAX_XML_BYTES = 64 * 1024 * 1024
R_NS = "http://schemas.openxmlformats.org/officeDocument/2006/relationships"
W_NS = "http://schemas.openxmlformats.org/wordprocessingml/2006/main"


def local_name(tag):
    return tag.rsplit("}", 1)[-1]


def get_xml(archive, member):
    info = archive.getinfo(member)
    if info.file_size > MAX_XML_BYTES:
        raise ValueError(f"Office XML exceeds the extraction safety limit ({info.file_size} bytes)")
    return ET.fromstring(archive.read(info))


def relationships(archive, source):
    directory, name = posixpath.split(source)
    member = posixpath.join(directory, "_rels", name + ".rels")
    if member not in archive.namelist():
        return {}
    return {
        rel.get("Id"): posixpath.normpath(target.lstrip("/") if target.startswith("/") else posixpath.join(directory, target))
        for rel in get_xml(archive, member)
        if rel.get("TargetMode") != "External" and (target := rel.get("Target"))
    }


def run_text(element):
    result = []
    for child in element.iter():
        tag = local_name(child.tag)
        if tag in {"t", "instrText", "delText"}:
            result.append(child.text or "")
        elif tag == "tab":
            result.append("\t")
        elif tag in {"br", "cr"}:
            result.append("\n")
    return "".join(result)


def word_blocks(element):
    for child in element:
        tag = local_name(child.tag)
        if tag == "p":
            properties = child.find(f"{{{W_NS}}}pPr")
            style = properties.find(f"{{{W_NS}}}pStyle") if properties is not None else None
            name = style.get(f"{{{W_NS}}}val", "") if style is not None else ""
            prefix = "# " if re.match(r"^(heading|titre|заголовок)\s*\d*", name, re.I) else ""
            yield prefix + run_text(child)
        elif tag == "tbl":
            yield "[Таблица]"
            for row in child.findall(f"{{{W_NS}}}tr"):
                cells = [" / ".join(word_blocks(cell)) for cell in row.findall(f"{{{W_NS}}}tc")]
                yield "\t".join(cells)
        elif tag in {"footnote", "endnote", "comment"}:
            yield "[" + tag + " " + child.get(f"{{{W_NS}}}id", "") + "]"
            yield from word_blocks(child)
        else:
            yield from word_blocks(child)


def office_word(archive):
    ordered = ["word/document.xml"] + sorted(
        name for name in archive.namelist()
        if re.fullmatch(r"word/(?:header\d+|footer\d+|footnotes|endnotes|comments)\.xml", name)
    )
    sections = []
    for name in ordered:
        body = "\n".join(word_blocks(get_xml(archive, name))).strip()
        if body:
            sections.append(body if name.endswith("/document.xml") else f"[{posixpath.basename(name)}]\n{body}")
    return "\n\n".join(sections)


def office_sheet(archive):
    workbook_name = "xl/workbook.xml"
    workbook = get_xml(archive, workbook_name)
    rels = relationships(archive, workbook_name)
    shared = []
    if "xl/sharedStrings.xml" in archive.namelist():
        shared = [run_text(item) for item in get_xml(archive, "xl/sharedStrings.xml") if local_name(item.tag) == "si"]
    lines = []
    for sheet in (item for item in workbook.iter() if local_name(item.tag) == "sheet"):
        target = rels.get(sheet.get(f"{{{R_NS}}}id"))
        if not target:
            raise ValueError("Worksheet relationship is missing")
        lines.append(f"[Лист: {sheet.get('name', '')}]")
        for row in (item for item in get_xml(archive, target).iter() if local_name(item.tag) == "row"):
            cells = []
            for cell in row:
                if local_name(cell.tag) != "c":
                    continue
                fields = {local_name(item.tag): item for item in cell}
                raw = fields.get("v")
                value = raw.text if raw is not None and raw.text is not None else ""
                kind = cell.get("t")
                if kind == "s" and value:
                    value = shared[int(value)]
                elif kind == "inlineStr":
                    value = run_text(fields["is"])
                elif kind == "b":
                    value = {"0": "FALSE", "1": "TRUE"}.get(value, value)
                formula = fields.get("f")
                if formula is not None:
                    formula_text = formula.text or f"[{formula.get('t', 'formula')} {formula.get('si', '')}]"
                    value = "=" + formula_text + (f" → {value}" if value else "")
                if value:
                    cells.append(f"{cell.get('r', '?')}: {json.dumps(value, ensure_ascii=False)}")
            if cells:
                lines.append(f"Строка {row.get('r', '?')}\t" + "\t".join(cells))
    return "\n".join(lines)


def natural_slides(archive):
    return sorted(
        (name for name in archive.namelist() if re.fullmatch(r"ppt/slides/slide\d+\.xml", name)),
        key=lambda name: int(re.search(r"(\d+)\.xml$", name)[1]),
    )


def slide_text(element, *, notes=False):
    lines = []
    for shape in element.iter():
        if local_name(shape.tag) == "sp" and notes:
            placeholders = [node.get("type") for node in shape.iter() if local_name(node.tag) == "ph"]
            if placeholders and "body" not in placeholders:
                continue
        if local_name(shape.tag) in {"sp", "graphicFrame", "cxnSp"}:
            for p in (child for child in shape.iter() if local_name(child.tag) == "p"):
                line = run_text(p)
                if line.strip():
                    lines.append(line)
    return "\n".join(lines)


def office_slides(archive):
    presentation = "ppt/presentation.xml"
    order = []
    if presentation in archive.namelist():
        rels = relationships(archive, presentation)
        order = [rels[item.get(f"{{{R_NS}}}id")] for item in get_xml(archive, presentation).iter()
                 if local_name(item.tag) == "sldId" and item.get(f"{{{R_NS}}}id") in rels]
    lines = []
    for number, name in enumerate(order or natural_slides(archive), 1):
        lines.append(f"[Слайд {number}]\n{slide_text(get_xml(archive, name))}")
        for target in relationships(archive, name).values():
            if target.startswith("ppt/notesSlides/notesSlide") and target.endswith(".xml"):
                notes = slide_text(get_xml(archive, target), notes=True)
                if notes.strip():
                    lines.append(f"[Заметки к слайду {number}]\n{notes}")
    return "\n\n".join(lines)


def office_file(file):
    with zipfile.ZipFile(file) as archive:
        names = archive.namelist()
        if "word/document.xml" in names:
            return "docx", office_word(archive), any(n.startswith(("word/media/", "word/embeddings/")) for n in names), []
        if "xl/workbook.xml" in names:
            return "xlsx", office_sheet(archive), any(n.startswith(("xl/drawings/", "xl/charts/", "xl/embeddings/")) for n in names), []
        if natural_slides(archive):
            return "pptx", office_slides(archive), any(n.startswith(("ppt/media/", "ppt/charts/", "ppt/embeddings/")) for n in names), []
    raise ValueError("Unsupported Office package")


def extract_pdf(file):
    from pypdf import PdfReader
    reader = PdfReader(str(file))
    sections, warnings = [], []
    for number, page in enumerate(reader.pages, 1):
        text = ""
        try:
            text = page.extract_text() or ""
        except Exception:
            pass
        if not text.strip():
            try:
                text = media.ocr_pdf_page(file, number)
            except Exception:
                warnings.append(f"Страница {number}: требуется OCR или исходник")
                continue
        if text.strip():
            sections.append(f"[Страница {number}]\n{text.strip()}")
        else:
            warnings.append(f"Страница {number}: текст не извлечён")
    return "pdf", "\n\n".join(sections), bool(warnings), warnings


class ReadableHTML(HTMLParser):
    block = {"div", "p", "article", "header", "section", "li", "tr", "br",
             "h1", "h2", "h3", "h4", "h5", "h6"}
    skip = {"script", "style", "template"}

    def __init__(self):
        super().__init__(convert_charrefs=True)
        self.depth, self.parts = 0, []

    def handle_starttag(self, tag, attrs):
        if tag in self.skip:
            self.depth += 1
        if self.depth:
            return
        if tag in self.block:
            self.parts.append("\n")
        elif tag in {"th", "td"}:
            self.parts.append("\t")
        elif tag == "img" and (alt := dict(attrs).get("alt")):
            self.parts.append(alt)

    def handle_endtag(self, tag):
        if tag in self.skip:
            self.depth = max(0, self.depth - 1)
        if not self.depth and tag in self.block:
            self.parts.append("\n")

    def handle_data(self, data):
        if not self.depth:
            self.parts.append(data)


def decode_text(file):
    raw = file.read_bytes()
    if raw.startswith((b"\xff\xfe", b"\xfe\xff")):
        return raw.decode("utf-16")
    try:
        return raw.decode("utf-8-sig")
    except UnicodeDecodeError:
        return raw.decode("cp1251")


def extract(file, name):
    extension = Path(name).suffix.lower().lstrip(".")
    with file.open("rb") as stream:
        signature = stream.read(1024)
    if b"%PDF-" in signature:
        return extract_pdf(file)
    if extension in OFFICE or not extension and signature.startswith(b"PK"):
        return office_file(file)
    if extension in LEGACY:
        with TemporaryDirectory(prefix="secondbrain-office-") as folder:
            directory = Path(folder)
            staged = directory / ("attachment." + extension)
            media.shutil.copyfile(file, staged)
            profile = (directory / "profile").as_uri()
            media.run([media.executable("BRAIN_SOFFICE", "soffice"), "-env:UserInstallation=" + profile,
                       "--headless", "--convert-to", LEGACY[extension], "--outdir", folder, str(staged)])
            kind, text, _, warnings = office_file(staged.with_suffix("." + LEGACY[extension]))
            return kind, text, True, warnings
    if extension in media.IMAGE | media.AUDIO | media.VIDEO:
        return media.extract_media(file, extension)
    if extension in TEXT | TABLE | HTML or not extension:
        text = decode_text(file)
        if "\x00" in text:
            raise ValueError("Input appears to be binary")
        if extension in TABLE:
            table = csv.reader(io.StringIO(text), delimiter="\t" if extension == "tsv" else ",")
            text = "\n".join(f"Строка {i}\t" + "\t".join(json.dumps(value, ensure_ascii=False) for value in row)
                             for i, row in enumerate(table, 1))
        if extension in HTML:
            parser = ReadableHTML()
            parser.feed(text)
            text = "".join(parser.parts)
        return extension or "text", text, False, []
    raise ValueError("Unsupported attachment type")


def main():
    for item in json.load(sys.stdin):
        out = {"id": item["id"], "kind": None, "text": "", "error": None, "retain_original": False}
        try:
            kind, text, retain, warnings = extract(Path(item["path"]), item.get("name") or "")
            out.update(kind=kind, text=text, retain_original=retain, error="; ".join(warnings) or None)
            if not text.strip() and not out["error"]:
                out["error"] = "no-extractable-text"
        except Exception as error:
            out["error"] = f"{type(error).__name__}: {error}"[:300]
            extension = Path(item.get("name") or "").suffix.lower().lstrip(".")
            out["retain_original"] = extension in {"pdf"} | OFFICE | LEGACY | media.IMAGE | media.AUDIO | media.VIDEO
        sys.stdout.write(json.dumps(out, ensure_ascii=False) + "\n")
        sys.stdout.flush()


if __name__ == "__main__":
    sys.stdin.reconfigure(encoding="utf-8")
    sys.stdout.reconfigure(encoding="utf-8")
    main()
