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


def app_settings(env: Mapping[str, str] | None = None) -> dict[str, object]:
    values = env or os.environ
    return {
        "DATA_DIR": values.get("PAPER_DATA_DIR", "data"),
        "SECRET_KEY": values.get("PAPER_SECRET_KEY", ""),
        "SESSION_COOKIE_SECURE": _env_bool(
            values.get("PAPER_SESSION_COOKIE_SECURE"), False
        ),
        "SESSION_COOKIE_SAMESITE": "Lax",
        "SESSION_COOKIE_HTTPONLY": True,
        "PERMANENT_SESSION_LIFETIME": 12 * 60 * 60,
        "MAX_CONTENT_LENGTH": 50 * 1024 * 1024,
    }
