from __future__ import annotations

import json
import os
import sqlite3
from pathlib import Path
from typing import Any

from .config import ModelConfig, ModelPreset


PRESET_DEFINITIONS = (
    ("lab", "实验室模型"),
    ("glm", "免费 GLM"),
)
PRESET_LABELS = dict(PRESET_DEFINITIONS)


class ModelPresetStore:
    def __init__(self, database_path: Path, default: ModelConfig):
        self.database_path = database_path
        self.default = default
        self.database_path.parent.mkdir(parents=True, exist_ok=True)
        self.initialize()

    def _connect(self) -> sqlite3.Connection:
        connection = sqlite3.connect(self.database_path, timeout=10)
        connection.execute("PRAGMA busy_timeout = 10000")
        return connection

    def _read_setting(
        self, connection: sqlite3.Connection, key: str
    ) -> str | None:
        row = connection.execute(
            "SELECT value FROM settings WHERE key = ?", (key,)
        ).fetchone()
        return str(row[0]) if row else None

    def _write_presets(
        self, connection: sqlite3.Connection, presets: list[ModelPreset]
    ) -> None:
        value = json.dumps(
            [
                {
                    "id": preset.preset_id,
                    "label": preset.label,
                    "base_url": preset.config.base_url,
                    "model": preset.config.model,
                    "api_key": preset.config.api_key,
                    "temperature": preset.config.temperature,
                    "max_tokens": preset.config.max_tokens,
                    "timeout": preset.config.timeout,
                }
                for preset in presets
            ],
            ensure_ascii=False,
        )
        connection.execute(
            """
            INSERT INTO settings (key, value, updated_at)
            VALUES ('model_presets', ?, CURRENT_TIMESTAMP)
            ON CONFLICT(key) DO UPDATE SET
                value = excluded.value,
                updated_at = CURRENT_TIMESTAMP
            """,
            (value,),
        )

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
            raw_presets = self._read_setting(connection, "model_presets")
            presets = self._parse_presets(raw_presets)
            if presets is None:
                raw_legacy = self._read_setting(connection, "model_config")
                legacy = self._parse_config(raw_legacy, self.default)
                presets = self._default_presets(legacy)
                self._write_presets(connection, presets)
            else:
                complete = self._complete_presets(presets)
                if [item.to_admin_dict() for item in complete] != [
                    item.to_admin_dict() for item in presets
                ]:
                    self._write_presets(connection, complete)
        try:
            os.chmod(self.database_path, 0o600)
        except OSError:
            pass

    def _parse_config(
        self, raw: str | None, fallback: ModelConfig
    ) -> ModelConfig:
        if not raw:
            return fallback
        try:
            values = json.loads(raw)
            if not isinstance(values, dict):
                return fallback
            return ModelConfig(
                base_url=str(values.get("base_url", "")).strip().rstrip("/"),
                model=str(values.get("model", "")).strip(),
                api_key=str(values.get("api_key", "")).strip(),
                temperature=min(
                    max(
                        float(values.get("temperature", fallback.temperature)),
                        0.0,
                    ),
                    1.0,
                ),
                max_tokens=min(
                    max(
                        int(values.get("max_tokens", fallback.max_tokens)),
                        256,
                    ),
                    8000,
                ),
                timeout=min(
                    max(int(values.get("timeout", fallback.timeout)), 10),
                    600,
                ),
            )
        except (TypeError, ValueError, json.JSONDecodeError):
            return fallback

    def _empty_config(self, template: ModelConfig) -> ModelConfig:
        return ModelConfig(
            base_url="",
            model="",
            api_key="",
            temperature=template.temperature,
            max_tokens=template.max_tokens,
            timeout=template.timeout,
        )

    def _default_presets(self, legacy: ModelConfig) -> list[ModelPreset]:
        return [
            ModelPreset("lab", PRESET_LABELS["lab"], legacy),
            ModelPreset(
                "glm",
                PRESET_LABELS["glm"],
                self._empty_config(self.default),
            ),
        ]

    def _preset_from_value(
        self, preset_id: str, value: Any
    ) -> ModelPreset | None:
        if not isinstance(value, dict):
            return None
        fallback = self.default
        config = self._parse_config(
            json.dumps(
                {
                    "base_url": value.get("base_url", ""),
                    "model": value.get("model", ""),
                    "api_key": value.get("api_key", ""),
                    "temperature": value.get(
                        "temperature", fallback.temperature
                    ),
                    "max_tokens": value.get("max_tokens", fallback.max_tokens),
                    "timeout": value.get("timeout", fallback.timeout),
                }
            ),
            fallback,
        )
        return ModelPreset(
            preset_id,
            PRESET_LABELS[preset_id],
            config,
        )

    def _parse_presets(self, raw: str | None) -> list[ModelPreset] | None:
        if not raw:
            return None
        try:
            values = json.loads(raw)
        except (TypeError, ValueError, json.JSONDecodeError):
            return None

        if isinstance(values, dict):
            values = [
                {"id": preset_id, **value}
                for preset_id, value in values.items()
                if isinstance(value, dict)
            ]
        if not isinstance(values, list):
            return None

        parsed: dict[str, ModelPreset] = {}
        for value in values:
            if not isinstance(value, dict):
                continue
            preset_id = str(value.get("id", "")).strip()
            if preset_id not in PRESET_LABELS or preset_id in parsed:
                continue
            preset = self._preset_from_value(preset_id, value)
            if preset is not None:
                parsed[preset_id] = preset
        return [
            parsed[preset_id]
            for preset_id, _label in PRESET_DEFINITIONS
            if preset_id in parsed
        ]

    def _complete_presets(self, presets: list[ModelPreset]) -> list[ModelPreset]:
        by_id = {preset.preset_id: preset for preset in presets}
        completed = []
        for preset_id, label in PRESET_DEFINITIONS:
            preset = by_id.get(preset_id)
            if preset is None:
                config = (
                    self.default
                    if preset_id == "lab"
                    else self._empty_config(self.default)
                )
                preset = ModelPreset(preset_id, label, config)
            completed.append(ModelPreset(preset_id, label, preset.config))
        return completed

    def load_presets(self) -> list[ModelPreset]:
        with self._connect() as connection:
            raw = self._read_setting(connection, "model_presets")
        presets = self._parse_presets(raw)
        if presets is None:
            return self._default_presets(self.default)
        return self._complete_presets(presets)

    def get_preset(self, preset_id: str) -> ModelPreset | None:
        return next(
            (
                preset
                for preset in self.load_presets()
                if preset.preset_id == preset_id
            ),
            None,
        )

    def save_preset(self, preset: ModelPreset) -> None:
        if preset.preset_id not in PRESET_LABELS:
            raise ValueError("未知模型预设")
        presets = [
            preset
            if current.preset_id == preset.preset_id
            else current
            for current in self.load_presets()
        ]
        with self._connect() as connection:
            self._write_presets(connection, presets)

    # Compatibility helpers for the former single-model integration.
    def load(self) -> ModelConfig:
        preset = self.get_preset("lab")
        if preset is None:
            return self.default
        return preset.config

    def save(self, config: ModelConfig) -> None:
        self.save_preset(
            ModelPreset("lab", PRESET_LABELS["lab"], config)
        )
