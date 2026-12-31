"""Gemini multimodal OCR and Poppler PDF page rendering fallback."""
import asyncio
import base64
import logging
import re
import tempfile
from dataclasses import dataclass
from pathlib import Path
from typing import Awaitable, Callable, Dict, List, Optional, Sequence
import httpx

from app.core.config import settings
from app.core.retry import is_transient_gemini_status, retry_delay
from app.providers.error_logging import classify_http_status, extract_error_fields, log_provider_failure

logger = logging.getLogger(__name__)

GEMINI_BASE = "https://generativelanguage.googleapis.com/v1beta/models/"
class OcrProviderError(RuntimeError):
    def __init__(self, status: int, message: str):
        super().__init__(message)
        self.code = status


MAX_DIRECT_PDF_OCR_BYTES = 15 * 1024 * 1024
IMAGE_DOC_EXTENSIONS = frozenset({"png", "jpg", "jpeg", "webp", "gif"})

OCR_PROMPT = (
    "Extract all visible text verbatim from this image or document page. "
    "Preserve headings, paragraphs, lists, code blocks, and tables in clean Markdown where appropriate. "
    "Do not summarize, explain, or add commentary. If there is no readable text, return an empty string."
)

OcrFn = Callable[..., Awaitable[Dict[str, object]]]


def mime_type_for_image_ext(ext: str) -> str:
    ext = ext.lower()
    if ext == "png":
        return "image/png"
    if ext in ("jpg", "jpeg"):
        return "image/jpeg"
    if ext == "webp":
        return "image/webp"
    if ext == "gif":
        return "image/gif"
    return "application/octet-stream"


@dataclass(frozen=True)
class OcrConfig:
    enabled: bool
    models: tuple[str, ...]
    max_pages: int
    min_page_chars: int = 40
    timeout_s: float = 20.0


def read_ocr_config() -> OcrConfig:
    enabled = bool(settings.OCR_ENABLED)
    explicit = (settings.OCR_GEMINI_MODEL or "").strip()
    if explicit:
        models = tuple(m.strip() for m in explicit.split(",") if m.strip())
    else:
        models = tuple(settings.BACKGROUND_GEMINI_MODELS)
    if not models:
        models = ("gemini-3.5-flash-lite",)
    max_pages = min(100, max(1, int(settings.OCR_MAX_PAGES or 25)))
    return OcrConfig(enabled=enabled, models=models, max_pages=max_pages)


def create_gemini_ocr(
    *,
    api_key: Optional[str] = None,
    config: Optional[OcrConfig] = None,
    client: Optional[httpx.AsyncClient] = None,
    retry_base_delay: float = 1.0,
) -> Optional[OcrFn]:
    cfg = config or read_ocr_config()
    key = api_key if api_key is not None else settings.GEMINI_API_KEY
    if not key or not cfg.enabled:
        return None

    async def ocr_fn(
        bytes_data: bytes,
        mime_type: str,
        filename: Optional[str] = None,
        page_number: Optional[int] = None,
    ) -> Dict[str, object]:
        if not bytes_data:
            return {"text": ""}

        if page_number:
            prompt_suffix = f" (Source: {filename or 'document'}, Page {page_number})"
        elif filename:
            prompt_suffix = f" (Source: {filename})"
        else:
            prompt_suffix = ""

        payload = {
            "contents": [{
                "role": "user",
                "parts": [
                    {"text": f"{OCR_PROMPT}{prompt_suffix}"},
                    {"inlineData": {"mimeType": mime_type, "data": base64.b64encode(bytes_data).decode("ascii")}},
                ],
            }],
            "generationConfig": {"temperature": 0},
        }

        last_error: Optional[Exception] = None
        owns_client = client is None
        http_client = client or httpx.AsyncClient(timeout=cfg.timeout_s, follow_redirects=False, trust_env=False)
        try:
            for model in cfg.models:
                encoded = model.removeprefix("models/")
                url = f"{GEMINI_BASE}{encoded}:generateContent"
                for attempt in range(3):
                    try:
                        resp = await http_client.post(
                            url,
                            headers={"Content-Type": "application/json", "x-goog-api-key": key},
                            json=payload,
                            timeout=cfg.timeout_s,
                        )
                        if resp.status_code != 200:
                            code, detail = extract_error_fields(resp.text[:16384])
                            reason, _, user_msg = classify_http_status(resp.status_code, code)
                            last_error = OcrProviderError(resp.status_code, f"OCR failed (HTTP {resp.status_code}): {user_msg}")
                            log_provider_failure(
                                "gemini", "ocr", model=model, status=resp.status_code,
                                reason=reason, detail=detail, secret=key,
                            )
                            if is_transient_gemini_status(resp.status_code) and attempt < 2:
                                await asyncio.sleep(retry_delay(attempt, retry_base_delay, 10.0))
                                continue
                            break

                        data = resp.json()
                        candidates = data.get("candidates") or []
                        parts = ((candidates[0].get("content") or {}).get("parts") or []) if candidates else []
                        text = "".join(
                            str(p.get("text") or "")
                            for p in parts
                            if isinstance(p, dict) and not p.get("thought") and isinstance(p.get("text"), str)
                        ).strip()
                        return {"text": text}
                    except Exception as exc:
                        last_error = exc
                        log_provider_failure(
                            "gemini", "ocr", model=model, reason="request_failed",
                            error=exc, secret=key,
                        )
                        if attempt < 2:
                            await asyncio.sleep(retry_delay(attempt, retry_base_delay, 10.0))
                            continue
                        break
        finally:
            if owns_client:
                await http_client.aclose()

        raise last_error or RuntimeError("Gemini OCR failed.")

    return ocr_fn


async def count_pdf_pages(pdf_bytes: bytes) -> Optional[int]:
    try:
        proc = await asyncio.create_subprocess_exec(
            "/usr/bin/pdfinfo", "-",
            stdin=asyncio.subprocess.PIPE,
            stdout=asyncio.subprocess.PIPE,
            stderr=asyncio.subprocess.DEVNULL,
        )
        stdout, _ = await asyncio.wait_for(proc.communicate(input=pdf_bytes), timeout=5.0)
        if proc.returncode == 0 and stdout:
            m = re.search(r"^Pages:\s+(\d+)", stdout.decode("utf-8", errors="ignore"), re.MULTILINE)
            if m:
                val = int(m.group(1))
                if val > 0:
                    return val
    except Exception:
        pass

    raw = pdf_bytes.decode("latin1", errors="ignore")
    matches = re.findall(r"/Type\s*/Page\b(?!s)", raw)
    return len(matches) if matches else None


async def _render_pdf_page(input_path: Path, out_prefix: Path, page_number: int) -> Optional[bytes]:
    proc = None
    output = out_prefix.with_suffix(".png")
    try:
        proc = await asyncio.create_subprocess_exec(
            "/usr/bin/pdftoppm", "-png", "-r", "150",
            "-f", str(page_number), "-l", str(page_number),
            "-singlefile", str(input_path), str(out_prefix),
            stdin=asyncio.subprocess.DEVNULL,
            stdout=asyncio.subprocess.DEVNULL,
            stderr=asyncio.subprocess.DEVNULL,
        )
        await asyncio.wait_for(proc.wait(), timeout=15.0)
        if proc.returncode == 0:
            return await asyncio.to_thread(output.read_bytes)
    except (OSError, TimeoutError):
        return None
    finally:
        if proc is not None and proc.returncode is None:
            try:
                proc.kill()
            except ProcessLookupError:
                pass
            await proc.wait()
        try:
            await asyncio.to_thread(output.unlink, missing_ok=True)
        except OSError:
            pass
    return None


async def render_pdf_page_to_png(pdf_bytes: bytes, page_number: int) -> Optional[bytes]:
    try:
        with tempfile.TemporaryDirectory(prefix="aryama-ocr-", ignore_cleanup_errors=True) as tmp_dir:
            input_path = Path(tmp_dir) / "input.pdf"
            await asyncio.to_thread(input_path.write_bytes, pdf_bytes)
            return await _render_pdf_page(input_path, Path(tmp_dir) / "page", page_number)
    except OSError:
        return None


async def _inspect_pdf(*args: str, timeout: float, max_bytes: int) -> Optional[bytes]:
    try:
        proc = await asyncio.create_subprocess_exec(
            *args,
            stdin=asyncio.subprocess.DEVNULL,
            stdout=asyncio.subprocess.PIPE,
            stderr=asyncio.subprocess.DEVNULL,
        )
    except OSError:
        return None

    try:
        async with asyncio.timeout(timeout):
            assert proc.stdout is not None
            try:
                await proc.stdout.readexactly(max_bytes + 1)
            except asyncio.IncompleteReadError as exc:
                if await proc.wait() == 0:
                    return exc.partial
    except TimeoutError:
        pass
    finally:
        if proc.returncode is None:
            try:
                proc.kill()
            except ProcessLookupError:
                pass
            await proc.communicate()
    return None


async def _pages_with_large_images(pdf_path: Path) -> Optional[set[int]]:
    output = await _inspect_pdf(
        "/usr/bin/pdfimages", "-list", str(pdf_path), timeout=10, max_bytes=4 * 1024 * 1024,
    )
    if not output or not re.search(rb"^page\s+num\s+type\b", output, re.MULTILINE):
        return None

    pages = set()
    for line in output.splitlines():
        columns = line.split()
        if len(columns) < 15 or columns[2] not in (b"image", b"stencil"):
            continue
        # Inline images use one object-ID column instead of two.
        try:
            width, height = map(int, columns[3:5])
            x_ppi, y_ppi = map(float, columns[-4:-2])
            if 0 <= 2 * x_ppi <= width and 0 <= 2 * y_ppi <= height:
                pages.add(int(columns[0]))
        except ValueError:
            continue
    return pages


async def _is_blank_pdf_page(pdf_path: Path, page_number: int) -> bool:
    page = str(page_number)
    output = await _inspect_pdf(
        "/usr/bin/pdftoppm", "-gray", "-scale-to", "512", "-f", page, "-l", page,
        "-singlefile", str(pdf_path), timeout=5, max_bytes=512 * 1024,
    )
    if not output:
        return False

    # P5 stores binary pixels immediately after the header, including whitespace-valued pixels.
    header = re.match(rb"P5\n(\d+) (\d+)\n255\n", output)
    if not header:
        return False
    pixels = output[header.end():]
    width, height = map(int, header.groups())
    return bool(pixels) and len(pixels) == width * height and max(pixels) - min(pixels) <= 12


async def _find_pdf_ocr_candidates(
    pdf_path: Path, pages: Sequence[str], sparse_pages: list[int], max_pages: int,
) -> list[int]:
    pages_with_text = {page for page in sparse_pages if pages[page - 1].strip()}
    image_pages = await _pages_with_large_images(pdf_path) if pages_with_text else None
    candidates = []
    for page in sparse_pages:
        if page in pages_with_text and image_pages is not None and page not in image_pages:
            continue
        if await _is_blank_pdf_page(pdf_path, page):
            continue
        candidates.append(page)
        if len(candidates) > max_pages:
            break
    return candidates


async def ocr_pdf_pages(
    *,
    pdf_bytes: bytes | Path,
    extracted_pages: Sequence[str],
    filename: str,
    ocr_fn: OcrFn,
    max_pages: int = 25,
    min_page_chars: int = 40,
    render_page: Optional[Callable[[bytes, int], Awaitable[Optional[bytes]]]] = None,
    count_pages: Callable[[bytes], Awaitable[Optional[int]]] = count_pdf_pages,
    on_progress: Optional[Callable[[int, int], None]] = None,
) -> Dict[str, object]:
    detected_count = await count_pages(pdf_bytes)
    total_pages = max(1, len(extracted_pages), detected_count or 1)
    pages = [extracted_pages[i] if i < len(extracted_pages) else "" for i in range(total_pages)]

    sparse_pages = [
        idx + 1
        for idx, page_text in enumerate(pages)
        if len(re.sub(r"\s+", "", page_text)) < min_page_chars
    ]

    directory = None
    pdf_path = pdf_bytes if isinstance(pdf_bytes, Path) else None
    try:
        try:
            directory = tempfile.TemporaryDirectory(prefix="aryama-ocr-", ignore_cleanup_errors=True)
            if pdf_path is None:
                input_path = Path(directory.name) / "input.pdf"
                await asyncio.to_thread(input_path.write_bytes, pdf_bytes)
                pdf_path = input_path
        except OSError:
            if isinstance(pdf_bytes, Path):
                raise

        if pdf_path is not None:
            large_image_pages = await _pages_with_large_images(pdf_path) or set()
            if large_image_pages:
                sparse_set = set(sparse_pages)
                image_char_threshold = max(min_page_chars, 200)
                for p in sorted(large_image_pages):
                    if 1 <= p <= total_pages and p not in sparse_set:
                        if len(re.sub(r"\s+", "", pages[p - 1])) < image_char_threshold:
                            sparse_set.add(p)
                sparse_pages = sorted(sparse_set)

        if not sparse_pages:
            return {"pages": pages, "ocr_used": False, "ocr_pages": [], "warnings": []}

        warnings: List[str] = []
        candidates = (
            await _find_pdf_ocr_candidates(pdf_path, pages, sparse_pages, max_pages)
            if pdf_path is not None else sparse_pages[:max_pages + 1]
        )
        to_process = candidates[:max_pages]
        if len(candidates) > max_pages:
            warnings.append(f"OCR page limit reached ({max_pages} pages); remaining scanned pages were skipped.")

        ocr_pages: set[int] = set()
        page_warnings: dict[int, list[str]] = {}
        needs_fallback: set[int] = set()
        pending = iter(to_process)
        completed = 0
        if on_progress and to_process:
            on_progress(0, len(to_process))

        def advance():
            nonlocal completed
            completed += 1
            if on_progress:
                on_progress(completed, len(to_process))

        async def recognize(page_num: int, data: bytes, mime_type: str):
            try:
                res = await ocr_fn(data, mime_type, filename=filename, page_number=page_num)
                text = str(res.get("text") or "").strip()
                if text:
                    existing = (pages[page_num - 1] or "").strip()
                    if existing and len(re.sub(r"\s+", "", existing)) >= min_page_chars and existing not in text:
                        pages[page_num - 1] = f"{existing}\n\n{text}"
                    else:
                        pages[page_num - 1] = text
                    ocr_pages.add(page_num)
                if res.get("warnings"):
                    page_warnings[page_num] = list(res["warnings"])
            except Exception as exc:
                page_warnings[page_num] = [f"OCR failed on page {page_num}: {exc}"]

        async def worker():
            for page in pending:
                try:
                    if render_page is not None:
                        png = await render_page(pdf_bytes, page)
                    elif pdf_path is not None:
                        png = await _render_pdf_page(pdf_path, Path(directory.name) / f"page-{page}", page)
                    else:
                        png = await render_pdf_page_to_png(pdf_bytes, page)
                    if not png:
                        needs_fallback.add(page)
                        continue
                    await recognize(page, png, "image/png")
                except Exception as exc:
                    page_warnings[page] = [f"OCR failed on page {page}: {exc}"]
                advance()

        await asyncio.gather(*(worker() for _ in range(min(3, len(to_process)))))

        size = pdf_bytes.stat().st_size if isinstance(pdf_bytes, Path) else len(pdf_bytes)
        allow_direct_pdf = size <= MAX_DIRECT_PDF_OCR_BYTES
        for page in to_process:
            if page not in needs_fallback:
                continue
            if allow_direct_pdf:
                allow_direct_pdf = False
                raw = await asyncio.to_thread(pdf_bytes.read_bytes) if isinstance(pdf_bytes, Path) else pdf_bytes
                await recognize(page, raw, "application/pdf")
            else:
                page_warnings[page] = [f"Could not render page {page} for OCR."]
            advance()
        for page in to_process:
            warnings.extend(page_warnings.get(page, []))
        return {
            "pages": pages,
            "ocr_used": bool(ocr_pages),
            "ocr_pages": [page for page in to_process if page in ocr_pages],
            "warnings": warnings,
        }
    finally:
        if directory is not None:
            directory.cleanup()
