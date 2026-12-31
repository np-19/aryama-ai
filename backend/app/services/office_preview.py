"""Bounded Office text previews and visual conversion (local Bubblewrap or remote Gotenberg)."""
from io import BytesIO
from itertools import islice
import json
import zipfile

import httpx

from app.core.config import settings
from app.tools.code_executor import execute_python_code

_MAX_OFFICE_PDF_BYTES = 50 * 1024 * 1024

_PREVIEW = """
import json, aryama
from itertools import islice
path = aryama.files()[0]["path"]
pages = []
budget = 500000
if path.endswith(".xlsx"):
    import openpyxl
    book = openpyxl.load_workbook(path, read_only=True, data_only=True, keep_links=False)
    for sheet in book.worksheets[:100]:
        lines = [sheet.title]
        for row in sheet.iter_rows(max_row=min(sheet.max_row or 500,500), max_col=min(sheet.max_column or 50,50), values_only=True):
            line = "\\t".join("" if cell is None else str(cell)[:256] for cell in row)
            lines.append(line)
            budget -= len(line)
            if budget <= 0:
                break
        pages.append("\\n".join(lines))
        if budget <= 0:
            break
else:
    from pptx import Presentation
    for slide in islice(Presentation(path).slides, 200):
        text = "\\n".join(shape.text for shape in slide.shapes if shape.has_text_frame)[:20000]
        pages.append(text)
        budget -= len(text)
        if budget <= 0:
            break
aryama.write("pages.json", json.dumps(pages))
"""

_RENDER = """
import aryama, subprocess
subprocess.run(["/usr/bin/libreoffice", "-env:UserInstallation=file:///tmp/office",
                "--headless", "--convert-to", "pdf", "--outdir", "/output",
                aryama.files()[0]["path"]], check=True, timeout=10)
"""


def _extract_office_pages_direct(data: bytes, extension: str) -> list[str]:
    if extension not in {"xlsx", "pptx"}:
        raise ValueError("Unsupported office preview type")
    pages: list[str] = []
    budget = 500_000
    if extension == "xlsx":
        import openpyxl

        book = openpyxl.load_workbook(BytesIO(data), read_only=True, data_only=True, keep_links=False)
        try:
            for sheet in book.worksheets[:100]:
                lines = [sheet.title]
                for row in sheet.iter_rows(
                    max_row=min(sheet.max_row or 500, 500),
                    max_col=min(sheet.max_column or 50, 50),
                    values_only=True,
                ):
                    line = "\t".join("" if cell is None else str(cell)[:256] for cell in row)
                    lines.append(line)
                    budget -= len(line)
                    if budget <= 0:
                        break
                pages.append("\n".join(lines))
                if budget <= 0:
                    break
        finally:
            book.close()
        return pages

    from pptx import Presentation

    for slide in islice(Presentation(BytesIO(data)).slides, 200):
        text = "\n".join(shape.text for shape in slide.shapes if shape.has_text_frame)[:20_000]
        pages.append(text)
        budget -= len(text)
        if budget <= 0:
            break
    return pages


def _extract_pdf_bytes(content: bytes) -> bytes:
    if len(content) > _MAX_OFFICE_PDF_BYTES:
        raise ValueError("Converted PDF exceeds size limit.")
    if content.startswith(b"%PDF-"):
        return content
    if content.startswith(b"PK"):
        with zipfile.ZipFile(BytesIO(content)) as archive:
            for info in archive.infolist():
                if info.is_dir() or not info.filename.lower().endswith(".pdf"):
                    continue
                if info.file_size > _MAX_OFFICE_PDF_BYTES:
                    raise ValueError("Converted PDF exceeds size limit.")
                pdf_bytes = archive.read(info.filename)
                if len(pdf_bytes) <= _MAX_OFFICE_PDF_BYTES and pdf_bytes.startswith(b"%PDF-"):
                    return pdf_bytes
    raise ValueError("Expected PDF output from Gotenberg.")


def _render_via_gotenberg(data: bytes, extension: str) -> bytes:
    auth = (
        (settings.GOTENBERG_USERNAME, settings.GOTENBERG_PASSWORD.get_secret_value())
        if settings.GOTENBERG_USERNAME
        else None
    )
    try:
        response = httpx.post(
            f"{settings.GOTENBERG_URL}/forms/libreoffice/convert",
            files={"files": (f"input.{extension}", data, "application/octet-stream")},
            auth=auth,
            timeout=settings.GOTENBERG_TIMEOUT_SECONDS,
        )
        if response.status_code != 200:
            raise ValueError(f"Gotenberg returned HTTP {response.status_code}")
        return _extract_pdf_bytes(response.content)
    except (httpx.HTTPError, zipfile.BadZipFile, ValueError) as exc:
        raise ValueError("Office visual conversion failed. Check the Gotenberg service configuration.") from exc


def office_data(data, extension, *, render=False):
    if extension not in {"xlsx", "pptx", "docx"}:
        raise ValueError("Unsupported office type")
    if render:
        if settings.GOTENBERG_URL:
            return _render_via_gotenberg(data, extension)
    elif settings.OFFICE_PREVIEW_MODE == "direct":
        return _extract_office_pages_direct(data, extension)

    outputs = {}
    result = execute_python_code(_RENDER if render else _PREVIEW,
                                 staged=[("file", "input." + extension, data)], exports=outputs)
    expected = "0.pdf" if render else "pages.json"
    if result.get("error") or expected not in outputs:
        raise ValueError("Office processing failed. Check the file and sandbox dependencies.")
    return outputs[expected] if render else json.loads(outputs[expected])
