"""Gateway HTTP integration tests against the real LiteLLM proxy app.

    pnpm test:litellm

The app, routing endpoint handlers and auth dependency are LiteLLM's own; only
the auth-service resolver is replaced by an in-process fake. This covers the
entitlement filtering, the public metadata contract on ``/v1/models`` and the
route policy of the administration endpoints.
"""

import json
import os
import sys
import unittest
from pathlib import Path
from types import SimpleNamespace
from unittest import mock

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
    "AUTOROUTE_TIMEOUT_MS": "500",
}.items():
    os.environ.setdefault(name, value)

sys.path.insert(0, str(Path(os.environ.get("GATEWAY_DIR", "/gateway"))))

from fastapi.testclient import TestClient  # noqa: E402
from litellm import Router  # noqa: E402

import custom_auth  # noqa: E402
import entitlements  # noqa: E402
import resource_discovery  # noqa: E402
import litellm  # noqa: E402
import litellm.proxy.proxy_server as proxy_server  # noqa: E402
from entitlements import Entitlements, EntitlementsRejected  # noqa: E402

VALID_KEY = "cgk_" + "A" * 43
ALLOWED = ["reason-model", "no-reason", "embed-model", "raiversed/free", "bare-model"]

MODEL_LIST = [
    {
        "model_name": "reason-model",
        "litellm_params": {
            "model": "openai/gpt-4o-mini",
            "api_key": "sk-secret-internal",
            "api_base": "https://internal.invalid",
        },
        "model_info": {
            "id": "deployment-reason",
            "mode": "chat",
            "supports_reasoning": True,
            "reasoning_effort_levels": ["low", "medium", "high"],
            "default_reasoning_effort": "medium",
            "supports_function_calling": True,
            "supports_parallel_function_calling": True,
            "max_input_tokens": 128000,
            "max_output_tokens": 16000,
        },
    },
    {
        "model_name": "no-reason",
        "litellm_params": {"model": "openai/gpt-4o-mini"},
        "model_info": {
            "id": "deployment-no-reason",
            "mode": "chat",
            "supports_reasoning": False,
            "reasoning_effort_levels": ["low", "high"],
            "supports_function_calling": True,
        },
    },
    {
        "model_name": "embed-model",
        "litellm_params": {"model": "openai/text-embedding-3-small"},
        "model_info": {
            "id": "deployment-embed",
            "mode": "embedding",
            "output_vector_size": 1536,
            "max_input_tokens": 8191,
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
    {
        "model_name": "bare-model",
        "litellm_params": {"model": "openai/mystery-model-xyz"},
        "model_info": {"id": "deployment-bare"},
    },
    {
        "model_name": "secret-model",
        "litellm_params": {
            "model": "openai/gpt-4o-mini",
            "api_key": "sk-secret-other",
            "api_base": "https://internal.example",
        },
        "model_info": {"id": "deployment-secret", "mode": "chat"},
    },
]


def entitled(models=ALLOWED) -> Entitlements:
    return Entitlements(
        models=tuple(models),
        agents=(),
        mcp_servers=(),
        mcp_tool_permissions={},
        resources=(),
        decision_id="decision-1",
        subject_id="user-1",
        client_id="acme",
        key_id="key-1",
    )


class FakeResolver:
    def __init__(self) -> None:
        self.answer = entitled()
        self.key_error: Exception | None = None
        self.resolve_error: Exception | None = None

    async def resolve_key(self, key):
        if self.key_error is not None:
            raise self.key_error
        return self.answer

    async def resolve(self, token, subject, client, pool):
        if self.resolve_error is not None:
            raise self.resolve_error
        return self.answer


class GatewayEndpoints(unittest.TestCase):
    @classmethod
    def setUpClass(cls) -> None:
        cls.old_callbacks = litellm.callbacks
        router = Router(model_list=MODEL_LIST)
        proxy_server.llm_router = router
        proxy_server.llm_model_list = router.model_list
        proxy_server.user_model = None
        proxy_server.prisma_client = None
        proxy_server.user_custom_auth = custom_auth.user_api_key_auth
        proxy_server.general_settings = {
            "custom_auth_run_common_checks": True,
            "store_model_in_db": False,
        }
        proxy_server.master_key = "sk-master"
        litellm.callbacks = [resource_discovery.resource_sharing_logger]
        cls.client = TestClient(proxy_server.app)

    @classmethod
    def tearDownClass(cls) -> None:
        litellm.callbacks = cls.old_callbacks

    def setUp(self) -> None:
        self.resolver = FakeResolver()
        entitlements.set_resolver_for_tests(self.resolver)

    def tearDown(self) -> None:
        entitlements.set_resolver_for_tests(None)

    def get(self, path: str, token: str = VALID_KEY):
        return self.client.get(
            path,
            headers={"Authorization": f"Bearer {token}"},
        )

    def post(self, path: str, body: dict, token: str = VALID_KEY):
        return self.client.post(
            path,
            headers={"Authorization": f"Bearer {token}"},
            json=body,
        )

    def models_of(self, response) -> dict[str, dict]:
        self.assertEqual(response.status_code, 200, response.text)
        return {entry["id"]: entry for entry in response.json()["data"]}

    def test_models_lists_the_entitled_pool_with_normalized_metadata(self) -> None:
        response = self.get("/v1/models")
        models = self.models_of(response)

        self.assertEqual(set(models), set(ALLOWED))
        self.assertNotIn("secret-model", models)

        reason = models["reason-model"]
        self.assertEqual(reason["mode"], "chat")
        self.assertEqual(reason["max_input_tokens"], 128000)
        self.assertEqual(reason["max_output_tokens"], 16000)
        self.assertTrue(reason["supports_function_calling"])
        self.assertTrue(reason["supports_parallel_function_calling"])
        self.assertTrue(reason["supports_vision"])
        self.assertTrue(reason["supports_reasoning"])
        self.assertEqual(reason["supported_reasoning_efforts"], ["low", "medium", "high"])
        self.assertEqual(reason["default_reasoning_effort"], "medium")
        self.assertIn("reasoning_effort", reason["supported_openai_params"])

        no_reason = models["no-reason"]
        self.assertFalse(no_reason["supports_reasoning"])
        self.assertIsNone(no_reason["supported_reasoning_efforts"])
        self.assertIsNone(no_reason["default_reasoning_effort"])
        self.assertIn("reasoning_effort", no_reason["supported_openai_params"])

        embed = models["embed-model"]
        self.assertEqual(embed["mode"], "embedding")
        self.assertEqual(embed["embedding_dimension"], 1536)
        self.assertEqual(embed["max_input_tokens"], 8191)
        self.assertFalse(embed["supports_reasoning"])

        router = models["raiversed/free"]
        self.assertEqual(router["mode"], "chat")
        self.assertFalse(router["supports_reasoning"])
        self.assertFalse(router["supports_function_calling"])
        self.assertIsNone(router["supported_reasoning_efforts"])
        self.assertIsNone(router["default_reasoning_effort"])

        bare = models["bare-model"]
        self.assertNotIn("mode", bare)
        self.assertNotIn("embedding_dimension", bare)
        self.assertFalse(bare["supports_reasoning"])

        serialized = json.dumps(response.json(), sort_keys=True)
        for forbidden in [
            "sk-secret-internal",
            "sk-secret-other",
            "api_key",
            "api_base",
            "internal.invalid",
            "internal.example",
            "deployment-",
            "secret-model",
            "input_cost_per_token",
            "output_cost_per_token",
        ]:
            self.assertNotIn(forbidden, serialized)

    def test_oidc_and_personal_key_list_the_same_models(self) -> None:
        personal = self.models_of(self.get("/v1/models"))

        async def signing_key(kid):
            return SimpleNamespace(key="unused")

        with (
            mock.patch.object(custom_auth, "_signing_key", new=signing_key),
            mock.patch.object(
                custom_auth.jwt,
                "get_unverified_header",
                return_value={"kid": "kid-1"},
            ),
            mock.patch.object(
                custom_auth.jwt,
                "decode",
                return_value={"sub": "user-1", "azp": "acme"},
            ),
        ):
            oidc_response = self.get(
                "/v1/models",
                token="eyJhbGciOiJFUzI1NiJ9.eyJzdWIiOiJ1c2VyLTEifQ.sig",
            )
        oidc = self.models_of(oidc_response)

        self.assertEqual(set(oidc), set(personal))
        self.assertEqual(oidc["reason-model"], personal["reason-model"])
        self.assertEqual(oidc["embed-model"], personal["embed-model"])

    def test_out_of_pool_model_is_not_listed_and_cannot_be_called(self) -> None:
        self.assertNotIn("secret-model", self.models_of(self.get("/v1/models")))

        chat = self.post(
            "/v1/chat/completions",
            {
                "model": "secret-model",
                "messages": [{"role": "user", "content": "hello"}],
            },
        )
        self.assertEqual(chat.status_code, 403, chat.text)
        self.assertEqual(chat.json()["error"]["type"], "key_model_access_denied")

        embeddings = self.post(
            "/v1/embeddings",
            {"model": "secret-model", "input": "hello"},
        )
        self.assertEqual(embeddings.status_code, 403, embeddings.text)
        self.assertEqual(
            embeddings.json()["error"]["type"],
            "key_model_access_denied",
        )

        filtered = self.get("/model_group/info?model_group=secret-model")
        self.assertEqual(filtered.status_code, 403)
        self.assertNotIn("secret-model", filtered.text)

    def test_revoked_key_is_rejected_with_401(self) -> None:
        self.resolver.key_error = EntitlementsRejected("revoked")
        response = self.get("/v1/models")
        self.assertEqual(response.status_code, 401, response.text)
        self.assertEqual(response.json()["error"]["type"], "auth_error")

    def test_administration_model_routes_stay_closed_to_users(self) -> None:
        for path in [
            "/model_group/info",
            "/model_group/info?model_group=reason-model",
            "/v1/model/info",
            "/model/info",
        ]:
            with self.subTest(path=path):
                response = self.get(path)
                self.assertEqual(response.status_code, 403, response.text)
                self.assertEqual(
                    response.json()["error"]["message"],
                    "This endpoint is not available to users",
                )


if __name__ == "__main__":
    unittest.main()
