from __future__ import annotations

import os
import math
from dataclasses import dataclass
from typing import Any, Mapping
from urllib.parse import urlparse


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


def _number(
    payload: Mapping[str, Any], key: str, default: float | int, cast: type
) -> float | int:
    raw = payload.get(key, default)
    try:
        return cast(raw)
    except (TypeError, ValueError) as exc:
        raise ValueError(f"{key} 必须是数字") from exc


def validate_model_payload(
    payload: Mapping[str, Any],
    current: ModelConfig | None = None,
    default: ModelConfig | None = None,
) -> tuple[str, ModelConfig]:
    previous = current or default or ModelConfig(
        base_url="",
        model="",
        api_key="",
        temperature=0.1,
        max_tokens=2200,
        timeout=120,
    )
    label = str(payload.get("label", "")).strip()
    base_url = str(payload.get("base_url", "")).strip().rstrip("/")
    model = str(payload.get("model", "")).strip()
    if not base_url or not model:
        raise ValueError("接口地址和模型名称不能为空")
    if len(base_url) > 500:
        raise ValueError("接口地址过长")
    if len(model) > 200:
        raise ValueError("模型名称过长")
    parsed = urlparse(base_url)
    if parsed.scheme not in {"http", "https"} or not parsed.netloc:
        raise ValueError("接口地址必须是有效的 http 或 https URL")
    label = label or model
    if len(label) > 80:
        raise ValueError("显示名称不能超过 80 个字符")

    api_key = previous.api_key
    if payload.get("clear_api_key"):
        api_key = ""
    elif str(payload.get("api_key", "")).strip():
        api_key = str(payload["api_key"]).strip()

    try:
        temperature = float(
            _number(payload, "temperature", previous.temperature, float)
        )
        max_tokens = int(
            _number(payload, "max_tokens", previous.max_tokens, int)
        )
        timeout = int(_number(payload, "timeout", previous.timeout, int))
    except ValueError as exc:
        raise ValueError(str(exc)) from exc
    if not math.isfinite(temperature):
        raise ValueError("temperature 必须是有限数字")
    return label, ModelConfig(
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
