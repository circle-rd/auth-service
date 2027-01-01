"""Resolve a router name per request, before LiteLLM's allowlist check.

The resolver is an external service. This hook only knows prefixes, a URL and a
shared secret: it normalises the request into human turns, passes the entitled
ids with their gateway facts, and rewrites the model to the target the resolver
picked. A resolver failure refuses the router name with 503 (RTR_003), and a
resolver answer that no entitled model matches becomes an explicit 422
(RTR_002); explicit and entitled concrete model names are untouched. The hook
is disabled unless AUTOROUTE_URL is set.

The rewrite runs inside `custom_auth`, which LiteLLM calls before its own model
allowlist and deployment selection (verified on 1.108.8, 1.108.9 and
1.110.0-rc.3).
"""

from __future__ import annotations

import hashlib
import hmac
import json
import logging
import os
import re
import time
from dataclasses import dataclass
from typing import Any, Mapping

import httpx
from litellm.litellm_core_utils.prompt_templates.factory import (
    resolve_structured_messages,
)
from litellm.proxy._types import ProxyException
from litellm.proxy.common_utils.http_parsing_utils import rewrite_request_model

from env import env_float, required_env
from entitlements import Entitlements

logger = logging.getLogger(__name__)

RTR_NO_MODEL = "RTR_002"
RTR_UNAVAILABLE = "RTR_003"
RTR_NO_ASK = "RTR_004"
MAX_TURN_TEXT = 100_000
MAX_TURNS = 8
MAX_MEDIA_PER_TURN = 20


def _prefixes(raw: str) -> tuple[str, ...]:
    return tuple(prefix.strip() for prefix in raw.split(",") if prefix.strip())


AUTOROUTE_URL = os.environ.get("AUTOROUTE_URL", "").strip()
AUTOROUTE_ENABLED = bool(AUTOROUTE_URL)
AUTOROUTE_SECRET = required_env("AUTOROUTE_SECRET") if AUTOROUTE_ENABLED else ""
AUTOROUTE_PREFIXES = _prefixes(os.environ.get("AUTOROUTE_PREFIXES", ""))
if AUTOROUTE_ENABLED and not AUTOROUTE_PREFIXES:
    raise RuntimeError("AUTOROUTE_PREFIXES must name at least one prefix")
AUTOROUTE_TIMEOUT_S = env_float("AUTOROUTE_TIMEOUT_MS", 500.0) / 1000.0
if AUTOROUTE_TIMEOUT_S <= 0 or AUTOROUTE_TIMEOUT_S > 5:
    raise RuntimeError("AUTOROUTE_TIMEOUT_MS must be in (0, 5000]")

_http: httpx.AsyncClient | None = None


def _http_client() -> httpx.AsyncClient:
    global _http
    if _http is None:
        _http = httpx.AsyncClient(timeout=AUTOROUTE_TIMEOUT_S)
    return _http


def signature_header(body: bytes, secret: str, now: float | None = None) -> str:
    timestamp = int(now if now is not None else time.time())
    digest = hmac.new(
        secret.encode("utf-8"),
        f"{timestamp}.".encode("utf-8") + body,
        hashlib.sha256,
    ).hexdigest()
    return f"t={timestamp},v1={digest}"


def is_router_name(model: str) -> bool:
    return any(model.startswith(prefix) for prefix in AUTOROUTE_PREFIXES)


_MEDIA_TYPE_PATTERN = re.compile(r"^(image|audio|video)/[a-z0-9][a-z0-9.+-]*$")


def is_routable_media_type(value: str) -> bool:
    normalized = value.strip().lower()
    if len(normalized) > 100:
        return False
    return normalized == "application/pdf" or _MEDIA_TYPE_PATTERN.match(normalized) is not None


def _data_url_media_type(value: str) -> str | None:
    if not value.startswith("data:"):
        return None
    mime = value[5:].split(";", 1)[0]
    return mime or None


def _file_media_type(info: Mapping[str, object]) -> str | None:
    file_data = info.get("file_data")
    if isinstance(file_data, str):
        mime = _data_url_media_type(file_data)
        if mime is not None:
            return mime
    filename = info.get("filename")
    if isinstance(filename, str) and filename.lower().endswith(".pdf"):
        return "application/pdf"
    return None


def _content_parts(content: object) -> tuple[str, list[str], bool]:
    """Text, media types and whether the content carries tool results only."""
    if isinstance(content, str):
        return content, [], False
    if not isinstance(content, list):
        return "", [], False
    texts: list[str] = []
    media: list[str] = []
    has_tool_result = False
    for part in content:
        if not isinstance(part, Mapping):
            continue
        kind = part.get("type")
        if kind in ("text", "input_text", "output_text"):
            text = part.get("text")
            if isinstance(text, str):
                texts.append(text)
        elif kind == "tool_result":
            has_tool_result = True
        elif kind in ("image_url", "input_image"):
            url = part.get("image_url")
            if isinstance(url, Mapping):
                url = url.get("url")
            media.append(
                (_data_url_media_type(url) if isinstance(url, str) else None)
                or "image/jpeg"
            )
        elif kind == "image":
            source = part.get("source")
            media_type = source.get("media_type") if isinstance(source, Mapping) else None
            media.append(media_type if isinstance(media_type, str) else "image/jpeg")
        elif kind == "document":
            source = part.get("source")
            media_type = source.get("media_type") if isinstance(source, Mapping) else None
            if isinstance(media_type, str):
                media.append(media_type)
        elif kind == "input_audio":
            audio = part.get("input_audio")
            fmt = audio.get("format") if isinstance(audio, Mapping) else None
            media.append("audio/mpeg" if fmt == "mp3" else "audio/wav")
        elif kind == "file":
            info = part.get("file")
            if isinstance(info, Mapping):
                media.append(_file_media_type(info))
    routable = [
        value.strip().lower()
        for value in media
        if value is not None and is_routable_media_type(value)
    ]
    return "\n".join(texts).strip(), list(dict.fromkeys(routable)), has_tool_result


def _human_turn_of(message: Mapping[str, object]) -> dict[str, object] | None:
    if message.get("role") != "user":
        return None
    text, media_types, only_tool_output = _content_parts(message.get("content"))
    if only_tool_output and not text and not media_types:
        return None
    if not text and not media_types:
        return None
    return {
        "role": "user",
        "text": text[:MAX_TURN_TEXT],
        "mediaTypes": media_types[:MAX_MEDIA_PER_TURN],
        "toolOutput": False,
    }


def extract_turns(body: Mapping[str, object]) -> tuple[list[dict[str, object]], bool]:
    """Human asks only, oldest first: the resolver never reads assistant turns."""
    resolved = resolve_structured_messages(messages=None, request_kwargs=dict(body))
    has_tools = bool(body.get("tools"))
    if resolved is None:
        return [], has_tools
    turns: list[dict[str, object]] = []
    for message in resolved:
        if not isinstance(message, Mapping):
            continue
        turn = _human_turn_of(message)
        if turn is not None:
            turns.append(turn)
    return turns[-MAX_TURNS:], has_tools


def build_entitled(entitlements: Entitlements) -> list[dict[str, object]]:
    return [
        {"publishedId": model, "gateway": entitlements.gateway_facts.get(model)}
        for model in entitlements.models
    ]


def _unavailable() -> ProxyException:
    return ProxyException(
        message="The routing service is unavailable",
        type="service_unavailable",
        param="model",
        code=503,
        openai_code=RTR_UNAVAILABLE,
    )


def _no_matching_model() -> ProxyException:
    return ProxyException(
        message="No model in this router matches the request",
        type="invalid_request_error",
        param="model",
        code=422,
        openai_code=RTR_NO_MODEL,
    )


def _resolver_error_code(resp: httpx.Response) -> str | None:
    try:
        data = resp.json()
    except ValueError:
        return None
    if not isinstance(data, Mapping):
        return None
    error = data.get("error")
    if not isinstance(error, Mapping):
        return None
    code = error.get("code")
    return code if isinstance(code, str) else None


@dataclass(frozen=True)
class RouteDecision:
    target: str
    complexity: str


async def resolve_router(
    payload: Mapping[str, object],
    *,
    client: httpx.AsyncClient | None = None,
    now: float | None = None,
) -> RouteDecision:
    if not AUTOROUTE_ENABLED:
        raise RuntimeError("autoroute is not configured")
    body = json.dumps(payload, separators=(",", ":")).encode("utf-8")
    headers = {
        "content-type": "application/json",
        "x-routing-signature": signature_header(body, AUTOROUTE_SECRET, now),
    }
    try:
        http = client if client is not None else _http_client()
        resp = await http.post(AUTOROUTE_URL, content=body, headers=headers)
    except httpx.HTTPError as err:
        logger.warning("[autoroute] resolver request failed: %s", type(err).__name__)
        raise _unavailable() from err
    if resp.status_code != 200:
        if resp.status_code == 422 and _resolver_error_code(resp) == RTR_NO_MODEL:
            logger.warning("[autoroute] resolver found no matching model")
            raise _no_matching_model()
        logger.warning("[autoroute] resolver answered HTTP %d", resp.status_code)
        raise _unavailable()
    try:
        data = resp.json()
    except ValueError as err:
        logger.warning("[autoroute] resolver returned invalid JSON")
        raise _unavailable() from err
    if not isinstance(data, Mapping):
        raise _unavailable()
    target = data.get("target")
    complexity = data.get("complexity")
    if not isinstance(target, str) or not target:
        raise _unavailable()
    return RouteDecision(
        target=target,
        complexity=str(complexity) if isinstance(complexity, str) else "UNKNOWN",
    )


async def maybe_rewrite(
    request: Any,
    entitlements: Entitlements,
    *,
    client: httpx.AsyncClient | None = None,
    now: float | None = None,
) -> None:
    """Rewrite a router name to the concrete target before the allowlist check.

    An entitled concrete model is left untouched even when its id starts with a
    router prefix.
    """
    if not AUTOROUTE_ENABLED:
        return
    scope_body = request.scope.get("parsed_body") if hasattr(request, "scope") else None
    if not isinstance(scope_body, tuple) or len(scope_body) != 2:
        return
    body = scope_body[1]
    if not isinstance(body, Mapping):
        return
    model = body.get("model")
    if not isinstance(model, str) or model in entitlements.models:
        return
    if not is_router_name(model):
        return
    try:
        turns, has_tools = extract_turns(body)
    except Exception as err:
        logger.warning(
            "[autoroute] request body could not be normalised: %s",
            type(err).__name__,
        )
        raise _unavailable() from err
    if not turns:
        raise ProxyException(
            message="The request has no message to route",
            type="invalid_request_error",
            param="messages",
            code=422,
            openai_code=RTR_NO_ASK,
        )
    decision = await resolve_router(
        {
            "router": model,
            "entitled": build_entitled(entitlements),
            "turns": turns,
            "hasTools": has_tools,
        },
        client=client,
        now=now,
    )
    if decision.target not in entitlements.models:
        logger.warning("[autoroute] resolved target is not entitled")
        raise _unavailable()
    try:
        rewrite_request_model(body, request, decision.target)
    except Exception as err:
        logger.warning(
            "[autoroute] request model could not be rewritten: %s",
            type(err).__name__,
        )
        raise _unavailable() from err
    logger.info(
        "[autoroute] router=%s target=%s complexity=%s",
        model,
        decision.target,
        decision.complexity,
    )
