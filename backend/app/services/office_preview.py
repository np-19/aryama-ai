"""Bounded Office text previews and optional visual conversion inside Bubblewrap."""
import json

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
import aryama, subprocess
subprocess.run(["/usr/bin/libreoffice", "-env:UserInstallation=file:///tmp/office",
                "--headless", "--convert-to", "pdf", "--outdir", "/output",
                aryama.files()[0]["path"]], check=True, timeout=10)
"""


def office_data(data, extension, *, render=False):
    if extension not in {"xlsx", "pptx", "docx"}:
        raise ValueError("Unsupported office type")
    outputs = {}
    result = execute_python_code(_RENDER if render else _PREVIEW,
                                 staged=[("file", "input." + extension, data)], exports=outputs)
    expected = "0.pdf" if render else "pages.json"
    if result.get("error") or expected not in outputs:
        raise ValueError("Office processing failed. Check the file and sandbox dependencies.")
    return outputs[expected] if render else json.loads(outputs[expected])
