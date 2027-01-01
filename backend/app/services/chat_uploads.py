import asyncio
from dataclasses import dataclass
from pathlib import Path
from typing import List

from fastapi import HTTPException, UploadFile

from app.services.attachment_storage import AttachmentSizeExceeded, preview_content_type, read_attachment
from app.services.chat_input_limits import (
    ATTACHMENT_LIMIT_DETAIL, MAX_ATTACHMENT_PREVIEW_CHARS, MAX_CHAT_ATTACHMENT_BYTES,
    MAX_CHAT_ATTACHMENTS, MAX_CHAT_FILE_BYTES, MAX_CHAT_IMAGE_BYTES, MAX_CHAT_PROMPT_CHARS,
    prepend_attachment_context,
)
from app.services.document_ingest import parse_document_bytes
from app.services.ocr import create_gemini_ocr, read_ocr_config

_IMAGE_EXTENSIONS = frozenset({"png", "jpg", "jpeg", "webp", "gif"})
_STRUCTURED_EXTENSIONS = frozenset({"pdf", "docx", "csv", "tsv", "zip", "xlsx", "pptx"})
_TEXT_PREVIEW_BYTES = 4 * (MAX_ATTACHMENT_PREVIEW_CHARS + 1)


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
                ocr_image_texts.append((img["filename"], extracted[:MAX_ATTACHMENT_PREVIEW_CHARS]))
                ocr_blocks.append(f"[Attached image OCR: {img['filename']}]\n{extracted[:12000]}")
            if res.get("warnings"):
                img["ocr_warnings"] = list(res["warnings"])
        except Exception as exc:
            img["ocr_warnings"] = [f"OCR failed: {exc}"]
    return prepend_attachment_context(ocr_blocks, prompt), ocr_image_texts


@dataclass
class PendingChatDocument:
    filename: str
    upload: UploadFile
    size: int
    parsed: dict | None


async def _document_preview(data, ext, filename, ocr_cfg, ocr_fn):
    parsed = None
    if ext in {"xlsx", "pptx"} or (ext == "pdf" and ocr_fn is not None):
        parsed = await parse_document_bytes(
            data, ext, filename, ocr_fn=ocr_fn,
            ocr_max_pages=ocr_cfg.max_pages, ocr_min_page_chars=ocr_cfg.min_page_chars,
        )
        pieces = []
        remaining = MAX_ATTACHMENT_PREVIEW_CHARS + 1
        for chunk in parsed["chunks"]:
            header = f"--- Page {chunk['page_number']} ---\n"
            piece = (header + chunk["chunk_text"][:remaining] + "\n\n")[:remaining]
            pieces.append(piece)
            remaining -= len(piece)
            if not remaining:
                break
        text = "".join(pieces).rstrip() or "[No extractable text]"
    elif ext in {"pdf", "docx", "csv", "tsv", "zip"}:
        text = await asyncio.to_thread(extract_document_text, filename, data)
    else:
        text = data[:_TEXT_PREVIEW_BYTES].decode("utf-8", errors="ignore")
    if len(text) > MAX_ATTACHMENT_PREVIEW_CHARS:
        text = text[:MAX_ATTACHMENT_PREVIEW_CHARS] + (
            "\n[Preview truncated at 12,000 characters. Use execute_python_code with this file staged for full analysis.]"
        )
    return f'<AttachedDocument name="{filename}">\n{text}\n</AttachedDocument>', parsed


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
        raise HTTPException(401, "Sign in to upload or attach files.")
    if len(raw_images) + len(raw_files) + existing_count > MAX_CHAT_ATTACHMENTS:
        raise HTTPException(400, f"You can attach at most {MAX_CHAT_ATTACHMENTS} files per message.")
    if len(prompt or "") > MAX_CHAT_PROMPT_CHARS:
        raise HTTPException(413, "Chat prompts are limited to 32,000 characters.")

    uploads = []
    for upload, explicit_image in [(f, True) for f in raw_images] + [(f, False) for f in raw_files]:
        filename = Path(upload.filename or ("image.png" if explicit_image else "uploaded_file")).name
        ext = Path(filename).suffix[1:].lower()
        is_image = explicit_image or ext in _IMAGE_EXTENSIONS
        limit = MAX_CHAT_IMAGE_BYTES if is_image else MAX_CHAT_FILE_BYTES
        if upload.size is not None and upload.size > limit:
            raise HTTPException(413, f"'{filename}' exceeds the {limit // (1024 * 1024)} MiB file limit.")
        uploads.append((upload, filename, ext, is_image, limit))
    if sum(upload.size or 0 for upload, *_ in uploads) > MAX_CHAT_ATTACHMENT_BYTES:
        raise HTTPException(413, ATTACHMENT_LIMIT_DETAIL)

    image_items: list[dict] = []
    pending_docs: list[PendingChatDocument] = []
    ocr_cfg = read_ocr_config()
    ocr_fn = create_gemini_ocr(config=ocr_cfg)
    doc_blocks: list[str] = []
    remaining = MAX_CHAT_ATTACHMENT_BYTES

    for upload, filename, ext, is_image, limit in uploads:
        known_size = upload.size
        if known_size is not None and not is_image and ext not in _STRUCTURED_EXTENSIONS:
            # Starlette counts each spooled part's bytes independently of Content-Length.
            size = known_size
            if size > remaining:
                raise HTTPException(413, ATTACHMENT_LIMIT_DETAIL)
            data = await upload.read(_TEXT_PREVIEW_BYTES)
        else:
            data = await upload.read(min(limit, remaining) + 1)
            size = len(data)
        if size > limit:
            raise HTTPException(413, f"'{filename}' exceeds the {limit // (1024 * 1024)} MiB file limit.")
        if size > remaining:
            raise HTTPException(413, ATTACHMENT_LIMIT_DETAIL)
        remaining -= size
        if is_image:
            mime = upload.content_type or (f"image/{ext}" if ext in _IMAGE_EXTENSIONS else "image/png")
            image_items.append({"bytes": data, "mime_type": mime, "filename": filename, "size": len(data)})
            continue
        block, parsed = await _document_preview(data, ext, filename, ocr_cfg, ocr_fn)
        await upload.seek(0)
        pending_docs.append(PendingChatDocument(filename, upload, size, parsed))
        doc_blocks.append(block)
        del data

    if not (prompt or "").strip() and not skip_save_user_message and not (doc_blocks or existing_count):
        if not image_items:
            raise HTTPException(400, "Prompt cannot be empty.")
        prompt = raw_display_prompt = "Describe this image."

    return prepend_attachment_context(doc_blocks, prompt), raw_display_prompt, image_items, pending_docs, ocr_fn


async def resolve_existing_attachments(
    db,
    user_id,
    existing_file_ids: list[str],
    prompt: str,
    image_items: List[dict],
    ocr_fn,
    *,
    remaining_bytes: int,
) -> tuple[str, list[dict]]:
    import uuid
    from sqlalchemy import select
    from app.db.chat_history import accessible_file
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
        select(StoredFile).where(accessible_file(user_id), StoredFile.id.in_(parsed_ids))
    )).all()
    by_id = {row.id: row for row in rows}
    if len(by_id) != len(parsed_ids):
        raise HTTPException(status_code=404, detail="Attached file not found.")

    ocr_cfg = read_ocr_config()
    doc_blocks: List[str] = []
    linked_doc_metas: list[dict] = []
    if sum(row.size_bytes for row in rows) > remaining_bytes:
        raise HTTPException(413, ATTACHMENT_LIMIT_DETAIL)
    for fid in parsed_ids:
        sf = by_id[fid]
        f_ext = Path(sf.filename).suffix[1:].lower()
        is_image = sf.mime_type.startswith("image/") or f_ext in _IMAGE_EXTENSIONS
        limit = MAX_CHAT_IMAGE_BYTES if is_image else MAX_CHAT_FILE_BYTES
        if sf.size_bytes > limit:
            raise HTTPException(413, f"'{sf.filename}' exceeds the {limit // (1024 * 1024)} MiB file limit.")
        try:
            data = await read_attachment({"storage_key": sf.storage_key}, max_bytes=min(limit, remaining_bytes))
        except AttachmentSizeExceeded:
            raise HTTPException(413, f"'{sf.filename}' exceeds the remaining attachment budget.") from None
        remaining_bytes -= len(data)
        if is_image:
            image_items.append({
                "bytes": data,
                "mime_type": preview_content_type(data) or sf.mime_type or "image/png",
                "filename": sf.filename,
                "size": len(data),
                "existing_file": sf,
            })
            continue

        block, _ = await _document_preview(data, f_ext, sf.filename, ocr_cfg, ocr_fn)
        doc_blocks.append(block)
        del data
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

    return prepend_attachment_context(doc_blocks, prompt), linked_doc_metas
