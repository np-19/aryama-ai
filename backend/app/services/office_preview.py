"""Bounded Office text previews and visual conversion via local or remote Python sandboxes."""
from io import BytesIO
from itertools import islice
import json

from app.core.config import settings
from app.tools.code_executor import execute_python_code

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
import aryama, os, shutil, subprocess
office_bin = shutil.which("libreoffice") or shutil.which("soffice") or "/usr/bin/libreoffice"
out_dir = os.environ.get("ARYAMA_OUTPUT_DIR", "/output")
if not os.path.exists("/proc/version"):
    office_bin = next((p for p in ("/usr/lib/libreoffice/program/soffice.bin",
                                    "/usr/lib64/libreoffice/program/soffice.bin") if os.path.isfile(p)), office_bin)
cmd = [office_bin, "-env:UserInstallation=file:///tmp/office",
                "--headless", "--convert-to", "pdf", "--outdir", out_dir,
                aryama.files()[0]["path"]]
result = subprocess.run(cmd, timeout=12)
if result.returncode == 81:
    result = subprocess.run(cmd, timeout=12)
result.check_returncode()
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


def office_data(data, extension, *, render=False):
    if extension not in {"xlsx", "pptx", "docx"}:
        raise ValueError("Unsupported office type")
    if not render and settings.OFFICE_PREVIEW_MODE == "direct":
        return _extract_office_pages_direct(data, extension)

    outputs = {}
    result = execute_python_code(_RENDER if render else _PREVIEW,
                                 staged=[("file", "input." + extension, data)], exports=outputs, office_render=render)
    expected = "0.pdf" if render else "pages.json"
    if result.get("error") or expected not in outputs:
        raise ValueError("Office processing failed. Check the file and sandbox dependencies.")
    return outputs[expected] if render else json.loads(outputs[expected])
