from __future__ import annotations

import csv
import hmac
import io
import json
import os
import re
import secrets
import shutil
import uuid
from datetime import datetime
from pathlib import Path
from typing import Any

from flask import (
    Flask,
    Blueprint,
    abort,
    current_app,
    g,
    jsonify,
    redirect,
    render_template,
    request,
    send_from_directory,
    session,
    url_for,
)
from werkzeug.middleware.proxy_fix import ProxyFix

from core.config import (
    ModelConfig,
    app_settings,
    validate_model_payload,
)
from core.llm import MissingAPIKeyError, ModelOutputError, chat_json
from core.management import management_bp
from core.prompts import (
    RAG_PROMPT,
    SCREENING_PROMPT,
    SUMMARY_REPAIR_PROMPT,
    SUMMARY_PROMPT,
)
from core.rag import (
    BM25Index,
    expand_retrieval_query,
    format_context,
    normalize_for_match,
    validate_evidence,
)
from core.storage import DocumentStore
from core.system_settings import ModelPresetStore
from core.user_model_settings import (
    create_personal_model,
    delete_personal_model,
    effective_model_state,
    model_settings_state,
    personal_model_dict,
    save_selected_model,
    update_personal_model,
    user_model_preference_store,
)
from core.users import UserStore


bp = Blueprint("main", __name__)

CLASSROOM_SAMPLE_FILENAMES = (
    "Remote_Blood_Pressure_Management_RCT.txt",
    "MoodAngels_Psychiatry_Diagnosis.pdf",
)


def _workspace_for(user_id: int) -> DocumentStore:
    data_dir = Path(current_app.config["DATA_DIR"])
    return DocumentStore(data_dir / "users" / str(user_id))


def _api_request() -> bool:
    return request.path.startswith("/api/") or request.path.startswith("/exports/")


def _safe_next_url(value: str) -> str:
    candidate = str(value or "").strip()
    if candidate.startswith("/") and not candidate.startswith("//"):
        return candidate
    return ""


def _csrf_token() -> str:
    token = session.get("csrf_token")
    if not token:
        token = secrets.token_urlsafe(32)
        session["csrf_token"] = token
    return str(token)


@bp.before_app_request
def load_authenticated_user():
    g.user = None
    g.document_store = None
    user_id = session.get("user_id")
    if user_id is not None:
        user = current_app.extensions["paper_users"].get_by_id(user_id)
        if user and user["is_active"]:
            g.user = user
            g.document_store = _workspace_for(user["id"])
        else:
            session.clear()


@bp.before_app_request
def require_authenticated_user():
    public_endpoints = {
        "main.health",
        "main.login",
        "main.login_submit",
        "main.robots",
        "static",
    }
    if request.endpoint in public_endpoints or request.endpoint is None:
        return None
    if g.user is None:
        if _api_request():
            return jsonify({"error": "请先登录"}), 401
        return redirect(
            url_for(
                "main.login",
                next=request.full_path if request.query_string else request.path,
            )
        )
    return None


@bp.before_app_request
def protect_state_changing_requests():
    if request.method not in {"POST", "PUT", "PATCH", "DELETE"}:
        return None
    submitted = request.headers.get("X-CSRF-Token") or request.form.get("csrf_token")
    expected = session.get("csrf_token")
    if submitted and expected and hmac.compare_digest(str(submitted), str(expected)):
        return None
    if request.endpoint == "main.login_submit":
        return redirect(url_for("main.login", expired="1"), code=303)
    if _api_request():
        return jsonify({"error": "会话校验失败，请刷新页面后重试"}), 400
    abort(400, description="会话校验失败")


def _selected_document_ids(payload: dict[str, Any]) -> list[str]:
    ids = payload.get("document_ids") or []
    if not isinstance(ids, list):
        return []
    return [str(value) for value in ids]


def _document_context(document: dict[str, Any], max_chars: int = 30000) -> str:
    chunks = document.get("chunks", [])
    if not chunks:
        return ""
    keywords = ["objective", "method", "result", "conclusion", "目的", "方法", "结果", "结论"]
    keyword_index = BM25Index(chunks)
    keyword_hits = []
    for keyword in keywords:
        keyword_hits.extend(keyword_index.search(keyword, top_k=3))

    # Keep the opening and closing sections before filling with keyword hits.
    candidates = chunks[:2] + keyword_hits + chunks[-4:] + chunks
    chunk_order = {chunk["chunk_id"]: index for index, chunk in enumerate(chunks)}
    selected = []
    selected_ids = set()
    total = 0
    for chunk in candidates:
        chunk_id = chunk["chunk_id"]
        if chunk_id in selected_ids:
            continue
        text = f"[SOURCE: {chunk['document_id']} | PAGE: {chunk['page']}]\n{chunk['text']}"
        if total + len(text) > max_chars:
            continue
        selected.append((chunk_order[chunk_id], text))
        selected_ids.add(chunk_id)
        total += len(text)
    selected.sort(key=lambda item: item[0])
    return "\n\n".join(text for _, text in selected)


def _summary_focus_context(document: dict[str, Any], max_chars: int = 6000) -> str:
    chunks = document.get("chunks", [])
    if not chunks:
        return ""
    pattern = re.compile(
        r"\b(conclusions?|discussion|limitations?|future work|first tests?|we found)\b",
        re.IGNORECASE,
    )
    candidates = []
    for index, chunk in enumerate(chunks):
        text = chunk.get("text", "")
        if index == 0 or index >= len(chunks) - 3 or pattern.search(text):
            candidates.append(chunk)
            if pattern.search(text) and index + 1 < len(chunks):
                candidates.append(chunks[index + 1])
    selected = []
    selected_ids = set()
    total = 0
    for chunk in candidates:
        if chunk["chunk_id"] in selected_ids:
            continue
        text = f"[SOURCE: {chunk['document_id']} | PAGE: {chunk['page']}]\n{chunk['text']}"
        if total + len(text) > max_chars:
            continue
        selected.append(chunk)
        selected_ids.add(chunk["chunk_id"])
        total += len(text)
    return format_context(selected)


def _records_from_payload(payload: dict[str, Any]) -> list[dict[str, str]]:
    records = payload.get("records")
    if isinstance(records, list):
        return [
            {str(key): str(value) for key, value in record.items()}
            for record in records
            if isinstance(record, dict)
        ][:30]
    csv_text = str(payload.get("csv_text", "")).strip()
    if not csv_text:
        return []
    reader = csv.DictReader(io.StringIO(csv_text))
    return [
        {key.strip(): (value or "").strip() for key, value in row.items()}
        for row in reader
    ][:30]


def _locate_summary_quote(
    chunks: list[dict[str, Any]], quote: str
) -> tuple[dict[str, Any] | None, str]:
    normalized_quote = normalize_for_match(quote)
    if not normalized_quote:
        return None, quote
    for chunk in chunks:
        if normalized_quote in normalize_for_match(chunk.get("text", "")):
            return chunk, quote

    # A model sometimes joins adjacent sentences into one quote. Keep only a
    # sentence that is still verbatim in one chunk, rather than fuzzy-matching it.
    sentence_candidates = sorted(
        (
            part.strip()
            for part in re.split(r"(?<=[.!?。！？])\s+|\n+", quote)
            if part.strip()
        ),
        key=len,
        reverse=True,
    )
    for sentence in sentence_candidates:
        normalized_sentence = normalize_for_match(sentence)
        if len(normalized_sentence) < 12:
            continue
        for chunk in chunks:
            if normalized_sentence in normalize_for_match(chunk.get("text", "")):
                return chunk, sentence
    return None, quote


def _validated_summary_evidence(
    document: dict[str, Any], evidence: Any
) -> list[dict[str, Any]]:
    if not isinstance(evidence, list):
        return []
    document_id = document["document_id"]
    chunks = document.get("chunks", [])
    valid_pages = {chunk["page"] for chunk in chunks}
    validated = []
    seen = set()
    for item in evidence:
        if not isinstance(item, dict):
            continue
        quote = str(item.get("quote", "")).strip()
        if not normalize_for_match(quote):
            continue
        matching_chunk, quote = _locate_summary_quote(chunks, quote)
        normalized_quote = normalize_for_match(quote)
        item_page = item.get("page")
        page = matching_chunk["page"] if matching_chunk else item_page
        if not isinstance(page, int) or page not in valid_pages:
            page = None
        dedupe_key = (normalized_quote, page)
        if dedupe_key in seen:
            continue
        seen.add(dedupe_key)
        verified = matching_chunk is not None
        validated.append(
            {
                "source_ref": f"{document_id}#p{page}" if page is not None else "",
                "quote": quote,
                "page": page,
                "verified_in_context": verified,
                "note": (
                    "引用片段可在该文献中定位"
                    if verified
                    else "未能在文献文本中定位该引用，需人工打开原文确认"
                ),
            }
        )
    return validated


def _summary_evidence_score(evidence: list[dict[str, Any]]) -> tuple[int, int, int]:
    verified = sum(1 for item in evidence if item["verified_in_context"])
    return verified, len(evidence), -sum(1 for item in evidence if not item["page"])


def _summary_evidence_needs_repair(evidence: list[dict[str, Any]]) -> bool:
    verified, total, _ = _summary_evidence_score(evidence)
    return total < 3 or verified < 2 or verified * 4 < total * 3


def _has_summary_value(value: Any) -> bool:
    values = value if isinstance(value, list) else [value]
    missing = {"", "not_found", "not_applicable", "n/a", "none"}
    return any(
        str(item or "").strip().lower() not in missing
        for item in values
    )


def _is_concrete_summary_key_result(value: Any) -> bool:
    concrete_result = re.compile(
        r"(?:初步|首次|第一轮).{0,12}(?:测试|实验).{0,36}"
        r"(?:表明|显示|发现|证明)|"
        r"(?:first|initial).{0,32}(?:tests?|experiments?).{0,36}"
        r"(?:showed|indicated|revealed|suggested)|"
        r"(?:结果|实验|测试|研究).{0,12}(?:表明|显示|发现)|"
        r"(?:we|our).{0,24}(?:found|observed|showed|demonstrated)|"
        r"(?:results?|tests?|experiments?).{0,24}"
        r"(?:show|indicate|suggest|demonstrate|reveal)|"
        r"(?:accuracy|performance|effectiveness|efficiency).{0,24}"
        r"(?:improved|increased|decreased|higher|lower|better)|"
        r"(?:准确率|性能|效果|效率).{0,18}"
        r"(?:提高|提升|降低|更高|更低|更好|较高|较低|有效)|"
        r"(?:展示了|体现出|表明|反映出).{0,18}(?:价值|效果|优势|可行性|利益)|"
        r"(?:仅适用于|适用于|优于|低于|高于)",
        re.IGNORECASE,
    )
    return bool(concrete_result.search(str(value)))


def _summary_key_results_need_repair(value: Any) -> bool:
    values = value if isinstance(value, list) else [value]
    return not any(
        _is_concrete_summary_key_result(item)
        for item in values
        if _has_summary_value(item)
    )


def _clean_summary_key_results(value: Any) -> Any:
    if not isinstance(value, list):
        return value
    concrete = [item for item in value if _is_concrete_summary_key_result(item)]
    return concrete or value


def _clean_summary_limitations(result: dict[str, Any]) -> None:
    limitations = result.get("limitations")
    if not isinstance(limitations, list):
        return
    key_result_texts = {
        normalize_for_match(str(item))
        for item in result.get("key_results", [])
        if _has_summary_value(item)
    }
    result["limitations"] = [
        item
        for item in limitations
        if normalize_for_match(str(item)) not in key_result_texts
    ]


def _summary_needs_repair(
    result: dict[str, Any], evidence: list[dict[str, Any]]
) -> bool:
    return (
        _summary_evidence_needs_repair(evidence)
        or not _has_summary_value(result.get("key_results"))
        or _summary_key_results_need_repair(result.get("key_results"))
        or not _has_summary_value(result.get("methods_or_approach"))
    )


def _chat_json_with_retry(messages: list[dict[str, str]]) -> dict[str, Any]:
    try:
        return chat_json(messages)
    except ModelOutputError as exc:
        retry_tokens = min(max(exc.max_tokens * 2, 4096), 8000)
        strict_messages = messages + [
            {
                "role": "user",
                "content": (
                    "上一次响应不是合法JSON或内容被截断。请严格按既定字段重新输出，"
                    "保持内容精简，只返回一个完整JSON对象，"
                    "不要添加解释、前言或Markdown代码块。"
                ),
            }
        ]
        try:
            return chat_json(strict_messages, max_tokens=retry_tokens)
        except ModelOutputError as retry_exc:
            if retry_exc.truncated:
                raise ModelOutputError(
                    (
                        "模型连续两次输出被截断，请提高该模型的 Max Tokens，"
                        "或确认推理服务允许更大的输出长度"
                    ),
                    finish_reason=retry_exc.finish_reason,
                    truncated=True,
                    max_tokens=retry_exc.max_tokens,
                ) from retry_exc
            raise


@bp.get("/login")
def login():
    if g.user is not None:
        return redirect(url_for("main.index"))
    return render_template(
        "login.html",
        csrf_token=_csrf_token(),
        error=(
            "登录页面已过期，请重新输入用户名和密码。"
            if request.args.get("expired") == "1"
            else ""
        ),
        username="",
        next_url=_safe_next_url(request.args.get("next", "")),
    )


@bp.post("/login")
def login_submit():
    username = str(request.form.get("username", "")).strip()
    password = str(request.form.get("password", ""))
    next_url = _safe_next_url(request.form.get("next", ""))
    user = current_app.extensions["paper_users"].authenticate(username, password)
    if not user:
        return (
            render_template(
                "login.html",
                csrf_token=_csrf_token(),
                error="用户名或密码错误，或账号已停用。",
                username=username,
                next_url=next_url,
            ),
            401,
        )

    session.clear()
    session.permanent = True
    session["user_id"] = user["id"]
    session["csrf_token"] = secrets.token_urlsafe(32)
    if next_url:
        return redirect(next_url)
    if user["is_admin"]:
        return redirect(url_for("management.dashboard"))
    return redirect(url_for("main.index"))


@bp.post("/logout")
def logout():
    session.clear()
    return redirect(url_for("main.login"))


@bp.get("/")
def index():
    model_state = effective_model_state()
    return render_template(
        "index.html",
        csrf_token=_csrf_token(),
        current_user=g.user,
        **model_state,
    )


@bp.get("/robots.txt")
def robots():
    return "User-agent: *\nDisallow: /\n", 200, {"Content-Type": "text/plain; charset=utf-8"}


@bp.get("/api/health")
def health():
    model_state = effective_model_state()
    return jsonify(
        {
            "status": "ok",
            "model_configured": model_state["model_configured"],
        }
    )


@bp.get("/api/session")
def session_info():
    model_state = effective_model_state()
    return jsonify(
        {
            "username": g.user["username"],
            "display_name": g.user["display_name"],
            "document_count": len(g.document_store.load_documents()),
            **model_state,
        }
    )


@bp.get("/api/model-settings")
def get_model_settings():
    return jsonify(model_settings_state())


@bp.put("/api/model-settings")
def save_model_settings():
    payload = request.get_json(silent=True)
    if not isinstance(payload, dict):
        return jsonify({"error": "请求格式错误"}), 400
    forbidden = {
        "base_url",
        "model",
        "api_key",
        "clear_api_key",
        "use_default",
        "label",
        "temperature",
        "max_tokens",
        "timeout",
    }.intersection(payload)
    if forbidden:
        return jsonify({"error": "选择模型时不能修改连接信息"}), 400
    preset_id = str(payload.get("preset_id", "")).strip()
    if not preset_id:
        return jsonify({"error": "请选择模型预设"}), 400
    source = str(payload.get("source", "admin")).strip() or "admin"
    try:
        state = save_selected_model(g.user["id"], source, preset_id)
    except ValueError as exc:
        return jsonify({"error": str(exc)}), 400
    return jsonify(state)


@bp.get("/api/models")
def list_personal_models():
    state = model_settings_state()
    return jsonify(
        {
            "personal_models": state["personal_models"],
            "selected_model_source": state["selected_model_source"],
            "selected_model_id": state["selected_model_id"],
        }
    )


@bp.post("/api/models")
def create_user_model():
    payload = request.get_json(silent=True)
    if not isinstance(payload, dict):
        return jsonify({"error": "请求格式错误"}), 400
    try:
        label, config = validate_model_payload(payload)
        preset = create_personal_model(g.user["id"], label, config)
    except ValueError as exc:
        return jsonify({"error": str(exc)}), 400
    return jsonify(
        {"preset": personal_model_dict(preset), **model_settings_state()}
    ), 201


@bp.put("/api/models/<preset_id>")
def update_user_model(preset_id: str):
    payload = request.get_json(silent=True)
    if not isinstance(payload, dict):
        return jsonify({"error": "请求格式错误"}), 400
    current = user_model_preference_store(
        g.user["id"]
    ).get_personal_model(preset_id)
    if current is None:
        return jsonify({"error": "个人模型不存在"}), 404
    try:
        label, config = validate_model_payload(payload, current.config)
        preset = update_personal_model(
            g.user["id"], preset_id, label, config
        )
    except ValueError as exc:
        return jsonify({"error": str(exc)}), 400
    if preset is None:
        return jsonify({"error": "个人模型不存在"}), 404
    return jsonify(
        {"preset": personal_model_dict(preset), **model_settings_state()}
    )


@bp.delete("/api/models/<preset_id>")
def delete_user_model(preset_id: str):
    if not delete_personal_model(g.user["id"], preset_id):
        return jsonify({"error": "个人模型不存在"}), 404
    return jsonify({"status": "deleted", **model_settings_state()})


@bp.get("/api/documents")
def documents():
    items = []
    for document in g.document_store.load_documents():
        items.append(
            {
                "document_id": document["document_id"],
                "title": document["title"],
                "filename": document["filename"],
                "pages": document["pages"],
                "chunks": len(document["chunks"]),
                "characters": document["characters"],
                "created_at": document["created_at"],
            }
        )
    return jsonify({"documents": items})


@bp.post("/api/documents")
def upload_documents():
    uploaded = request.files.getlist("files")
    if not uploaded:
        return jsonify({"error": "请选择至少一个文件"}), 400
    saved = []
    errors = []
    for upload in uploaded[:20]:
        if not upload.filename:
            continue
        original_name = str(upload.filename).replace("\\", "/").rsplit("/", 1)[-1]
        if not original_name:
            continue
        suffix = Path(original_name).suffix.lower()
        if suffix not in {".pdf", ".txt", ".md"}:
            errors.append(f"{original_name}: 不支持的文件类型")
            continue
        temporary = g.document_store.upload_dir / f"upload-{uuid.uuid4().hex}{suffix}"
        upload.save(temporary)
        try:
            document = g.document_store.ingest_file(temporary, original_name)
            saved.append(
                {
                    "document_id": document["document_id"],
                    "title": document["title"],
                    "pages": document["pages"],
                    "chunks": len(document["chunks"]),
                }
            )
        except ValueError as exc:
            temporary.unlink(missing_ok=True)
            errors.append(f"{original_name}: {exc}")
    status = 200 if saved else 400
    return jsonify({"documents": saved, "errors": errors}), status


@bp.post("/api/documents/examples")
def import_classroom_examples():
    sample_dir = Path(current_app.config["CLASSROOM_SAMPLES_DIR"])
    existing_filenames = {
        str(document.get("filename", ""))
        for document in g.document_store.load_documents()
    }
    imported = []
    skipped = []
    errors = []
    for filename in CLASSROOM_SAMPLE_FILENAMES:
        if filename in existing_filenames:
            skipped.append(filename)
            continue
        source = sample_dir / filename
        if not source.is_file():
            errors.append(f"{filename}: 示例文件不存在")
            continue
        temporary = (
            g.document_store.upload_dir
            / f"example-{uuid.uuid4().hex}{source.suffix.lower()}"
        )
        try:
            shutil.copyfile(source, temporary)
            document = g.document_store.ingest_file(temporary, filename)
        except (OSError, ValueError) as exc:
            temporary.unlink(missing_ok=True)
            errors.append(f"{filename}: {exc}")
            continue
        existing_filenames.add(filename)
        imported.append(
            {
                "document_id": document["document_id"],
                "title": document["title"],
                "pages": document["pages"],
                "chunks": len(document["chunks"]),
            }
        )
    status = 200 if imported or skipped else 400
    return jsonify(
        {"documents": imported, "skipped": skipped, "errors": errors}
    ), status


@bp.delete("/api/documents/<document_id>")
def remove_document(document_id: str):
    if not g.document_store.delete_document(document_id):
        return jsonify({"error": "未找到文献"}), 404
    return jsonify({"status": "deleted"})


@bp.post("/api/summarize")
def summarize():
    payload = request.get_json(silent=True) or {}
    ids = _selected_document_ids(payload)
    if not ids:
        return jsonify({"error": "请选择至少一篇文献"}), 400
    results = []
    for document_id in ids:
        document = g.document_store.get_document(document_id)
        if not document:
            results.append({"document_id": document_id, "error": "未找到文献"})
            continue
        context = _document_context(document)
        focus_context = _summary_focus_context(document)
        messages = [
            {
                "role": "system",
                "content": SUMMARY_PROMPT,
            },
            {
                "role": "user",
                "content": (
                    f"document_id: {document_id}\n"
                    f"【重点结论片段】\n{focus_context}\n\n"
                    f"【论文全文】\n{context}"
                ),
            },
        ]
        try:
            result = _chat_json_with_retry(messages)
            result["mode"] = "model"
            initial_evidence = _validated_summary_evidence(
                document, result.get("evidence", [])
            )
            if _summary_needs_repair(result, initial_evidence):
                try:
                    repaired = _chat_json_with_retry(
                        messages
                        + [
                            {
                                "role": "assistant",
                                "content": json.dumps(
                                    {
                                        key: value
                                        for key, value in result.items()
                                        if key != "evidence"
                                    },
                                    ensure_ascii=False,
                                ),
                            },
                            {"role": "user", "content": SUMMARY_REPAIR_PROMPT},
                        ]
                    )
                    repaired_evidence = _validated_summary_evidence(
                        document, repaired.get("evidence", [])
                    )
                    repair_fields = [
                        "paper_type",
                        "research_problem",
                        "objective",
                        "study_design",
                        "data_or_setting",
                        "methods_or_approach",
                        "outcomes",
                        "key_results",
                        "contributions",
                        "statistical_metrics",
                        "limitations",
                        "uncertainties",
                    ]
                    for field in repair_fields:
                        if field == "key_results":
                            continue
                        if not _has_summary_value(result.get(field)) and _has_summary_value(
                            repaired.get(field)
                        ):
                            result[field] = repaired[field]
                    repaired_key_results = repaired.get("key_results")
                    if (
                        _summary_key_results_need_repair(result.get("key_results"))
                        and not _summary_key_results_need_repair(repaired_key_results)
                    ) or (
                        not _has_summary_value(result.get("key_results"))
                        and _has_summary_value(repaired_key_results)
                    ):
                        result["key_results"] = repaired_key_results
                    if _summary_evidence_score(repaired_evidence) > _summary_evidence_score(
                        initial_evidence
                    ):
                        result["evidence"] = repaired_evidence
                except (RuntimeError, ValueError):
                    pass
        except MissingAPIKeyError:
            first_chunks = document["chunks"][:3]
            result = {
                "document_id": document_id,
                "title": document["title"],
                "mode": "offline",
                "note": "未配置API Key，以下仅为可回查文本片段；结构化总结需配置模型。",
                "evidence": [
                    {
                        "source_ref": f"{chunk['document_id']}#p{chunk['page']}",
                        "quote": chunk["text"][:500],
                        "page": chunk["page"],
                    }
                    for chunk in first_chunks
                ],
                "need_human_review": True,
            }
        except RuntimeError as exc:
            result = {"document_id": document_id, "error": str(exc)}
        except ValueError as exc:
            result = {"document_id": document_id, "error": str(exc)}
        result["document_id"] = document_id
        result["document_title"] = document["title"]
        result["filename"] = document["filename"]
        if "key_results" in result:
            result["key_results"] = _clean_summary_key_results(result["key_results"])
            _clean_summary_limitations(result)
        result["evidence"] = _validated_summary_evidence(
            document, result.get("evidence", [])
        )
        result["evidence_total"] = len(result["evidence"])
        result["evidence_verified"] = sum(
            1 for item in result["evidence"] if item["verified_in_context"]
        )
        results.append(result)
    return jsonify({"results": results})


@bp.post("/api/rag")
def rag_answer():
    payload = request.get_json(silent=True) or {}
    question = str(payload.get("question", "")).strip()
    if not question:
        return jsonify({"error": "请输入问题"}), 400
    try:
        top_k = int(payload.get("top_k", 8))
    except (TypeError, ValueError):
        top_k = 8
    top_k = min(max(top_k, 1), 20)
    ids = _selected_document_ids(payload)
    chunks = [
        chunk
        for document in g.document_store.load_documents()
        for chunk in document["chunks"]
    ]
    if ids:
        selected_ids = set(ids)
        chunks = [chunk for chunk in chunks if chunk["document_id"] in selected_ids]
    if not chunks:
        return jsonify({"error": "请先上传并选择文献"}), 400

    retrieved = BM25Index(chunks).search(
        expand_retrieval_query(question), top_k=top_k
    )
    if not retrieved:
        return jsonify({"error": "没有检索到相关文本，请换个问法或上传资料"}), 400
    context = format_context(retrieved)
    try:
        result = _chat_json_with_retry(
            [
                {"role": "system", "content": RAG_PROMPT},
                {
                    "role": "user",
                    "content": f"用户问题：{question}\n\n检索上下文：\n{context}",
                },
            ]
        )
        result["question"] = question
        result["mode"] = "model"
        result["evidence"] = validate_evidence(result.get("evidence", []), retrieved)
    except MissingAPIKeyError:
        result = {
            "question": question,
            "answer": "insufficient_information：未配置API Key，系统仅完成本地检索，不能生成结论。",
            "judgment": "insufficient_information",
            "uncertainty": "缺少模型配置；请人工阅读以下片段。",
            "need_human_review": True,
            "mode": "offline",
            "evidence": [
                {
                    "source_ref": f"{chunk['document_id']}#p{chunk['page']}",
                    "quote": chunk["text"][:600],
                    "page": chunk["page"],
                    "verified_in_context": True,
                    "note": "本地检索片段",
                }
                for chunk in retrieved
            ],
        }
    except ValueError as exc:
        return jsonify({"error": str(exc)}), 502
    except RuntimeError as exc:
        return jsonify({"error": str(exc)}), 502

    result["retrieved"] = [
        {
            "source_ref": f"{chunk['document_id']}#p{chunk['page']}",
            "document_id": chunk["document_id"],
            "page": chunk["page"],
            "score": chunk["score"],
            "snippet": chunk["text"][:500],
        }
        for chunk in retrieved
    ]
    result["review_checklist"] = [
        "打开source_ref对应原文页码",
        "核对quote是否支持answer",
        "判断是否存在过度概括",
        "填写人工最终结论",
    ]
    return jsonify(result)


@bp.post("/api/screen")
def screen_records():
    payload = request.get_json(silent=True) or {}
    rules = payload.get("rules")
    if not isinstance(rules, dict) or not any(str(value).strip() for value in rules.values()):
        return jsonify({"error": "请先填写预筛选规则"}), 400
    records = _records_from_payload(payload)
    if not records:
        return jsonify({"error": "请粘贴包含表头的CSV记录"}), 400

    ids = _selected_document_ids(payload)
    chunks = [
        chunk
        for document in g.document_store.load_documents()
        for chunk in document["chunks"]
    ]
    if ids:
        chunks = [chunk for chunk in chunks if chunk["document_id"] in set(ids)]
    index = BM25Index(chunks) if chunks else None
    results = []
    for record_number, record in enumerate(records, start=1):
        record_id = record.get("record_id") or record.get("id") or str(record_number)
        title = record.get("title") or record.get("name") or f"记录 {record_number}"
        abstract = record.get("abstract") or record.get("text") or ""
        record_context = "\n".join(f"{key}: {value}" for key, value in record.items())
        source_context = ""
        if index:
            hits = index.search(f"{title} {abstract}", top_k=3)
            source_context = format_context(hits)
        context = f"记录内容：\n{record_context}\n\n可选检索资料：\n{source_context}"
        try:
            result = chat_json(
                [
                    {"role": "system", "content": SCREENING_PROMPT},
                    {
                        "role": "user",
                        "content": f"预筛选规则：{json.dumps(rules, ensure_ascii=False)}\n\n{context}",
                    },
                ]
            )
            result["mode"] = "model"
        except MissingAPIKeyError:
            result = {
                "record_id": record_id,
                "title": title,
                "decision": "unclear",
                "reasons": ["未配置API Key，不能进行模型判断"],
                "missing_fields": [key for key, value in record.items() if not str(value).strip()],
                "evidence": [
                    {"field": key, "source_text": value}
                    for key, value in list(record.items())[:8]
                ],
                "confidence": "low",
                "need_human_review": True,
                "review_note": "请人工按规则判断；系统保留记录和证据字段。",
                "mode": "offline",
            }
        except RuntimeError as exc:
            result = {"record_id": record_id, "error": str(exc)}
        results.append(result)
    return jsonify({"rules": rules, "results": results})


@bp.post("/api/export")
def export_records():
    payload = request.get_json(silent=True) or {}
    rows = [
        row for row in (payload.get("rows") or []) if isinstance(row, dict)
    ]
    name = str(payload.get("name") or "records").strip()
    if not rows:
        return jsonify({"error": "没有可导出的记录"}), 400

    safe_name = re.sub(r"[^\w\u4e00-\u9fff-]+", "-", name).strip("-") or "records"
    timestamp = datetime.now().strftime("%Y%m%d-%H%M%S")
    filename = f"{safe_name}-{timestamp}-{uuid.uuid4().hex[:6]}.csv"
    path = g.document_store.export_dir / filename
    path.parent.mkdir(parents=True, exist_ok=True)
    fieldnames: list[str] = []
    for row in rows:
        if not isinstance(row, dict):
            continue
        for key in row:
            if key not in fieldnames:
                fieldnames.append(str(key))
    if not fieldnames:
        return jsonify({"error": "记录字段为空"}), 400

    with path.open("w", newline="", encoding="utf-8-sig") as handle:
        writer = csv.DictWriter(handle, fieldnames=fieldnames, extrasaction="ignore")
        writer.writeheader()
        for row in rows:
            normalized = {}
            for key in fieldnames:
                value = row.get(key, "")
                if isinstance(value, (dict, list)):
                    value = json.dumps(value, ensure_ascii=False)
                normalized[key] = value
            writer.writerow(normalized)
    return jsonify({"filename": filename, "url": f"/exports/{filename}"})


@bp.get("/exports/<path:filename>")
def export_file(filename: str):
    return send_from_directory(
        g.document_store.export_dir, filename, as_attachment=True
    )


def create_app(
    test_config: dict[str, Any] | None = None,
    env: dict[str, str] | None = None,
) -> Flask:
    app = Flask(__name__)
    settings = app_settings(env)
    settings.update(test_config or {})
    if not settings.get("SECRET_KEY"):
        settings["SECRET_KEY"] = secrets.token_hex(32)
        app.logger.warning(
            "PAPER_SECRET_KEY 未设置，当前使用临时密钥；服务重启后所有登录会话会失效。"
        )
    settings["DATA_DIR"] = Path(str(settings["DATA_DIR"])).resolve()
    settings.setdefault(
        "CLASSROOM_SAMPLES_DIR",
        Path(app.root_path) / "samples" / "classroom",
    )
    settings["CLASSROOM_SAMPLES_DIR"] = Path(
        str(settings["CLASSROOM_SAMPLES_DIR"])
    ).resolve()
    settings["SESSION_COOKIE_NAME"] = "paper_session"
    app.config.update(settings)
    app.config.setdefault("PAPER_LOGIN_ENABLED", True)

    model_config = app.config.pop("MODEL_CONFIG", None)
    if model_config is None:
        model_config = ModelConfig.from_env(env or os.environ)
    if not isinstance(model_config, ModelConfig):
        raise TypeError("MODEL_CONFIG 必须是 ModelConfig")

    model_store = ModelPresetStore(
        Path(app.config["DATA_DIR"]) / "system.db", model_config
    )
    app.extensions["paper_model"] = model_store.load()
    app.extensions["paper_model_store"] = model_store
    paper_users = UserStore(Path(app.config["DATA_DIR"]) / "users.db")
    admin_username = str(app.config["ADMIN_USERNAME"]).strip()
    admin_password = str(app.config["ADMIN_PASSWORD"])
    paper_users.ensure_admin(
        admin_username,
        admin_password,
        str(app.config["ADMIN_DISPLAY_NAME"]),
    )
    app.extensions["paper_users"] = paper_users
    if admin_password == "123456":
        app.logger.warning(
            "管理员正在使用默认密码，请尽快通过 PAPER_ADMIN_PASSWORD 修改。"
        )
    app.wsgi_app = ProxyFix(app.wsgi_app, x_for=1, x_proto=1, x_host=1)
    app.register_blueprint(bp)
    app.register_blueprint(management_bp)

    @app.after_request
    def add_security_headers(response):
        response.headers["Content-Security-Policy"] = (
            "default-src 'self'; "
            "script-src 'self'; "
            "style-src 'self'; "
            "img-src 'self' data:; "
            "connect-src 'self'; "
            "base-uri 'none'; "
            "frame-ancestors 'none'; "
            "form-action 'self'"
        )
        response.headers["X-Content-Type-Options"] = "nosniff"
        response.headers["X-Frame-Options"] = "DENY"
        response.headers["Referrer-Policy"] = "no-referrer"
        response.headers["Permissions-Policy"] = (
            "camera=(), microphone=(), geolocation=(), payment=()"
        )
        response.headers["X-Robots-Tag"] = "noindex, nofollow, noarchive"
        if request.endpoint != "static":
            response.headers["Cache-Control"] = "no-store"
        return response

    @app.errorhandler(413)
    def request_too_large(_error):
        return jsonify({"error": "上传文件总大小不能超过 50MB"}), 413

    @app.errorhandler(403)
    def forbidden(_error):
        return (
            render_template(
                "error.html",
                title="无权访问",
                message="当前账号没有访问这个页面的权限。",
            ),
            403,
        )

    return app


app = create_app()


if __name__ == "__main__":
    app.run(host="127.0.0.1", port=8000, debug=False)
