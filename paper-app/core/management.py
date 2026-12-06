from __future__ import annotations

import shutil
from typing import Any
from pathlib import Path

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

from .config import ModelPreset, validate_model_payload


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


def _refresh_runtime_model() -> None:
    current_app.extensions["paper_model"] = _model_store().load()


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


@management_bp.post("/api/models")
def create_model():
    payload = request.get_json(silent=True)
    if not isinstance(payload, dict):
        return jsonify({"error": "请求格式错误"}), 400
    try:
        label, config = validate_model_payload(
            payload, default=_model_store().default
        )
        preset = _model_store().create_preset(config, label)
    except ValueError as exc:
        return jsonify({"error": str(exc)}), 400
    _refresh_runtime_model()
    return jsonify({"preset": preset.to_admin_dict()}), 201


@management_bp.put("/api/models/<preset_id>")
def save_model_preset(preset_id: str):
    payload = request.get_json(silent=True)
    if not isinstance(payload, dict):
        return jsonify({"error": "请求格式错误"}), 400
    current = _model_store().get_preset(preset_id)
    if current is None:
        return jsonify({"error": "模型不存在"}), 404
    try:
        label, config = validate_model_payload(payload, current.config)
    except ValueError as exc:
        return jsonify({"error": str(exc)}), 400
    preset = ModelPreset(preset_id, label, config)
    _model_store().save_preset(preset)
    _refresh_runtime_model()
    return jsonify({"preset": preset.to_admin_dict()})


@management_bp.delete("/api/models/<preset_id>")
def delete_model_preset(preset_id: str):
    if not _model_store().delete_preset(preset_id):
        return jsonify({"error": "模型不存在"}), 404
    _refresh_runtime_model()
    return jsonify(
        {
            "status": "deleted",
            "presets": [
                preset.to_admin_dict()
                for preset in _model_store().load_presets()
            ],
        }
    )


# Keep the former single-model endpoint usable by older cached pages.
@management_bp.get("/api/model")
def get_model():
    presets = _model_store().load_presets()
    if not presets:
        return jsonify({"error": "尚未添加模型"}), 404
    preset = presets[0]
    return jsonify({"config": preset.config.to_public_dict()})


@management_bp.put("/api/model")
def save_model():
    payload = request.get_json(silent=True)
    if not isinstance(payload, dict):
        return jsonify({"error": "请求格式错误"}), 400
    presets = _model_store().load_presets()
    current = presets[0] if presets else None
    try:
        label, config = validate_model_payload(
            payload, current.config if current else None, _model_store().default
        )
    except ValueError as exc:
        return jsonify({"error": str(exc)}), 400
    if current is None:
        preset = _model_store().create_preset(config, label)
    else:
        preset = ModelPreset(current.preset_id, label, config)
        _model_store().save_preset(preset)
    _refresh_runtime_model()
    return jsonify({"config": preset.config.to_public_dict()})
