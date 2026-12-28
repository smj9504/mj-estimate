"""The text of a PDF's first pages, read in a process of its own.

pdfplumber keeps every line and curve on a page as a Python object, so what it
needs has nothing to do with the file's size: a 1.3MB PDF of drawings took over
500MB. Read inside the server, one such attachment got the whole 512MB instance
killed, and the morning mail poll met it again every day.

Here the reading happens in a child process with a memory cap. A PDF that hits
the cap is read again with MuPDF, which needs about 50MB whatever is drawn on the
page. At worst the text comes back empty; the server itself is never at risk.

This file is also the child's script, so it must not import from `app`.
"""

import logging
import os
import subprocess
import sys
import tempfile
import threading

logger = logging.getLogger(__name__)

# Address space of a child. Ordinary estimates peak at 55-70MB with pdfplumber,
# MuPDF at about 90MB.
CHILD_MEMORY_BYTES = 160 * 1024 * 1024
CHILD_TIMEOUT_SECONDS = 30

# One child at a time: the cap is per process, and the server has room for one
_CHILD_LOCK = threading.Lock()


def first_pages_text(pdf_data: bytes, max_pages: int = 3) -> str:
    """Text of the first `max_pages` pages, or "" when it can't be read."""
    if not pdf_data:
        return ""
    fd, path = tempfile.mkstemp(suffix=".pdf")
    try:
        with os.fdopen(fd, "wb") as handle:
            handle.write(pdf_data)
        with _CHILD_LOCK:
            for reader in ("pdfplumber", "mupdf"):
                text = _read_in_child(reader, path, max_pages)
                if text is not None:
                    return text
        return ""
    finally:
        try:
            os.unlink(path)
        except OSError:
            pass


def _read_in_child(reader: str, path: str, max_pages: int):
    """The text, or None when the child failed, ran out of memory or time."""
    try:
        result = subprocess.run(
            # -P: the script's own folder must not shadow installed modules
            [sys.executable, "-P", os.path.abspath(__file__),
             reader, path, str(max_pages), str(CHILD_MEMORY_BYTES)],
            stdin=subprocess.DEVNULL, capture_output=True, timeout=CHILD_TIMEOUT_SECONDS,
        )
    except (subprocess.TimeoutExpired, OSError) as e:
        logger.warning("Reading a PDF's text with %s failed: %s", reader, e)
        return None
    if result.returncode != 0:
        error = result.stderr.decode("utf-8", "replace").strip().splitlines()
        logger.warning(
            "Reading a PDF's text with %s failed (exit %s): %s",
            reader, result.returncode, error[-1][:300] if error else "no output",
        )
        return None
    return result.stdout.decode("utf-8", "replace")


# ---------------------------------------------------------------- the child

def _limit_memory(limit: int) -> None:
    try:
        # Should the instance run out all the same, this process goes, not the server
        with open("/proc/self/oom_score_adj", "w") as handle:
            handle.write("1000")
    except OSError:
        pass
    try:
        import resource
        resource.setrlimit(resource.RLIMIT_AS, (limit, limit))
    except (ImportError, ValueError, OSError):
        pass  # Windows development machines


def _with_pdfplumber(path: str, max_pages: int) -> str:
    import pdfplumber

    text = ""
    with pdfplumber.open(path) as pdf:
        for page in pdf.pages[:max_pages]:
            page_text = page.extract_text()
            if page_text:
                text += page_text + "\n"
            page.close()  # drops the page's objects before the next one is read
    return text


def _with_mupdf(path: str, max_pages: int) -> str:
    import pymupdf

    with pymupdf.open(path) as pdf:
        return "".join(pdf[i].get_text() + "\n" for i in range(min(max_pages, len(pdf))))


if __name__ == "__main__":
    _reader, _path, _pages, _limit = sys.argv[1:5]
    _limit_memory(int(_limit))
    _text = {"pdfplumber": _with_pdfplumber, "mupdf": _with_mupdf}[_reader](_path, int(_pages))
    if not _text.strip() and _reader == "pdfplumber":
        # MuPDF opens some files pdfplumber finds nothing in
        _text = _with_mupdf(_path, int(_pages))
    sys.stdout.buffer.write(_text.encode("utf-8", "replace"))
