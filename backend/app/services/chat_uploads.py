import asyncio
from pathlib import Path
from typing import List

from fastapi import HTTPException

from app.services.attachment_storage import preview_content_type, read_attachment
from app.services.document_ingest import parse_document_bytes
from app.services.ocr import create_gemini_ocr, read_ocr_config

MAX_CHAT_IMAGE_BYTES = 20 * 1024 * 1024
MAX_CHAT_FILE_BYTES = 50 * 1024 * 1024
MAX_CHAT_ATTACHMENTS = 10
_IMAGE_EXTENSIONS = frozenset({"png", "jpg", "jpeg", "webp", "gif"})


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


async def _read_uploads(
    current_user,
    prompt,
    raw_images,
    raw_files,
    skip_save_user_message,
    *,
    existing_count: int = 0,
):
    raw_display_prompt = prompt
    if not current_user and (raw_images or raw_files or existing_count):
        raise HTTPException(status_code=401, detail="Sign in to upload or attach files.")
    if len(raw_images) + len(raw_files) + existing_count > MAX_CHAT_ATTACHMENTS:
        raise HTTPException(
            status_code=400,
            detail=f"You can attach at most {MAX_CHAT_ATTACHMENTS} files per message."
        )

    # 1. Read attached images and documents
    image_items: List[dict] = []
    pending_docs: List[tuple] = []

    for img_file in raw_images:
        img_bytes = await img_file.read()
        img_mime = img_file.content_type or "image/png"
        img_name = Path(img_file.filename or "image.png").name
        if len(img_bytes) > MAX_CHAT_IMAGE_BYTES:
            raise HTTPException(status_code=400, detail=f"Image '{img_name}' exceeds 20 MB limit.")
        image_items.append({"bytes": img_bytes, "mime_type": img_mime, "filename": img_name, "size": len(img_bytes)})

    ocr_cfg = read_ocr_config()
    ocr_fn = create_gemini_ocr(config=ocr_cfg)

    doc_blocks: List[str] = []
    for doc_file in raw_files:
        file_bytes = await doc_file.read()
        filename = Path(doc_file.filename or "uploaded_file").name
        f_ext = filename.split(".")[-1].lower() if "." in filename else ""

        if f_ext in _IMAGE_EXTENSIONS:
            if len(file_bytes) > MAX_CHAT_IMAGE_BYTES:
                raise HTTPException(status_code=400, detail=f"Image '{filename}' exceeds 20 MB limit.")
            image_items.append({
                "bytes": file_bytes,
                "mime_type": doc_file.content_type or f"image/{f_ext}",
                "filename": filename,
                "size": len(file_bytes),
            })
        else:
            if len(file_bytes) > MAX_CHAT_FILE_BYTES:
                raise HTTPException(status_code=400, detail=f"File '{filename}' exceeds 50 MB limit.")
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
            if f_ext in {"xlsx", "pptx"} and len(extracted_doc) > 12000:
                extracted_doc = (
                    extracted_doc[:12000]
                    + "\n[Preview truncated at 12,000 characters. Use execute_python_code with this file staged for full analysis.]"
                )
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


async def resolve_existing_attachments(
    db,
    user_id,
    existing_file_ids: list[str],
    prompt: str,
    image_items: List[dict],
    ocr_fn,
) -> tuple[str, list[dict]]:
    import uuid
    from sqlalchemy import select
    from app.db.models import StoredFile

    if not existing_file_ids:
        return prompt, []

    parsed_ids: list[uuid.UUID] = []
    seen: set[uuid.UUID] = set()
    for raw in existing_file_ids:
        try:
            fid = uuid.UUID(str(raw))
        except ValueError:
            raise HTTPException(status_code=400, detail="Invalid existing file ID.") from None
        if fid not in seen:
            seen.add(fid)
            parsed_ids.append(fid)

    rows = (await db.scalars(
        select(StoredFile).where(StoredFile.user_id == user_id, StoredFile.id.in_(parsed_ids))
    )).all()
    by_id = {row.id: row for row in rows}
    if len(by_id) != len(parsed_ids):
        raise HTTPException(status_code=404, detail="Attached file not found.")

    ocr_cfg = read_ocr_config()
    doc_blocks: List[str] = []
    linked_doc_metas: list[dict] = []
    for fid in parsed_ids:
        sf = by_id[fid]
        data = await read_attachment({"storage_key": sf.storage_key})
        f_ext = sf.filename.rsplit(".", 1)[-1].lower() if "." in sf.filename else ""
        is_image = sf.mime_type.startswith("image/") or f_ext in _IMAGE_EXTENSIONS
        if is_image:
            image_items.append({
                "bytes": data,
                "mime_type": preview_content_type(data) or sf.mime_type or "image/png",
                "filename": sf.filename,
                "size": sf.size_bytes,
                "existing_file": sf,
            })
            continue

        if f_ext in {"xlsx", "pptx"} or (f_ext == "pdf" and ocr_fn is not None):
            parsed_pdf = await parse_document_bytes(
                data,
                f_ext,
                sf.filename,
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
            extracted_doc = await asyncio.to_thread(extract_document_text, sf.filename, data)
        if f_ext in {"xlsx", "pptx"} and len(extracted_doc) > 12000:
            extracted_doc = (
                extracted_doc[:12000]
                + "\n[Preview truncated at 12,000 characters. Use execute_python_code with this file staged for full analysis.]"
            )
        doc_blocks.append(f"<AttachedDocument name=\"{sf.filename}\">\n{extracted_doc}\n</AttachedDocument>")
        linked_doc_metas.append({
            "id": str(sf.id),
            "file_id": str(sf.id),
            "linked_file": True,
            "filename": sf.filename,
            "size": sf.size_bytes,
            "is_image": False,
            "mime_type": sf.mime_type,
            "storage_key": sf.storage_key,
        })

    if doc_blocks:
        prompt = "\n\n".join(doc_blocks) + f"\n\n{prompt}"
    return prompt, linked_doc_metas
