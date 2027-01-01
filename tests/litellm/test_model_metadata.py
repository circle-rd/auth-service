"""Unit tests for the public metadata normalization on listed models.

    pnpm test:litellm

The pure normalizer is exercised against small metadata objects, and the
LiteLLM hook is checked against a real Router so the fields come from the
configured model_info and cost map rather than test-only constants.
"""

import os
import sys
import unittest
from pathlib import Path
from types import SimpleNamespace

for name, value in {
    "JWT_PUBLIC_KEY_URL": "https://auth.test/api/auth/jwks",
    "JWT_ISSUER": "https://auth.test",
    "JWT_AUDIENCE": "https://llm.test",
    "LITELLM_MASTER_KEY": "sk-master",
    "LITELLM_SALT_KEY": "salt",
    "WALLET_AUTH_URL": "https://auth.test",
    "WALLET_CLIENT_ID": "litellm-wallet",
    "WALLET_CLIENT_SECRET": "secret",
    "GATEWAY_ENTITLEMENTS_URL": "https://auth.test",
    "AUTOROUTE_URL": "https://raiversed.test/webhooks/routing/resolve",
    "AUTOROUTE_SECRET": "routing-secret",
    "AUTOROUTE_PREFIXES": "raiversed/",
}.items():
    os.environ.setdefault(name, value)

sys.path.insert(0, str(Path(os.environ.get("GATEWAY_DIR", "/gateway"))))

import model_metadata  # noqa: E402


class NormalizeModelEntry(unittest.TestCase):
    def test_reasoning_model_uses_the_dedicated_fields_and_levels(self) -> None:
        group = SimpleNamespace(
            mode="chat",
            max_input_tokens=128000.0,
            max_output_tokens=16000.0,
            supports_function_calling=True,
            supports_parallel_function_calling=True,
            supports_vision=True,
            supports_reasoning=True,
            supports_web_search=True,
            supports_url_context=False,
            supports_fast_mode=False,
            supported_reasoning_efforts=("low", "medium", "high"),
            supported_openai_params=("temperature", "reasoning_effort"),
        )
        entry = model_metadata.enrich_model_entry(
            {"id": "reason-model"},
            group_info=group,
            model_infos=({"default_reasoning_effort": "medium"},),
        )
        self.assertEqual(entry["mode"], "chat")
        self.assertEqual(entry["max_input_tokens"], 128000)
        self.assertEqual(entry["max_output_tokens"], 16000)
        self.assertTrue(entry["supports_reasoning"])
        self.assertEqual(entry["supported_reasoning_efforts"], ["low", "medium", "high"])
        self.assertEqual(entry["default_reasoning_effort"], "medium")
        self.assertTrue(entry["supports_function_calling"])
        self.assertTrue(entry["supports_parallel_function_calling"])
        self.assertTrue(entry["supports_vision"])
        self.assertTrue(entry["supports_web_search"])
        self.assertFalse(entry["supports_url_context"])
        self.assertFalse(entry["supports_fast_mode"])
        self.assertEqual(entry["supported_openai_params"], ["temperature", "reasoning_effort"])

    def test_supported_openai_params_never_infers_reasoning(self) -> None:
        entry = model_metadata.enrich_model_entry(
            {"id": "no-reason"},
            group_info=SimpleNamespace(
                mode="chat",
                supports_reasoning=False,
                supported_openai_params=("temperature", "reasoning_effort"),
            ),
            model_infos=({"supports_reasoning": False},),
        )
        self.assertFalse(entry["supports_reasoning"])
        self.assertIsNone(entry["supported_reasoning_efforts"])
        self.assertIsNone(entry["default_reasoning_effort"])
        self.assertIn("reasoning_effort", entry["supported_openai_params"])

    def test_reasoning_without_named_levels_reports_no_levels(self) -> None:
        entry = model_metadata.enrich_model_entry(
            {"id": "toggle-reason"},
            group_info=SimpleNamespace(
                mode="chat",
                supports_reasoning=True,
                supported_reasoning_efforts=(),
            ),
        )
        self.assertTrue(entry["supports_reasoning"])
        self.assertIsNone(entry["supported_reasoning_efforts"])
        self.assertIsNone(entry["default_reasoning_effort"])

    def test_explicit_false_support_discards_configured_levels(self) -> None:
        entry = model_metadata.enrich_model_entry(
            {"id": "no-reason"},
            group_info=SimpleNamespace(mode="chat", supports_reasoning=False),
            model_infos=(
                {
                    "supports_reasoning": False,
                    "reasoning_effort_levels": ["low", "high"],
                    "default_reasoning_effort": "high",
                },
            ),
        )
        self.assertFalse(entry["supports_reasoning"])
        self.assertIsNone(entry["supported_reasoning_efforts"])
        self.assertIsNone(entry["default_reasoning_effort"])

    def test_group_level_false_overrides_declared_levels(self) -> None:
        entry = model_metadata.enrich_model_entry(
            {"id": "group-false"},
            group_info=SimpleNamespace(
                mode="chat",
                supports_reasoning=False,
                supported_reasoning_efforts=("low", "high"),
            ),
            model_infos=(
                {
                    "reasoning_effort_levels": ["low", "high"],
                    "default_reasoning_effort": "high",
                },
            ),
        )
        self.assertFalse(entry["supports_reasoning"])
        self.assertIsNone(entry["supported_reasoning_efforts"])
        self.assertIsNone(entry["default_reasoning_effort"])

    def test_embedding_model_exposes_its_dimension(self) -> None:
        entry = model_metadata.enrich_model_entry(
            {"id": "embed"},
            group_info=SimpleNamespace(mode="embedding", max_input_tokens=8191),
            model_infos=({"output_vector_size": 1536},),
        )
        self.assertEqual(entry["mode"], "embedding")
        self.assertEqual(entry["embedding_dimension"], 1536)
        self.assertEqual(entry["max_input_tokens"], 8191)
        self.assertFalse(entry["supports_reasoning"])

    def test_router_keeps_mode_chat_without_inventing_capabilities(self) -> None:
        entry = model_metadata.enrich_model_entry(
            {"id": "raiversed/free", "object": "model"},
            group_info=None,
            router=True,
        )
        self.assertEqual(entry["mode"], "chat")
        self.assertFalse(entry["supports_function_calling"])
        self.assertFalse(entry["supports_vision"])
        self.assertFalse(entry["supports_reasoning"])
        self.assertIsNone(entry["supported_reasoning_efforts"])
        self.assertIsNone(entry["default_reasoning_effort"])
        self.assertNotIn("embedding_dimension", entry)

    def test_model_without_metadata_keeps_only_available_fields(self) -> None:
        entry = model_metadata.enrich_model_entry(
            {"id": "bare", "object": "model", "owned_by": "openai"},
            group_info=None,
        )
        self.assertNotIn("mode", entry)
        self.assertNotIn("max_input_tokens", entry)
        self.assertNotIn("embedding_dimension", entry)
        self.assertFalse(entry["supports_reasoning"])
        self.assertIsNone(entry["supported_openai_params"])

    def test_unknown_metadata_keys_are_never_copied(self) -> None:
        entry = model_metadata.enrich_model_entry(
            {"id": "model"},
            group_info=SimpleNamespace(
                mode="chat",
                api_base="https://internal.invalid",
                input_cost_per_token=0.000001,
            ),
            model_infos=(
                {
                    "api_key": "sk-secret",
                    "api_base": "https://internal.invalid",
                    "id": "deployment-1",
                    "input_cost_per_token": 0.000001,
                    "supports_reasoning": True,
                },
            ),
        )
        serialized = repr(entry)
        for forbidden in [
            "api_key",
            "api_base",
            "sk-secret",
            "internal.invalid",
            "deployment-1",
            "input_cost_per_token",
        ]:
            self.assertNotIn(forbidden, serialized)


class LiteLLMHook(unittest.TestCase):
    @classmethod
    def setUpClass(cls) -> None:
        from litellm import Router
        from litellm.proxy import utils as proxy_utils

        model_metadata.install_model_metadata_hook()
        cls.create = staticmethod(proxy_utils.create_model_info_response)
        cls.create_fn = staticmethod(proxy_utils.create_model_info_response)
        cls.router = Router(
            model_list=[
                {
                    "model_name": "configured-reason",
                    "litellm_params": {
                        "model": "openai/gpt-4o-mini",
                        "api_key": "sk-secret-internal",
                        "api_base": "https://internal.invalid",
                    },
                    "model_info": {
                        "id": "deployment-reason",
                        "mode": "chat",
                        "supports_reasoning": True,
                        "reasoning_effort_levels": ["low", "high"],
                        "default_reasoning_effort": "low",
                        "supports_function_calling": True,
                    },
                },
                {
                    "model_name": "raiversed/free",
                    "litellm_params": {
                        "model": "auto_router/complexity_router",
                        "complexity_router_config": {
                            "tiers": {
                                "SIMPLE": ["missing"],
                                "MEDIUM": ["missing"],
                                "COMPLEX": ["missing"],
                                "REASONING": ["missing"],
                            }
                        },
                    },
                    "model_info": {"id": "deployment-router"},
                },
            ]
        )

    def test_hook_enriches_a_configured_model(self) -> None:
        entry = self.create(
            model_id="configured-reason",
            provider="openai",
            llm_router=self.router,
        )
        self.assertEqual(entry["mode"], "chat")
        self.assertTrue(entry["supports_reasoning"])
        self.assertEqual(entry["supported_reasoning_efforts"], ["low", "high"])
        self.assertEqual(entry["default_reasoning_effort"], "low")
        self.assertTrue(entry["supports_function_calling"])
        self.assertNotIn("api_key", entry)
        self.assertNotIn("api_base", entry)
        self.assertNotIn("deployment-reason", repr(entry))

    def test_hook_keeps_router_mode_and_hides_capabilities(self) -> None:
        entry = self.create(
            model_id="raiversed/free",
            provider="openai",
            llm_router=self.router,
        )
        self.assertEqual(entry["id"], "raiversed/free")
        self.assertEqual(entry["mode"], "chat")
        self.assertFalse(entry["supports_reasoning"])
        self.assertIsNone(entry["supported_reasoning_efforts"])

    def test_hook_is_idempotent(self) -> None:
        from litellm.proxy import utils as proxy_utils

        model_metadata.install_model_metadata_hook()
        self.assertIs(proxy_utils.create_model_info_response, self.create_fn)


if __name__ == "__main__":
    unittest.main()
