"""Normalize the public metadata exposed by LiteLLM for a listed model.

LiteLLM's ``GET /v1/models`` only carries identity fields and a couple of
cost-map limits. The gateway enriches each row with the capabilities and
reasoning metadata configured on the model group and its deployments, keeping
only an allowlist of public fields. Pricing, deployment parameters, credentials
and internal identifiers are never copied out of the metadata sources.
"""

from __future__ import annotations

from collections.abc import Mapping, Sequence
from functools import wraps
from typing import Any

CAPABILITY_FIELDS = (
    "supports_function_calling",
    "supports_parallel_function_calling",
    "supports_vision",
    "supports_reasoning",
    "supports_web_search",
    "supports_url_context",
    "supports_fast_mode",
)

EFFORT_LEVEL_FIELDS = ("supported_reasoning_efforts", "reasoning_effort_levels")
EMBEDDING_DIMENSION_FIELDS = ("embedding_dimension", "output_vector_size")


def _field(source: object, name: str, default: object = None) -> object:
    if source is None:
        return default
    if isinstance(source, Mapping):
        return source.get(name, default)
    return getattr(source, name, default)


def _mapping(value: object) -> Mapping[str, object]:
    if isinstance(value, Mapping):
        return {key: item for key, item in value.items() if item is not None}
    dump = getattr(value, "model_dump", None)
    if callable(dump):
        data = dump(exclude_none=True)
        if isinstance(data, Mapping):
            return data
    return {}


def _boolean(value: object) -> bool | None:
    return value if isinstance(value, bool) else None


def _positive_int(value: object) -> int | None:
    if isinstance(value, bool):
        return None
    if isinstance(value, int) and value > 0:
        return value
    if isinstance(value, float) and value.is_integer() and value > 0:
        return int(value)
    return None


def _string_list(value: object) -> list[str] | None:
    if not isinstance(value, (list, tuple)):
        return None
    items: list[str] = []
    seen: set[str] = set()
    for item in value:
        if not isinstance(item, str):
            continue
        normalized = item.strip()
        if normalized and normalized not in seen:
            seen.add(normalized)
            items.append(normalized)
    return items or None


def _single_value(values: Sequence[object]) -> object | None:
    distinct: list[object] = []
    for value in values:
        if value is None:
            continue
        if value not in distinct:
            distinct.append(value)
    return distinct[0] if len(distinct) == 1 else None


def _capability(
    name: str,
    group_info: object | None,
    model_infos: Sequence[Mapping[str, object]],
) -> bool:
    if _boolean(_field(group_info, name)) is True:
        return True
    return any(_boolean(info.get(name)) is True for info in model_infos)


def _declared_efforts(
    group_info: object | None,
    model_infos: Sequence[Mapping[str, object]],
) -> list[str] | None:
    from_group = _string_list(_field(group_info, "supported_reasoning_efforts"))
    if from_group is not None:
        return from_group
    for info in model_infos:
        for key in EFFORT_LEVEL_FIELDS:
            parsed = _string_list(info.get(key))
            if parsed is not None:
                return parsed
    return None


def _default_reasoning_effort(
    group_info: object | None,
    model_infos: Sequence[Mapping[str, object]],
) -> str | None:
    from_group = _field(group_info, "default_reasoning_effort")
    if isinstance(from_group, str) and from_group.strip():
        return from_group.strip()
    values: list[str] = []
    for info in model_infos:
        raw = info.get("default_reasoning_effort")
        if isinstance(raw, str) and raw.strip():
            values.append(raw.strip())
    selected = _single_value(values)
    return selected if isinstance(selected, str) else None


def _embedding_dimension(
    mode: str | None,
    group_info: object | None,
    model_infos: Sequence[Mapping[str, object]],
) -> int | None:
    if mode != "embedding":
        return None
    values: list[int] = []
    for source in (group_info, *model_infos):
        for key in EMBEDDING_DIMENSION_FIELDS:
            dimension = _positive_int(_field(source, key))
            if dimension is not None:
                values.append(dimension)
    selected = _single_value(values)
    return selected if isinstance(selected, int) else None


def _supported_openai_params(
    group_info: object | None,
    model_infos: Sequence[Mapping[str, object]],
) -> list[str] | None:
    from_group = _string_list(_field(group_info, "supported_openai_params"))
    if from_group is not None:
        return from_group
    for info in model_infos:
        parsed = _string_list(info.get("supported_openai_params"))
        if parsed is not None:
            return parsed
    return None


def enrich_model_entry(
    base: Mapping[str, object],
    *,
    group_info: object | None,
    model_infos: Sequence[Mapping[str, object]] = (),
    router: bool = False,
) -> dict[str, object]:
    """Add the normalized public metadata to one ``/v1/models`` row."""
    entry = dict(base)

    mode = _field(group_info, "mode")
    if isinstance(mode, str) and mode.strip():
        entry["mode"] = mode.strip()
    elif router and not isinstance(entry.get("mode"), str):
        entry["mode"] = "chat"

    for field in ("max_input_tokens", "max_output_tokens"):
        if field in entry and entry[field] is not None:
            continue
        value = _positive_int(_field(group_info, field))
        if value is not None:
            entry[field] = value

    for name in CAPABILITY_FIELDS:
        if name == "supports_reasoning":
            continue
        entry[name] = _capability(name, group_info, model_infos)

    efforts = _declared_efforts(group_info, model_infos)
    group_reasoning = _boolean(_field(group_info, "supports_reasoning"))
    deployment_reasoning = any(
        _boolean(info.get("supports_reasoning")) is True for info in model_infos
    )
    explicit_false = any(
        _boolean(info.get("supports_reasoning")) is False
        and group_reasoning is not True
        and not deployment_reasoning
        for info in model_infos
    )
    if group_reasoning is False:
        supports_reasoning = False
    elif group_reasoning is True or deployment_reasoning:
        supports_reasoning = True
    elif explicit_false:
        supports_reasoning = False
    else:
        supports_reasoning = efforts is not None
    entry["supports_reasoning"] = supports_reasoning

    entry["supported_reasoning_efforts"] = efforts if supports_reasoning else None
    default_effort = (
        _default_reasoning_effort(group_info, model_infos) if supports_reasoning else None
    )
    entry["default_reasoning_effort"] = default_effort

    entry["supported_openai_params"] = _supported_openai_params(group_info, model_infos)
    entry_mode = entry.get("mode")
    dimension = _embedding_dimension(
        entry_mode if isinstance(entry_mode, str) else None,
        group_info,
        model_infos,
    )
    if dimension is not None:
        entry["embedding_dimension"] = dimension
    return entry


def _group_info(router: Any, model_id: str) -> object | None:
    cached = getattr(router, "cached_model_group_info", None)
    if callable(cached):
        return cached(model_id)
    getter = getattr(router, "get_model_group_info", None)
    if callable(getter):
        return getter(model_group=model_id)
    return None


def _model_infos(router: Any, model_id: str) -> tuple[Mapping[str, object], ...]:
    getter = getattr(router, "get_model_list", None)
    if not callable(getter):
        return ()
    deployments = getter(model_name=model_id) or ()
    resolver = getattr(router, "get_deployment_model_info", None)
    infos: list[Mapping[str, object]] = []
    for deployment in deployments:
        explicit = _mapping(_field(deployment, "model_info"))
        params = _mapping(_field(deployment, "litellm_params"))
        merged: Mapping[str, object] = {}
        info_id = explicit.get("id")
        model_name = params.get("model")
        if isinstance(info_id, str) and isinstance(model_name, str) and callable(resolver):
            merged = _mapping(resolver(model_id=info_id, model_name=model_name))
        infos.append({**merged, **explicit})
    return tuple(infos)


def _is_auto_router_deployment(router: Any, model_id: str) -> bool:
    getter = getattr(router, "get_model_list", None)
    if not callable(getter):
        return False
    for deployment in getter(model_name=model_id) or ():
        params = _field(deployment, "litellm_params")
        model = _field(params, "model")
        if isinstance(model, str) and model.startswith("auto_router/"):
            return True
    return False


def enrich_listed_model(
    base: Mapping[str, object],
    *,
    model_id: str,
    llm_router: Any,
) -> dict[str, object]:
    from autoroute import is_router_name

    router = is_router_name(model_id) or _is_auto_router_deployment(
        llm_router, model_id
    )
    return enrich_model_entry(
        base,
        group_info=_group_info(llm_router, model_id),
        model_infos=_model_infos(llm_router, model_id),
        router=router,
    )


def install_model_metadata_hook() -> None:
    """Wrap LiteLLM's model info builder so ``/v1/models`` carries metadata."""
    from litellm.proxy import utils as proxy_utils

    original = proxy_utils.create_model_info_response
    if getattr(original, "__raiversed_metadata__", False):
        return

    @wraps(original)
    def create_model_info_response(
        model_id: str,
        provider: str,
        include_metadata: bool = False,
        fallback_type: str | None = None,
        llm_router: Any = None,
        get_model_info: Any = None,
    ) -> dict[str, object]:
        kwargs: dict[str, object] = {
            "model_id": model_id,
            "provider": provider,
            "include_metadata": include_metadata,
            "fallback_type": fallback_type,
            "llm_router": llm_router,
        }
        if get_model_info is not None:
            kwargs["get_model_info"] = get_model_info
        response = original(**kwargs)
        if not isinstance(response, Mapping) or llm_router is None:
            return response
        return enrich_listed_model(
            response,
            model_id=model_id,
            llm_router=llm_router,
        )

    create_model_info_response.__raiversed_metadata__ = True
    proxy_utils.create_model_info_response = create_model_info_response
