from __future__ import annotations

import os
import sqlite3
import uuid
from pathlib import Path
from typing import Any

from flask import current_app, g

from .config import ModelConfig, ModelPreset
from .system_settings import ModelPresetStore


class UserModelPreferenceStore:
    def __init__(self, database_path: Path):
        self.database_path = database_path
        self.database_path.parent.mkdir(parents=True, exist_ok=True)
        self.initialize()

    def _connect(self) -> sqlite3.Connection:
        connection = sqlite3.connect(self.database_path, timeout=10)
        connection.row_factory = sqlite3.Row
        connection.execute("PRAGMA busy_timeout = 10000")
        return connection

    def initialize(self) -> None:
        with self._connect() as connection:
            connection.execute(
                """
                CREATE TABLE IF NOT EXISTS settings (
                    key TEXT PRIMARY KEY,
                    value TEXT NOT NULL,
                    updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
                )
                """
            )
            connection.execute(
                """
                CREATE TABLE IF NOT EXISTS personal_models (
                    preset_id TEXT PRIMARY KEY,
                    label TEXT NOT NULL,
                    base_url TEXT NOT NULL,
                    model TEXT NOT NULL,
                    api_key TEXT NOT NULL,
                    temperature REAL NOT NULL,
                    max_tokens INTEGER NOT NULL,
                    timeout INTEGER NOT NULL,
                    created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
                    updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
                )
                """
            )
        try:
            os.chmod(self.database_path, 0o600)
        except OSError:
            pass

    def _read_setting(
        self, connection: sqlite3.Connection, key: str
    ) -> str:
        row = connection.execute(
            "SELECT value FROM settings WHERE key = ?", (key,)
        ).fetchone()
        return str(row["value"]).strip() if row else ""

    def _write_setting(
        self, connection: sqlite3.Connection, key: str, value: str
    ) -> None:
        connection.execute(
            """
            INSERT INTO settings (key, value, updated_at)
            VALUES (?, ?, CURRENT_TIMESTAMP)
            ON CONFLICT(key) DO UPDATE SET
                value = excluded.value,
                updated_at = CURRENT_TIMESTAMP
            """,
            (key, value),
        )

    def load_selection(self) -> tuple[str, str] | None:
        with self._connect() as connection:
            source = self._read_setting(connection, "model_source")
            model_id = self._read_setting(connection, "model_id")
            if source in {"admin", "personal"} and model_id:
                return source, model_id
            legacy_id = self._read_setting(connection, "model_preset_id")
        return ("admin", legacy_id) if legacy_id else None

    def save_selection(self, source: str, model_id: str) -> None:
        if source not in {"admin", "personal"} or not model_id:
            raise ValueError("模型选择无效")
        with self._connect() as connection:
            self._write_setting(connection, "model_source", source)
            self._write_setting(connection, "model_id", model_id)

    def clear_selection(self) -> None:
        with self._connect() as connection:
            connection.execute(
                """
                DELETE FROM settings
                WHERE key IN ('model_source', 'model_id', 'model_preset_id')
                """
            )

    # Compatibility helpers for users upgrading from preset-only storage.
    def load(self) -> str:
        selection = self.load_selection()
        return selection[1] if selection and selection[0] == "admin" else ""

    def save(self, preset_id: str) -> None:
        self.save_selection("admin", preset_id)

    def _personal_model(self, row: sqlite3.Row) -> ModelPreset:
        return ModelPreset(
            preset_id=str(row["preset_id"]),
            label=str(row["label"]),
            config=ModelConfig(
                base_url=str(row["base_url"]),
                model=str(row["model"]),
                api_key=str(row["api_key"]),
                temperature=float(row["temperature"]),
                max_tokens=int(row["max_tokens"]),
                timeout=int(row["timeout"]),
            ),
        )

    def load_personal_models(self) -> list[ModelPreset]:
        with self._connect() as connection:
            rows = connection.execute(
                """
                SELECT preset_id, label, base_url, model, api_key,
                       temperature, max_tokens, timeout
                FROM personal_models
                ORDER BY created_at, rowid
                """
            ).fetchall()
        return [self._personal_model(row) for row in rows]

    def get_personal_model(self, preset_id: str) -> ModelPreset | None:
        with self._connect() as connection:
            row = connection.execute(
                """
                SELECT preset_id, label, base_url, model, api_key,
                       temperature, max_tokens, timeout
                FROM personal_models
                WHERE preset_id = ?
                """,
                (preset_id,),
            ).fetchone()
        return self._personal_model(row) if row else None

    def create_personal_model(
        self, label: str, config: ModelConfig
    ) -> ModelPreset:
        if not config.configured:
            raise ValueError("模型配置不完整")
        preset_id = f"personal-{uuid.uuid4().hex[:12]}"
        preset = ModelPreset(preset_id, label or config.model, config)
        with self._connect() as connection:
            connection.execute(
                """
                INSERT INTO personal_models (
                    preset_id, label, base_url, model, api_key,
                    temperature, max_tokens, timeout
                )
                VALUES (?, ?, ?, ?, ?, ?, ?, ?)
                """,
                (
                    preset.preset_id,
                    preset.label,
                    preset.config.base_url,
                    preset.config.model,
                    preset.config.api_key,
                    preset.config.temperature,
                    preset.config.max_tokens,
                    preset.config.timeout,
                ),
            )
        return preset

    def save_personal_model(
        self, preset_id: str, label: str, config: ModelConfig
    ) -> bool:
        if not config.configured:
            raise ValueError("模型配置不完整")
        with self._connect() as connection:
            result = connection.execute(
                """
                UPDATE personal_models
                SET label = ?, base_url = ?, model = ?, api_key = ?,
                    temperature = ?, max_tokens = ?, timeout = ?,
                    updated_at = CURRENT_TIMESTAMP
                WHERE preset_id = ?
                """,
                (
                    label or config.model,
                    config.base_url,
                    config.model,
                    config.api_key,
                    config.temperature,
                    config.max_tokens,
                    config.timeout,
                    preset_id,
                ),
            )
        return result.rowcount > 0

    def delete_personal_model(self, preset_id: str) -> bool:
        with self._connect() as connection:
            result = connection.execute(
                "DELETE FROM personal_models WHERE preset_id = ?",
                (preset_id,),
            )
        return result.rowcount > 0


def _model_store() -> ModelPresetStore:
    return current_app.extensions["paper_model_store"]


def _request_user_id(user_id: int | None = None) -> int | None:
    if user_id is not None:
        return int(user_id)
    try:
        user = getattr(g, "user", None)
    except RuntimeError:
        user = None
    if not user:
        return None
    return int(user["id"])


def user_model_preference_store(
    user_id: int,
) -> UserModelPreferenceStore:
    data_dir = Path(current_app.config["DATA_DIR"]).resolve()
    return UserModelPreferenceStore(
        data_dir / "users" / str(int(user_id)) / "model.db"
    )


def _empty_model() -> ModelConfig:
    return ModelConfig(
        base_url="",
        model="",
        api_key="",
        temperature=0.1,
        max_tokens=2200,
        timeout=120,
    )


def _default_admin(presets: list[ModelPreset]) -> ModelPreset | None:
    return next((preset for preset in presets if preset.configured), None)


def _resolved_model(user_id: int | None = None) -> dict[str, Any]:
    presets = _model_store().load_presets()
    resolved_user_id = _request_user_id(user_id)
    personal_store = (
        user_model_preference_store(resolved_user_id)
        if resolved_user_id is not None
        else None
    )
    selection = personal_store.load_selection() if personal_store else None

    if selection:
        source, model_id = selection
        if source == "personal" and personal_store is not None:
            preset = personal_store.get_personal_model(model_id)
            if preset and preset.configured:
                return {
                    "config": preset.config,
                    "source": "personal",
                    "model_id": preset.preset_id,
                    "label": preset.label,
                }
        elif source == "admin":
            preset = next(
                (
                    item
                    for item in presets
                    if item.preset_id == model_id and item.configured
                ),
                None,
            )
            if preset:
                return {
                    "config": preset.config,
                    "source": "admin",
                    "model_id": preset.preset_id,
                    "label": preset.label,
                }

    default = _default_admin(presets)
    if default:
        return {
            "config": default.config,
            "source": "admin",
            "model_id": default.preset_id,
            "label": default.label,
        }
    return {
        "config": _empty_model(),
        "source": "none",
        "model_id": "",
        "label": "",
    }


def load_selected_preset_id(user_id: int | None = None) -> str:
    resolved = _resolved_model(user_id)
    return (
        str(resolved["model_id"])
        if resolved["source"] == "admin"
        else ""
    )


def save_selected_model(
    user_id: int, source: str, model_id: str
) -> dict[str, Any]:
    source = str(source or "admin").strip()
    model_id = str(model_id or "").strip()
    if source == "admin":
        preset = _model_store().get_preset(model_id)
        if preset is None or not preset.configured:
            raise ValueError("请选择管理员已添加的模型")
    elif source == "personal":
        preset = user_model_preference_store(user_id).get_personal_model(
            model_id
        )
        if preset is None or not preset.configured:
            raise ValueError("请选择自己的可用模型")
    else:
        raise ValueError("模型来源无效")
    user_model_preference_store(user_id).save_selection(source, model_id)
    return model_settings_state(user_id)


def save_selected_preset(user_id: int, preset_id: str) -> dict[str, Any]:
    return save_selected_model(user_id, "admin", preset_id)


def personal_model_dict(preset: ModelPreset) -> dict[str, object]:
    return {
        "id": preset.preset_id,
        "label": preset.label,
        "base_url": preset.config.base_url,
        "model": preset.config.model,
        "has_api_key": bool(preset.config.api_key),
        "temperature": preset.config.temperature,
        "max_tokens": preset.config.max_tokens,
        "timeout": preset.config.timeout,
    }


def create_personal_model(
    user_id: int, label: str, config: ModelConfig
) -> ModelPreset:
    store = user_model_preference_store(user_id)
    preset = store.create_personal_model(label, config)
    store.save_selection("personal", preset.preset_id)
    return preset


def update_personal_model(
    user_id: int,
    preset_id: str,
    label: str,
    config: ModelConfig,
) -> ModelPreset | None:
    store = user_model_preference_store(user_id)
    if not store.save_personal_model(preset_id, label, config):
        return None
    return store.get_personal_model(preset_id)


def delete_personal_model(user_id: int, preset_id: str) -> bool:
    store = user_model_preference_store(user_id)
    selection = store.load_selection()
    if not store.delete_personal_model(preset_id):
        return False
    if selection == ("personal", preset_id):
        store.clear_selection()
    return True


def resolve_effective_model(
    user_id: int | None = None,
) -> tuple[ModelConfig, str]:
    resolved = _resolved_model(user_id)
    public_source = {
        "admin": "preset",
        "personal": "personal",
    }.get(str(resolved["source"]), "none")
    return resolved["config"], public_source


def effective_model_state() -> dict[str, Any]:
    config, source = resolve_effective_model()
    return {
        "model_configured": config.configured,
        "model_name": config.model if config.configured else "",
        "model_source": source,
    }


def model_settings_state(user_id: int | None = None) -> dict[str, Any]:
    presets = _model_store().load_presets()
    resolved_user_id = _request_user_id(user_id)
    personal_store = (
        user_model_preference_store(resolved_user_id)
        if resolved_user_id is not None
        else None
    )
    personal_models = (
        personal_store.load_personal_models() if personal_store else []
    )
    resolved = _resolved_model(resolved_user_id)
    source = str(resolved["source"])
    configured = bool(resolved["config"].configured)
    return {
        "presets": [preset.to_choice_dict() for preset in presets],
        "personal_models": [
            personal_model_dict(preset) for preset in personal_models
        ],
        "selected_preset_id": (
            str(resolved["model_id"]) if source == "admin" else ""
        ),
        "selected_model_id": (
            str(resolved["model_id"]) if source != "none" else ""
        ),
        "selected_model_source": source if source != "none" else "",
        "model_configured": configured,
        "model_name": (
            resolved["config"].model if configured else ""
        ),
        "model_source": {
            "admin": "preset",
            "personal": "personal",
        }.get(source, "none"),
    }
