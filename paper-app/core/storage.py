from __future__ import annotations

import json
import math
import re
import tempfile
import uuid
from datetime import datetime
from pathlib import Path
from typing import Any

from pypdf import PdfReader


def _clean_text(text: str) -> str:
    text = str(text or "").encode("utf-8", errors="replace").decode("utf-8")
    text = text.replace("\x00", " ")
    text = re.sub(r"[ \t]+", " ", text)
    text = re.sub(r"\n{3,}", "\n\n", text)
    return text.strip()


def _split_page_text(text: str, size: int = 1200, overlap: int = 180) -> list[str]:
    text = _clean_text(text)
    if len(text) <= size:
        return [text] if text else []
    chunks = []
    start = 0
    while start < len(text):
        end = min(start + size, len(text))
        if end < len(text):
            cut = text.rfind("。", start, end)
            if cut < start:
                cut = text.rfind(". ", start, end)
            if cut > start + size // 2:
                end = cut + 1
        chunk = text[start:end].strip()
        if chunk:
            chunks.append(chunk)
        if end >= len(text):
            break
        start = max(end - overlap, start + 1)
    return chunks


def _safe_name(filename: str) -> str:
    stem = Path(filename).stem
    stem = re.sub(r"[^\w\u4e00-\u9fff-]+", "-", stem).strip("-")
    return stem[:60] or "document"


def extract_pdf_with_pymupdf(path: Path) -> list[dict[str, Any]] | None:
    try:
        import pymupdf
    except ImportError:
        return None

    try:
        pymupdf.TOOLS.mupdf_display_errors(False)
        pymupdf.TOOLS.mupdf_display_warnings(False)
        with pymupdf.open(str(path)) as document:
            return [
                {"page": index, "text": _clean_text(page.get_text("text") or "")}
                for index, page in enumerate(document, start=1)
            ]
    except Exception:
        return None


def extract_pdf_with_pypdf(path: Path) -> list[dict[str, Any]]:
    reader = PdfReader(str(path))
    pages = []
    for index, page in enumerate(reader.pages, start=1):
        try:
            text = page.extract_text() or ""
        except Exception:
            text = ""
        pages.append({"page": index, "text": _clean_text(text)})
    return pages


def _repair_pdf_with_pikepdf(path: Path) -> Path | None:
    try:
        import pikepdf
    except ImportError:
        return None

    repaired = Path(tempfile.gettempdir()) / f"paper-repair-{uuid.uuid4().hex}.pdf"
    try:
        with pikepdf.open(str(path), attempt_recovery=True) as document:
            document.save(str(repaired))
        return repaired
    except Exception:
        repaired.unlink(missing_ok=True)
        return None


def extract_pdf(path: Path) -> list[dict[str, Any]]:
    reader_error: Exception | None = None
    pages: list[dict[str, Any]] = []
    try:
        pages = extract_pdf_with_pypdf(path)
    except Exception as exc:
        reader_error = exc

    if any(page["text"] for page in pages):
        return pages

    fallback_pages = extract_pdf_with_pymupdf(path)
    if fallback_pages is not None and any(page["text"] for page in fallback_pages):
        return fallback_pages

    repaired_path = _repair_pdf_with_pikepdf(path)
    if repaired_path:
        try:
            repaired_pages: list[dict[str, Any]] = []
            try:
                repaired_pages = extract_pdf_with_pypdf(repaired_path)
            except Exception:
                fallback_pages = extract_pdf_with_pymupdf(repaired_path)
                repaired_pages = fallback_pages or []
            if any(page["text"] for page in repaired_pages):
                return repaired_pages
        finally:
            repaired_path.unlink(missing_ok=True)

    if reader_error:
        raise reader_error
    return pages


def extract_plain_text(path: Path) -> list[dict[str, Any]]:
    text = _clean_text(path.read_text(encoding="utf-8", errors="replace"))
    size = 4500
    return [
        {"page": math.ceil((start + 1) / size), "text": text[start : start + size]}
        for start in range(0, len(text), size)
        if text[start : start + size].strip()
    ]


def _write_json_atomic(path: Path, payload: str) -> None:
    temporary = path.with_name(f"{path.name}.tmp")
    try:
        temporary.write_text(payload, encoding="utf-8")
        temporary.replace(path)
    except Exception:
        temporary.unlink(missing_ok=True)
        raise


class DocumentStore:
    """All document operations are scoped to one user's workspace."""

    def __init__(self, workspace: Path):
        self.workspace = workspace
        self.upload_dir = workspace / "uploads"
        self.document_dir = workspace / "documents"
        self.export_dir = workspace / "exports"
        for directory in (self.upload_dir, self.document_dir, self.export_dir):
            directory.mkdir(parents=True, exist_ok=True)

    def ingest_file(self, path: Path, original_name: str) -> dict[str, Any]:
        suffix = path.suffix.lower()
        if suffix == ".pdf":
            pages = extract_pdf(path)
        elif suffix in {".txt", ".md"}:
            pages = extract_plain_text(path)
        else:
            raise ValueError("仅支持 PDF、TXT、MD 文件")

        if not any(page["text"] for page in pages):
            raise ValueError(
                "未能提取文本。可能是扫描版PDF，请先用OCR处理后再上传。"
            )

        document_id = f"{_safe_name(original_name)}-{uuid.uuid4().hex[:10]}"
        stored_name = f"{document_id}{suffix}"
        stored_path = self.upload_dir / stored_name

        chunks = []
        for page in pages:
            for sequence, text in enumerate(
                _split_page_text(page["text"]), start=1
            ):
                chunks.append(
                    {
                        "chunk_id": f"{document_id}-p{page['page']}-c{sequence}",
                        "document_id": document_id,
                        "page": page["page"],
                        "text": text,
                    }
                )

        document = {
            "document_id": document_id,
            "title": _clean_text(Path(original_name).stem),
            "filename": _clean_text(Path(original_name).name),
            "stored_name": stored_name,
            "file_type": suffix.lstrip("."),
            "pages": len(pages),
            "characters": sum(len(page["text"]) for page in pages),
            "chunks": chunks,
            "created_at": datetime.now().isoformat(timespec="seconds"),
        }
        payload = json.dumps(document, ensure_ascii=False, allow_nan=False)
        output = self.document_dir / f"{document_id}.json"
        path.replace(stored_path)
        try:
            _write_json_atomic(output, payload)
        except Exception:
            output.unlink(missing_ok=True)
            stored_path.unlink(missing_ok=True)
            raise
        return document

    def load_documents(self) -> list[dict[str, Any]]:
        documents = []
        for path in sorted(self.document_dir.glob("*.json")):
            try:
                documents.append(json.loads(path.read_text(encoding="utf-8")))
            except (OSError, json.JSONDecodeError):
                continue
        return documents

    def get_document(self, document_id: str) -> dict[str, Any] | None:
        for document in self.load_documents():
            if document.get("document_id") == document_id:
                return document
        return None

    def delete_document(self, document_id: str) -> bool:
        document = self.get_document(document_id)
        if not document:
            return False
        document_path = self.document_dir / f"{document['document_id']}.json"
        document_path.unlink(missing_ok=True)
        stored_name = Path(str(document.get("stored_name", ""))).name
        if stored_name:
            (self.upload_dir / stored_name).unlink(missing_ok=True)
        return True

    def all_chunks(self, document_ids: list[str] | None = None) -> list[dict[str, Any]]:
        selected = set(document_ids or [])
        chunks = []
        for document in self.load_documents():
            if not selected or document["document_id"] in selected:
                chunks.extend(document.get("chunks", []))
        return chunks
