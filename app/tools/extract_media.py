"""Local OCR and speech recognition for SecondBrain. No processing requests leave this machine."""

import json
import os
from pathlib import Path
import re
import shutil
import subprocess
from tempfile import TemporaryDirectory

IMAGE = {"png", "jpg", "jpeg", "gif", "webp", "bmp", "tif", "tiff", "heic"}
AUDIO = {"mp3", "wav", "m4a", "aac", "ogg", "opus", "flac", "wma"}
VIDEO = {"mp4", "mov", "mkv", "webm", "avi", "m4v"}
RUNTIME = Path(__file__).resolve().parents[1] / "media-runtime"


class MissingTool(Exception):
    pass


def executable(env, default):
    configured = os.environ.get(env)
    if configured:
        candidate = Path(configured)
        if candidate.is_file():
            return str(candidate)
        raise MissingTool(default)
    result = shutil.which(default)
    if result:
        return result
    if default == "tesseract" and os.name == "nt":
        fallback = Path(os.environ.get("ProgramFiles", r"C:\Program Files")) / "Tesseract-OCR" / "tesseract.exe"
        if fallback.is_file():
            return str(fallback)
    if default == "whisper-cli" and os.name == "nt":
        for fallback in (RUNTIME / "whisper").rglob("whisper-cli.exe"):
            if fallback.is_file():
                return str(fallback)
    if default == "soffice" and os.name == "nt":
        for fallback in (RUNTIME / "libreoffice").rglob("soffice.com"):
            if fallback.is_file():
                return str(fallback)
        installed = Path(os.environ.get("ProgramFiles", r"C:\Program Files")) / "LibreOffice" / "program" / "soffice.com"
        if installed.is_file():
            return str(installed)
    raise MissingTool(default)


def run(command, *, timeout=120, required=True):
    result = subprocess.run(command, stdin=subprocess.DEVNULL, capture_output=True,
                            timeout=timeout, encoding="utf-8", errors="replace", check=False)
    if required and result.returncode:
        raise ValueError(f"{Path(command[0]).stem} exited with code {result.returncode}")
    return result


def ocr(file):
    language = os.environ.get("BRAIN_OCR_LANG", "rus+eng")
    if not re.fullmatch(r"[a-z0-9_+]+", language, re.I):
        raise ValueError("Invalid OCR language")
    command = [executable("BRAIN_TESSERACT", "tesseract"), str(file), "stdout", "-l", language, "--psm", "3"]
    tessdata = Path(os.environ.get("BRAIN_TESSDATA") or RUNTIME / "tessdata")
    if tessdata.is_dir():
        command.extend(["--tessdata-dir", str(tessdata)])
    return run(command).stdout.strip()


def ocr_pdf_page(pdf, page):
    with TemporaryDirectory(prefix="secondbrain-ocr-") as directory:
        output = Path(directory) / "page"
        try:
            import pymupdf
        except ImportError:
            run([executable("BRAIN_PDFTOPPM", "pdftoppm"), "-f", str(page), "-l", str(page),
                 "-r", "160", "-singlefile", "-png", str(pdf), str(output)])
        else:
            with pymupdf.open(str(pdf)) as document:
                document[page - 1].get_pixmap(dpi=160).save(str(output) + ".png")
        return ocr(str(output) + ".png")


def context_time(milliseconds):
    seconds, ms = divmod(max(0, int(milliseconds)), 1000)
    hours, seconds = divmod(seconds, 3600)
    minutes, seconds = divmod(seconds, 60)
    return f"{hours:02}:{minutes:02}:{seconds:02}.{ms:03}"


def transcript_from_whisper(data):
    lines = []
    for segment in data["transcription"]:
        offsets = segment["offsets"]
        text = str(segment.get("text", "")).strip()
        if not text:
            continue
        turn = " [смена говорящего]" if segment.get("speaker_turn_next") else ""
        lines.append(f"[{context_time(offsets['from'])} – {context_time(offsets['to'])}] {text}{turn}")
    return "\n".join(lines)


def ffmpeg_args(file):
    containers = "aac,avi,flac,matroska,webm,mov,mp4,m4a,3gp,3g2,mj2,mp3,ogg,wav,asf"
    return [executable("BRAIN_FFMPEG", "ffmpeg"), "-nostdin", "-hide_banner", "-loglevel", "error",
            "-protocol_whitelist", "file,pipe,crypto", "-format_whitelist", containers, "-i", str(file)]


def speech(file, directory):
    model = os.environ.get("BRAIN_WHISPER_MODEL") or str(RUNTIME / "ggml-small-q5_1.bin")
    if not model or not Path(model).is_file():
        raise MissingTool("Whisper model (BRAIN_WHISPER_MODEL)")
    whisper = executable("BRAIN_WHISPER", "whisper-cli")
    wav, output = directory / "speech.wav", directory / "speech"
    conversion = run(ffmpeg_args(file) + ["-map", "0:a:0", "-vn", "-ar", "16000", "-ac", "1",
                                        "-c:a", "pcm_s16le", str(wav)], timeout=1800, required=False)
    if conversion.returncode and "matches no streams" in conversion.stderr:
        return ""
    if conversion.returncode:
        raise ValueError("FFmpeg could not decode the audio track")
    language = os.environ.get("BRAIN_WHISPER_LANGUAGE", "auto")
    args = [whisper, "-m", model, "-f", str(wav), "-l", language, "-ojf", "-of", str(output)]
    if "tdrz" in Path(model).name.lower():
        args.append("-tdrz")
    run(args, timeout=3600)
    return transcript_from_whisper(json.loads(output.with_suffix(".json").read_text(encoding="utf-8")))


def screen_text(file, directory):
    executable("BRAIN_TESSERACT", "tesseract")
    interval = int(os.environ.get("BRAIN_VIDEO_OCR_SECONDS", "5"))
    if not 1 <= interval <= 20:
        raise ValueError("Invalid video OCR interval")
    run(ffmpeg_args(file) + ["-vf", f"fps=1/{interval}:start_time=0,scale='min(1600,iw)':-2",
                            "-an", "-start_number", "0", str(directory / "frame-%08d.png")], timeout=1800)
    lines, previous = [], None
    for frame in sorted(directory.glob("frame-*.png")):
        text = ocr(frame)
        frame.unlink()
        if text and text != previous:
            number = int(frame.stem.rsplit("-", 1)[-1])
            lines.append(f"[Экран {context_time(number * interval * 1000)}]\n{text}")
        previous = text
    return "\n\n".join(lines)


def extract_media(file, extension):
    if extension in IMAGE:
        return "image-ocr", ocr(file), True, []
    is_video = extension in VIDEO
    sections, warnings = [], []
    with TemporaryDirectory(prefix="secondbrain-media-") as folder:
        directory = Path(folder)
        try:
            transcript = speech(file, directory)
            if transcript:
                sections.append("# Аудиодорожка\n" + transcript)
        except (MissingTool, ValueError, subprocess.TimeoutExpired) as error:
            warnings.append(f"Аудио: {error}")
        if is_video:
            try:
                visible = screen_text(file, directory)
                if visible:
                    sections.append("# Текст с экрана\n" + visible)
            except (MissingTool, ValueError, subprocess.TimeoutExpired) as error:
                warnings.append(f"Экран: {error}")
    return "video" if is_video else "audio", "\n\n".join(sections), True, warnings
