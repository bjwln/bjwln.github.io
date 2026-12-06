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


class ModelOutputError(ValueError):
    def __init__(
        self,
        message: str,
        *,
        finish_reason: str = "",
        truncated: bool = False,
        max_tokens: int = 0,
    ) -> None:
        super().__init__(message)
        self.finish_reason = finish_reason
        self.truncated = truncated
        self.max_tokens = max_tokens


def _message_text(content: Any) -> str:
    if isinstance(content, str):
        return content.strip()
    if isinstance(content, list):
        parts = []
        for item in content:
            if isinstance(item, str):
                parts.append(item)
            elif isinstance(item, dict):
                text = item.get("text") or item.get("content")
                if isinstance(text, str):
                    parts.append(text)
        return "\n".join(parts).strip()
    return str(content or "").strip()


def _parse_json_object(text: str) -> dict[str, Any] | None:
    decoder = json.JSONDecoder()
    for index, character in enumerate(text):
        if character != "{":
            continue
        try:
            value, _end = decoder.raw_decode(text[index:])
        except json.JSONDecodeError:
            continue
        if isinstance(value, dict):
            return value
    return None


def parse_json_block(content: str) -> dict[str, Any]:
    text = str(content or "").lstrip("\ufeff").strip()
    try:
        return json.loads(text)
    except json.JSONDecodeError:
        pass

    for fenced in re.finditer(
        r"```(?:json)?\s*(.*?)\s*```", text, flags=re.DOTALL
    ):
        candidate = fenced.group(1).strip()
        try:
            value = json.loads(candidate)
        except json.JSONDecodeError:
            value = _parse_json_object(candidate)
        if isinstance(value, dict):
            return value

    value = _parse_json_object(text)
    if isinstance(value, dict):
        return value
    raise ValueError("模型没有返回有效JSON，请稍后重试")


def current_model_config() -> ModelConfig:
    config, _source = resolve_effective_model()
    return config


def chat_json(
    messages: list[dict[str, str]], *, max_tokens: int | None = None
) -> dict[str, Any]:
    settings = current_model_config()
    if not settings.configured:
        raise MissingAPIKeyError("服务器尚未配置模型")

    output_tokens = min(
        max(int(max_tokens or settings.max_tokens), 256),
        8000,
    )
    headers = {"Content-Type": "application/json"}
    if settings.api_key:
        headers["Authorization"] = f"Bearer {settings.api_key}"
    payload = {
        "model": settings.model,
        "messages": messages,
        "temperature": settings.temperature,
        "max_tokens": output_tokens,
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
        choice = data["choices"][0]
        content = _message_text(choice["message"]["content"])
        finish_reason = str(choice.get("finish_reason") or "").strip().lower()
    except requests.HTTPError as exc:
        status = exc.response.status_code if exc.response is not None else "unknown"
        current_app.logger.warning("Model request failed with HTTP status %s", status)
        raise RuntimeError(f"模型请求失败（HTTP {status}）") from exc
    except requests.RequestException as exc:
        current_app.logger.warning("Model request failed: %s", exc)
        raise RuntimeError("模型请求失败，请检查模型地址或网络连接") from exc
    except (KeyError, IndexError, ValueError) as exc:
        raise RuntimeError(f"模型响应解析失败：{exc}") from exc
    try:
        return parse_json_block(content)
    except ValueError as exc:
        current_app.logger.warning(
            "Model output JSON parse failed (finish_reason=%s, max_tokens=%s, chars=%s)",
            finish_reason or "unknown",
            output_tokens,
            len(content),
        )
        if finish_reason == "length":
            raise ModelOutputError(
                "模型输出达到 Max Tokens 上限，内容被截断",
                finish_reason=finish_reason,
                truncated=True,
                max_tokens=output_tokens,
            ) from exc
        raise ModelOutputError(
            "模型没有返回有效JSON，请稍后重试",
            finish_reason=finish_reason,
            max_tokens=output_tokens,
        ) from exc
