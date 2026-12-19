"""Environment helpers shared by the gateway hooks.

A missing or malformed value raises at import time: the gateway must fail at
boot rather than run with a half-configured hook.
"""

from __future__ import annotations

import math
import os


def required_env(name: str, *, hint: str = "provisioned by `pnpm llm:setup`") -> str:
    value = os.environ.get(name, "")
    if not value:
        raise RuntimeError(f"{name} must be set ({hint})")
    return value


def env_float(name: str, default: float) -> float:
    value = os.environ.get(name)
    if value is None or not value.strip():
        return default
    try:
        parsed = float(value)
    except ValueError:
        raise RuntimeError(f"{name} must be a number") from None
    if not math.isfinite(parsed):
        raise RuntimeError(f"{name} must be a finite number")
    return parsed
