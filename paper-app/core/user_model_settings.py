from __future__ import annotations

import os
import sqlite3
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
        try:
            os.chmod(self.database_path, 0o600)
        except OSError:
            pass

    def load(self) -> str:
        with self._connect() as connection:
            row = connection.execute(
                """
                SELECT value
                FROM settings
                WHERE key = 'model_preset_id'
                """
            ).fetchone()
        return str(row[0]).strip() if row else ""

    def save(self, preset_id: str) -> None:
        with self._connect() as connection:
            connection.execute(
                """
                INSERT INTO settings (key, value, updated_at)
                VALUES ('model_preset_id', ?, CURRENT_TIMESTAMP)
                ON CONFLICT(key) DO UPDATE SET
                    value = excluded.value,
                    updated_at = CURRENT_TIMESTAMP
                """,
                (preset_id,),
            )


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


def _default_preset_id(presets: list[ModelPreset]) -> str:
    for preset in presets:
        if preset.configured:
            return preset.preset_id
    return "lab"


def load_selected_preset_id(user_id: int | None = None) -> str:
    presets = _model_store().load_presets()
    default_id = _default_preset_id(presets)
    resolved_user_id = _request_user_id(user_id)
    if resolved_user_id is None:
        return default_id
    selected_id = user_model_preference_store(resolved_user_id).load()
    available_ids = {preset.preset_id for preset in presets}
    return selected_id if selected_id in available_ids else default_id


def save_selected_preset(user_id: int, preset_id: str) -> dict[str, Any]:
    preset = _model_store().get_preset(preset_id)
    if preset is None:
        raise ValueError("请选择有效的模型预设")
    user_model_preference_store(user_id).save(preset.preset_id)
    return model_settings_state(user_id)


def resolve_effective_model(
    user_id: int | None = None,
) -> tuple[ModelConfig, str]:
    preset_id = load_selected_preset_id(user_id)
    preset = _model_store().get_preset(preset_id)
    if preset is None:
        empty = ModelConfig(
            base_url="",
            model="",
            api_key="",
            temperature=0.1,
            max_tokens=2200,
            timeout=120,
        )
        return empty, "none"
    return preset.config, "preset" if preset.configured else "none"


def effective_model_state() -> dict[str, Any]:
    config, source = resolve_effective_model()
    return {
        "model_configured": config.configured,
        "model_name": config.model if config.configured else "",
        "model_source": source,
    }


def model_settings_state(user_id: int | None = None) -> dict[str, Any]:
    presets = _model_store().load_presets()
    selected_id = load_selected_preset_id(user_id)
    selected = next(
        (preset for preset in presets if preset.preset_id == selected_id),
        None,
    )
    configured = bool(selected and selected.configured)
    return {
        "presets": [preset.to_choice_dict() for preset in presets],
        "selected_preset_id": selected_id,
        "model_configured": configured,
        "model_name": selected.config.model if configured and selected else "",
        "model_source": "preset" if configured else "none",
    }
