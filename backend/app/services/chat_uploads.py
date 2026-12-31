import asyncio
from pathlib import Path
from typing import List

from fastapi import HTTPException

from app.services.document_ingest import parse_document_bytes
from app.services.ocr import create_gemini_ocr, read_ocr_config


def extract_document_text(filename: str, file_bytes: bytes) -> str:
    ext = filename.split(".")[-1].lower() if "." in filename else ""
    try:
        if ext == "pdf":
            import io
            from pypdf import PdfReader
            reader = PdfReader(io.BytesIO(file_bytes))
            pages_text = []
            for idx, page in enumerate(reader.pages[:25]):
                t = page.extract_text()
                if t:
                    pages_text.append(f"--- Page {idx+1} ---\n{t.strip()}")
            return "\n\n".join(pages_text) or "[Empty PDF]"
        elif ext == "docx":
            import io
            from docx import Document as DocxReader
            doc = DocxReader(io.BytesIO(file_bytes))
            return "\n".join([p.text for p in doc.paragraphs if p.text.strip()]) or "[Empty DOCX]"
        elif ext in ["csv", "tsv"]:
            import io
            import pandas as pd
            df = pd.read_csv(io.BytesIO(file_bytes), sep="\t" if ext == "tsv" else ",")
            return f"Dataset with {len(df)} rows:\n{df.head(25).to_string()}\n\nSummary stats:\n{df.describe(include='all').to_string()}"
        elif ext == "zip":
            import io, zipfile
            with zipfile.ZipFile(io.BytesIO(file_bytes)) as z:
                infos = z.infolist()
                file_list = [i.filename for i in infos]
                contents = [f"ZIP Archive contains {len(file_list)} files:\n" + "\n".join(file_list[:40])]
                for info in infos[:8]:
                    fname = info.filename
                    if not fname.endswith("/") and info.file_size <= 2 * 1024 * 1024:
                        fext = fname.split(".")[-1].lower() if "." in fname else ""
                        if fext in ["txt", "md", "py", "ts", "js", "json", "html", "css", "yml", "yaml", "sh"]:
                            try:
                                raw = z.read(info).decode("utf-8", errors="ignore")
                                contents.append(f"\n--- File: {fname} ---\n{raw[:3000]}")
                            except Exception:
                                pass
                return "\n".join(contents)
        else:
            return file_bytes.decode("utf-8", errors="ignore")
    except Exception as e:
        return f"[Error parsing document: {str(e)}]"


async def _apply_non_vision_image_ocr(
    prompt: str,
    image_items: List[dict],
    ocr_fn,
) -> tuple[str, List[tuple[str, str]]]:
    if ocr_fn is None:
        raise HTTPException(400, "The selected model does not support image attachments.")
    ocr_blocks: List[str] = []
    ocr_image_texts: List[tuple[str, str]] = []
    for img in image_items:
        try:
            res = await ocr_fn(img["bytes"], img["mime_type"], filename=img["filename"], page_number=1)
            extracted = str(res.get("text") or "").strip()
            if extracted:
                img["ocr_used"] = True
                ocr_image_texts.append((img["filename"], extracted))
                ocr_blocks.append(f"[Attached image OCR: {img['filename']}]\n{extracted[:12000]}")
            if res.get("warnings"):
                img["ocr_warnings"] = list(res["warnings"])
        except Exception as exc:
            img["ocr_warnings"] = [f"OCR failed: {exc}"]
    if ocr_blocks:
        prompt = "\n\n".join(ocr_blocks) + f"\n\n{prompt}"
    return prompt, ocr_image_texts


async def _read_uploads(current_user, prompt, raw_images, raw_files, skip_save_user_message):
    raw_display_prompt = prompt
    if len(raw_images) + len(raw_files) > 10:
        raise HTTPException(
            status_code=400,
            detail="You can attach at most 10 files per message."
        )

    # 1. Read attached images and documents
    image_items: List[dict] = []
    pending_docs: List[tuple] = []

    for img_file in raw_images:
        img_bytes = await img_file.read()
        img_mime = img_file.content_type or "image/png"
        img_name = Path(img_file.filename or "image.png").name
        if not current_user and len(img_bytes) > 3 * 1024 * 1024:
            raise HTTPException(
                status_code=400,
                detail="Guest image uploads are limited to 3MB. Please sign in to upload larger files."
            )
        if len(img_bytes) > 10 * 1024 * 1024:
            raise HTTPException(status_code=400, detail=f"Image '{img_name}' exceeds 10 MB limit.")
        image_items.append({"bytes": img_bytes, "mime_type": img_mime, "filename": img_name, "size": len(img_bytes)})

    ocr_cfg = read_ocr_config()
    ocr_fn = create_gemini_ocr(config=ocr_cfg)

    doc_blocks: List[str] = []
    for doc_file in raw_files:
        file_bytes = await doc_file.read()
        filename = Path(doc_file.filename or "uploaded_file").name
        f_ext = filename.split(".")[-1].lower() if "." in filename else ""

        if f_ext in ["png", "jpg", "jpeg", "webp", "gif"]:
            if not current_user and len(file_bytes) > 3 * 1024 * 1024:
                raise HTTPException(
                    status_code=400,
                    detail="Guest image uploads are limited to 3MB. Please sign in to upload larger files."
                )
            if len(file_bytes) > 10 * 1024 * 1024:
                raise HTTPException(status_code=400, detail=f"Image '{filename}' exceeds 10 MB limit.")
            image_items.append({
                "bytes": file_bytes,
                "mime_type": doc_file.content_type or f"image/{f_ext}",
                "filename": filename,
                "size": len(file_bytes),
            })
        else:
            if not current_user and len(file_bytes) > 5 * 1024 * 1024:
                raise HTTPException(
                    status_code=400,
                    detail="Guest document uploads are limited to 5MB. Please sign in to upload larger files."
                )
            if len(file_bytes) > 20 * 1024 * 1024:
                raise HTTPException(status_code=400, detail=f"File '{filename}' exceeds 20 MB limit.")
            parsed_pdf = None
            if f_ext in {"xlsx", "pptx"} or (f_ext == "pdf" and ocr_fn is not None):
                parsed_pdf = await parse_document_bytes(
                    file_bytes,
                    f_ext,
                    filename,
                    ocr_fn=ocr_fn,
                    ocr_max_pages=ocr_cfg.max_pages,
                    ocr_min_page_chars=ocr_cfg.min_page_chars,
                )
                if parsed_pdf["chunks"]:
                    extracted_doc = "\n\n".join(
                        f"--- Page {c['page_number']} ---\n{c['chunk_text']}"
                        for c in parsed_pdf["chunks"]
                    )
                else:
                    extracted_doc = "[No extractable text]"
            else:
                extracted_doc = await asyncio.to_thread(extract_document_text, filename, file_bytes)
            if f_ext in {"xlsx", "pptx"}:
                extracted_doc = extracted_doc[:12000] + "\nBounded preview. Use the original file for analysis."
            pending_docs.append((filename, file_bytes, parsed_pdf))
            doc_blocks.append(f"<AttachedDocument name=\"{filename}\">\n{extracted_doc}\n</AttachedDocument>")

    if doc_blocks:
        prompt = "\n\n".join(doc_blocks) + f"\n\n{prompt}"

    if not (prompt or "").strip() and not skip_save_user_message:
        if image_items:
            prompt = "Describe this image."
            raw_display_prompt = prompt
        else:
            raise HTTPException(status_code=400, detail="Prompt cannot be empty.")

    return prompt, raw_display_prompt, image_items, pending_docs, ocr_fn
