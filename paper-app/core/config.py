from __future__ import annotations

import os
from dataclasses import dataclass
from typing import Mapping


def _env_bool(value: str | None, default: bool = False) -> bool:
    if value is None:
        return default
    return value.strip().lower() in {"1", "true", "yes", "on"}


@dataclass(frozen=True)
class ModelConfig:
    base_url: str
    model: str
    api_key: str
    temperature: float
    max_tokens: int
    timeout: int

    @property
    def configured(self) -> bool:
        return bool(self.base_url and self.model)

    def to_public_dict(self) -> dict[str, object]:
        return {
            "base_url": self.base_url,
            "model": self.model,
            "has_api_key": bool(self.api_key),
            "temperature": self.temperature,
            "max_tokens": self.max_tokens,
            "timeout": self.timeout,
        }

    @classmethod
    def from_env(cls, env: Mapping[str, str] | None = None) -> "ModelConfig":
        values = env or os.environ
        base_url = str(values.get("PAPER_LLM_BASE_URL", "")).strip().rstrip("/")
        model = str(values.get("PAPER_LLM_MODEL", "")).strip()
        api_key = str(values.get("PAPER_LLM_API_KEY", "")).strip()
        try:
            temperature = float(values.get("PAPER_LLM_TEMPERATURE", "0.1"))
        except ValueError:
            temperature = 0.1
        try:
            max_tokens = int(values.get("PAPER_LLM_MAX_TOKENS", "2200"))
        except ValueError:
            max_tokens = 2200
        try:
            timeout = int(values.get("PAPER_LLM_TIMEOUT", "120"))
        except ValueError:
            timeout = 120
        return cls(
            base_url=base_url,
            model=model,
            api_key=api_key,
            temperature=min(max(temperature, 0.0), 1.0),
            max_tokens=min(max(max_tokens, 256), 8000),
            timeout=min(max(timeout, 10), 600),
        )


@dataclass(frozen=True)
class ModelPreset:
    preset_id: str
    label: str
    config: ModelConfig

    @property
    def configured(self) -> bool:
        return self.config.configured

    def to_admin_dict(self) -> dict[str, object]:
        return {
            "id": self.preset_id,
            "label": self.label,
            **self.config.to_public_dict(),
        }

    def to_choice_dict(self) -> dict[str, object]:
        return {
            "id": self.preset_id,
            "label": self.label,
            "model_name": self.config.model if self.configured else "",
            "configured": self.configured,
        }


def app_settings(env: Mapping[str, str] | None = None) -> dict[str, object]:
    values = env or os.environ
    return {
        "DATA_DIR": values.get("PAPER_DATA_DIR", "data"),
        "SECRET_KEY": values.get("PAPER_SECRET_KEY", ""),
        "ADMIN_USERNAME": values.get("PAPER_ADMIN_USERNAME", "admin"),
        "ADMIN_PASSWORD": values.get("PAPER_ADMIN_PASSWORD", "123456"),
        "ADMIN_DISPLAY_NAME": values.get(
            "PAPER_ADMIN_DISPLAY_NAME", "系统管理员"
        ),
        "SESSION_COOKIE_SECURE": _env_bool(
            values.get("PAPER_SESSION_COOKIE_SECURE"), False
        ),
        "SESSION_COOKIE_SAMESITE": "Lax",
        "SESSION_COOKIE_HTTPONLY": True,
        "PERMANENT_SESSION_LIFETIME": 12 * 60 * 60,
        "MAX_CONTENT_LENGTH": 50 * 1024 * 1024,
    }
