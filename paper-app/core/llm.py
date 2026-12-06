from __future__ import annotations

import json
import re
from typing import Any

import requests
from flask import current_app

from .config import ModelConfig
from .user_model_settings import resolve_effective_model


class MissingAPIKeyError(RuntimeError):
    pass


def parse_json_block(content: str) -> dict[str, Any]:
    text = content.strip()
    fenced = re.search(r"```(?:json)?\s*(.*?)\s*```", text, flags=re.DOTALL)
    if fenced:
        text = fenced.group(1).strip()
    try:
        return json.loads(text)
    except json.JSONDecodeError as exc:
        start = text.find("{")
        end = text.rfind("}")
        if start >= 0 and end > start:
            try:
                return json.loads(text[start : end + 1])
            except json.JSONDecodeError:
                pass
        raise ValueError("模型没有返回有效JSON，请稍后重试") from exc


def current_model_config() -> ModelConfig:
    config, _source = resolve_effective_model()
    return config


def chat_json(messages: list[dict[str, str]]) -> dict[str, Any]:
    settings = current_model_config()
    if not settings.configured:
        raise MissingAPIKeyError("服务器尚未配置模型")

    headers = {"Content-Type": "application/json"}
    if settings.api_key:
        headers["Authorization"] = f"Bearer {settings.api_key}"
    payload = {
        "model": settings.model,
        "messages": messages,
        "temperature": settings.temperature,
        "max_tokens": settings.max_tokens,
    }
    try:
        response = requests.post(
            f"{settings.base_url}/chat/completions",
            json=payload,
            headers=headers,
            timeout=settings.timeout,
        )
        response.raise_for_status()
        data = response.json()
        content = data["choices"][0]["message"]["content"]
    except requests.HTTPError as exc:
        status = exc.response.status_code if exc.response is not None else "unknown"
        current_app.logger.warning("Model request failed with HTTP status %s", status)
        raise RuntimeError(f"模型请求失败（HTTP {status}）") from exc
    except requests.RequestException as exc:
        current_app.logger.warning("Model request failed: %s", exc)
        raise RuntimeError("模型请求失败，请检查模型地址或网络连接") from exc
    except (KeyError, IndexError, ValueError) as exc:
        raise RuntimeError(f"模型响应解析失败：{exc}") from exc
    return parse_json_block(content)
