from __future__ import annotations

import shutil
from pathlib import Path
from typing import Any
from urllib.parse import urlparse

from flask import (
    Blueprint,
    abort,
    current_app,
    g,
    jsonify,
    redirect,
    render_template,
    request,
    session,
    url_for,
)

from .config import ModelConfig, ModelPreset
from .system_settings import PRESET_LABELS


management_bp = Blueprint("management", __name__, url_prefix="/management")


def _users():
    return current_app.extensions["paper_users"]


def _model_store():
    return current_app.extensions["paper_model_store"]


def _public_user(user: dict[str, Any]) -> dict[str, Any]:
    return {
        "id": user["id"],
        "username": user["username"],
        "display_name": user["display_name"],
        "is_active": bool(user["is_active"]),
        "is_admin": bool(user["is_admin"]),
        "created_at": user["created_at"],
        "updated_at": user["updated_at"],
    }


def _number(
    payload: dict[str, Any], key: str, default: float | int, cast: type
) -> float | int:
    raw = payload.get(key, default)
    try:
        return cast(raw)
    except (TypeError, ValueError) as exc:
        raise ValueError(f"{key} 必须是数字") from exc


@management_bp.before_request
def require_admin():
    if g.user is None:
        return redirect(url_for("main.login"))
    if not g.user["is_admin"]:
        abort(403)
    return None


@management_bp.get("")
@management_bp.get("/")
def dashboard():
    return render_template(
        "management.html",
        csrf_token=session.get("csrf_token") or "",
        current_user=g.user,
    )


@management_bp.get("/api/users")
def list_users():
    return jsonify(
        {
            "users": [
                _public_user(user)
                for user in _users().list_users()
            ]
        }
    )


@management_bp.post("/api/users")
def create_user():
    payload = request.get_json(silent=True) or {}
    username = str(payload.get("username", "")).strip()
    display_name = str(payload.get("display_name", "")).strip() or username
    password = str(payload.get("password", ""))
    try:
        user = _users().create_user(username, password, display_name)
    except ValueError as exc:
        return jsonify({"error": str(exc)}), 400
    return jsonify({"user": _public_user(user)}), 201


@management_bp.patch("/api/users/<username>")
def update_user(username: str):
    payload = request.get_json(silent=True) or {}
    existing = _users().get_by_username(username)
    if not existing:
        return jsonify({"error": "账号不存在"}), 404
    if existing["is_admin"] and existing["username"] != g.user["username"]:
        return jsonify({"error": "不能修改其他管理员账号"}), 403

    try:
        if "display_name" in payload:
            display_name = str(payload.get("display_name", "")).strip()
            if not display_name:
                raise ValueError("显示名不能为空")
            _users().set_display_name(existing["username"], display_name)
        if payload.get("password"):
            _users().set_password(existing["username"], str(payload["password"]))
        if "is_active" in payload:
            if existing["is_admin"]:
                raise ValueError("管理员账号不能停用")
            _users().set_active(existing["username"], bool(payload["is_active"]))
    except ValueError as exc:
        return jsonify({"error": str(exc)}), 400

    updated = _users().get_by_username(existing["username"])
    return jsonify({"user": _public_user(updated or existing)})


@management_bp.delete("/api/users/<username>")
def delete_user(username: str):
    existing = _users().get_by_username(username)
    if not existing:
        return jsonify({"error": "账号不存在"}), 404
    if existing["is_admin"]:
        return jsonify({"error": "管理员账号不能删除"}), 400
    if not _users().delete_user(existing["username"]):
        return jsonify({"error": "删除账号失败"}), 409

    data_dir = Path(current_app.config["DATA_DIR"]).resolve()
    workspace = (data_dir / "users" / str(existing["id"])).resolve()
    try:
        workspace.relative_to(data_dir / "users")
    except ValueError:
        abort(500)
    shutil.rmtree(workspace, ignore_errors=True)
    return jsonify({"status": "deleted"})


def _save_model_preset(preset_id: str, payload: dict[str, Any]) -> ModelPreset:
    current = _model_store().get_preset(preset_id)
    if current is None:
        raise LookupError("模型预设不存在")
    enabled = bool(payload.get("enabled", True))
    if not enabled:
        config = ModelConfig(
            base_url="",
            model="",
            api_key="",
            temperature=current.config.temperature,
            max_tokens=current.config.max_tokens,
            timeout=current.config.timeout,
        )
    else:
        base_url = str(payload.get("base_url", "")).strip().rstrip("/")
        model = str(payload.get("model", "")).strip()
        if not base_url or not model:
            raise ValueError("模型地址和模型名称不能为空")
        parsed = urlparse(base_url)
        if parsed.scheme not in {"http", "https"} or not parsed.netloc:
            raise ValueError("模型地址必须是有效的 http 或 https URL")

        api_key = current.config.api_key
        if payload.get("clear_api_key"):
            api_key = ""
        elif str(payload.get("api_key", "")).strip():
            api_key = str(payload["api_key"]).strip()
        try:
            temperature = min(
                max(
                    float(
                        _number(
                            payload,
                            "temperature",
                            current.config.temperature,
                            float,
                        )
                    ),
                    0.0,
                ),
                1.0,
            )
            max_tokens = min(
                max(
                    int(
                        _number(
                            payload,
                            "max_tokens",
                            current.config.max_tokens,
                            int,
                        )
                    ),
                    256,
                ),
                8000,
            )
            timeout = min(
                max(
                    int(
                        _number(
                            payload,
                            "timeout",
                            current.config.timeout,
                            int,
                        )
                    ),
                    10,
                ),
                600,
            )
        except ValueError as exc:
            raise ValueError(str(exc)) from exc

        config = ModelConfig(
            base_url=base_url,
            model=model,
            api_key=api_key,
            temperature=temperature,
            max_tokens=max_tokens,
            timeout=timeout,
        )
    preset = ModelPreset(preset_id, PRESET_LABELS[preset_id], config)
    _model_store().save_preset(preset)
    current_app.extensions["paper_model"] = _model_store().load()
    return preset


@management_bp.get("/api/models")
def get_models():
    return jsonify(
        {
            "presets": [
                preset.to_admin_dict()
                for preset in _model_store().load_presets()
            ]
        }
    )


@management_bp.put("/api/models/<preset_id>")
def save_model_preset(preset_id: str):
    payload = request.get_json(silent=True)
    if not isinstance(payload, dict):
        return jsonify({"error": "请求格式错误"}), 400
    try:
        preset = _save_model_preset(preset_id, payload)
    except LookupError as exc:
        return jsonify({"error": str(exc)}), 404
    except ValueError as exc:
        return jsonify({"error": str(exc)}), 400
    return jsonify({"preset": preset.to_admin_dict()})


# Keep the original endpoint as a compatibility alias for the lab preset.
@management_bp.get("/api/model")
def get_model():
    preset = _model_store().get_preset("lab")
    if preset is None:
        return jsonify({"error": "模型预设不存在"}), 404
    return jsonify({"config": preset.config.to_public_dict()})


@management_bp.put("/api/model")
def save_model():
    payload = request.get_json(silent=True)
    if not isinstance(payload, dict):
        return jsonify({"error": "请求格式错误"}), 400
    try:
        preset = _save_model_preset("lab", payload)
    except LookupError as exc:
        return jsonify({"error": str(exc)}), 404
    except ValueError as exc:
        return jsonify({"error": str(exc)}), 400
    return jsonify({"config": preset.config.to_public_dict()})
