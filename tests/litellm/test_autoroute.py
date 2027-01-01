"""Routing hook of the gateway: the rewrite must happen before the allowlist check.

    pnpm test:litellm

The hook imports LiteLLM's own payload-rewrite helper, so the test runs inside
the pinned LiteLLM image rather than against stubs.
"""

import hashlib
import hmac
import json
import os
import sys
import unittest
from pathlib import Path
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

import httpx  # noqa: E402

import autoroute  # noqa: E402
from entitlements import Entitlements  # noqa: E402
from litellm.proxy._types import ProxyException  # noqa: E402


class FakeRequest:
    def __init__(self, body):
        self.scope = {"parsed_body": (tuple(body.keys()), body)}
        self._json = body
        self._body = json.dumps(body).encode("utf-8")

    @property
    def model(self):
        return self._json["model"]


def chat_request(model="raiversed/efficient", **extra):
    body = {
        "model": model,
        "messages": [{"role": "user", "content": "write a short summary"}],
    }
    body.update(extra)
    return FakeRequest(body)


class Signature(unittest.TestCase):
    def test_format_matches_the_relay_webhook(self) -> None:
        body = b'{"router":"raiversed/efficient"}'
        header = autoroute.signature_header(body, "routing-secret", 1700000000)
        self.assertEqual(header, "t=1700000000,v1=" + hmac.new(
            b"routing-secret", b"1700000000." + body, hashlib.sha256
        ).hexdigest())


class Prefixes(unittest.TestCase):
    def test_configured_prefixes_are_router_names(self) -> None:
        self.assertTrue(autoroute.is_router_name("raiversed/efficient"))
        self.assertTrue(autoroute.is_router_name("raiversed/anything"))
        self.assertFalse(autoroute.is_router_name("openai/gpt-5"))
        self.assertFalse(autoroute.is_router_name("u-alice/qwen"))


class Turns(unittest.TestCase):
    def test_chat_completions_keep_human_asks_only(self) -> None:
        body = {
            "model": "raiversed/efficient",
            "messages": [
                {"role": "system", "content": "you are helpful"},
                {"role": "user", "content": "first question"},
                {"role": "assistant", "content": "first answer"},
                {"role": "user", "content": "second question"},
                {"role": "tool", "tool_call_id": "t1", "content": "tool output"},
            ],
            "tools": [{"type": "function", "function": {"name": "ls"}}],
        }
        turns, has_tools = autoroute.extract_turns(body)
        self.assertEqual([turn["text"] for turn in turns], ["first question", "second question"])
        self.assertTrue(all(turn["role"] == "user" for turn in turns))
        self.assertTrue(all(turn["toolOutput"] is False for turn in turns))
        self.assertTrue(has_tools)

    def test_attachments_are_reduced_to_routable_media_types(self) -> None:
        body = {
            "model": "raiversed/efficient",
            "messages": [
                {
                    "role": "user",
                    "content": [
                        {"type": "text", "text": "what is in this image"},
                        {"type": "image_url", "image_url": {"url": "data:image/webp;base64,AAAA"}},
                        {"type": "image_url", "image_url": {"url": "https://x/y.png"}},
                        {"type": "image_url", "image_url": {"url": "data:text/plain;base64,AAAA"}},
                    ],
                }
            ],
        }
        turns, _ = autoroute.extract_turns(body)
        self.assertEqual(turns[0]["mediaTypes"], ["image/webp", "image/jpeg"])
        self.assertEqual(turns[0]["text"], "what is in this image")

    def test_anthropic_messages_keep_text_and_documents(self) -> None:
        body = {
            "model": "raiversed/efficient",
            "messages": [
                {"role": "user", "content": "open the report"},
                {
                    "role": "assistant",
                    "content": [{"type": "tool_use", "id": "t1", "name": "read", "input": {}}],
                },
                {
                    "role": "user",
                    "content": [
                        {"type": "tool_result", "tool_use_id": "t1", "content": [{"type": "text", "text": "secret"}]},
                    ],
                },
                {
                    "role": "user",
                    "content": [
                        {"type": "text", "text": "summarize the report"},
                        {
                            "type": "document",
                            "source": {"type": "base64", "media_type": "application/pdf", "data": "AAAA"},
                        },
                    ],
                },
            ],
            "tools": [{"name": "read", "input_schema": {"type": "object"}}],
        }
        turns, has_tools = autoroute.extract_turns(body)
        self.assertEqual(len(turns), 2)
        self.assertEqual(turns[0]["text"], "open the report")
        self.assertEqual(turns[1]["text"], "summarize the report")
        self.assertEqual(turns[1]["mediaTypes"], ["application/pdf"])
        self.assertTrue(has_tools)

    def test_responses_input_is_normalised(self) -> None:
        body = {
            "model": "raiversed/efficient",
            "input": [
                {
                    "type": "message",
                    "role": "user",
                    "content": [
                        {"type": "input_text", "text": "explain this"},
                        {"type": "input_image", "image_url": "data:image/png;base64,AAAA"},
                    ],
                }
            ],
            "tools": [{"type": "function", "name": "ls", "parameters": {}}],
        }
        turns, has_tools = autoroute.extract_turns(body)
        self.assertEqual(turns[0]["text"], "explain this")
        self.assertEqual(turns[0]["mediaTypes"], ["image/png"])
        self.assertTrue(has_tools)

    def test_a_request_without_any_human_ask_is_refused(self) -> None:
        body = {
            "model": "raiversed/efficient",
            "messages": [
                {"role": "assistant", "content": "previous answer"},
            ],
        }
        turns, _ = autoroute.extract_turns(body)
        self.assertEqual(turns, [])

    def test_non_conforming_media_types_are_dropped(self) -> None:
        body = {
            "model": "raiversed/efficient",
            "messages": [
                {
                    "role": "user",
                    "content": [
                        {"type": "text", "text": "look"},
                        {"type": "image", "source": {"media_type": "image/PNG"}},
                        {"type": "image", "source": {"media_type": "image/x_y"}},
                        {"type": "image", "source": {"media_type": "image/" + "a" * 120}},
                    ],
                }
            ],
        }
        turns, _ = autoroute.extract_turns(body)
        self.assertEqual(turns[0]["mediaTypes"], ["image/png"])


class Entitled(unittest.TestCase):
    def test_gateway_facts_are_passed_per_model(self) -> None:
        entitlements = Entitlements(
            models=("gpt-x", "claude-x"),
            agents=(),
            mcp_servers=(),
            mcp_tool_permissions={},
            resources=(),
            gateway_facts={
                "gpt-x": {"mode": "chat", "tags": ["text"], "pricing": None},
            },
        )
        self.assertEqual(
            autoroute.build_entitled(entitlements),
            [
                {"publishedId": "gpt-x", "gateway": {"mode": "chat", "tags": ["text"], "pricing": None}},
                {"publishedId": "claude-x", "gateway": None},
            ],
        )


def entitlements(models=("gpt-x",), facts=None):
    return Entitlements(
        models=tuple(models),
        agents=(),
        mcp_servers=(),
        mcp_tool_permissions={},
        resources=(),
        gateway_facts=facts or {},
        decision_id="decision-1",
        subject_id="user-1",
        client_id="acme",
    )


class ResolverCall(unittest.IsolatedAsyncioTestCase):
    async def test_signed_request_reaches_the_resolver(self) -> None:
        seen = {}

        def handler(request: httpx.Request) -> httpx.Response:
            seen["url"] = str(request.url)
            seen["signature"] = request.headers["x-routing-signature"]
            seen["body"] = request.content
            return httpx.Response(
                200,
                json={
                    "router": "raiversed/efficient",
                    "target": "gpt-x",
                    "complexity": "SIMPLE",
                    "capabilities": ["text"],
                    "qualityShortfall": False,
                },
            )

        client = httpx.AsyncClient(transport=httpx.MockTransport(handler))
        try:
            decision = await autoroute.resolve_router(
                {
                    "router": "raiversed/efficient",
                    "entitled": [{"publishedId": "gpt-x", "gateway": None}],
                    "turns": [{"role": "user", "text": "hi", "mediaTypes": [], "toolOutput": False}],
                    "hasTools": False,
                },
                client=client,
                now=1700000000,
            )
        finally:
            await client.aclose()
        self.assertEqual(decision.target, "gpt-x")
        self.assertEqual(seen["url"], "https://raiversed.test/webhooks/routing/resolve")
        self.assertEqual(
            seen["signature"],
            autoroute.signature_header(seen["body"], autoroute.AUTOROUTE_SECRET, 1700000000),
        )

    async def test_no_matching_model_is_an_explicit_invalid_request(self) -> None:
        client = httpx.AsyncClient(
            transport=httpx.MockTransport(
                lambda request: httpx.Response(
                    422, json={"error": {"code": "RTR_002"}}
                )
            )
        )
        try:
            with self.assertRaises(ProxyException) as raised:
                await autoroute.resolve_router(
                    {"router": "raiversed/free"},
                    client=client,
                )
        finally:
            await client.aclose()
        self.assertEqual(raised.exception.code, "422")
        self.assertEqual(raised.exception.openai_code, autoroute.RTR_NO_MODEL)
        self.assertEqual(raised.exception.param, "model")
        self.assertEqual(raised.exception.type, "invalid_request_error")

    async def test_any_resolver_failure_is_fail_closed(self) -> None:
        for status, payload in [
            (422, {"error": {"code": "RTR_999"}}),
            (503, {"error": {"code": "RTR_003"}}),
            (500, {"error": "boom"}),
        ]:
            with self.subTest(status=status):
                client = httpx.AsyncClient(
                    transport=httpx.MockTransport(
                        lambda request: httpx.Response(status, json=payload)
                    )
                )
                try:
                    with self.assertRaises(ProxyException) as raised:
                        await autoroute.resolve_router(
                            {"router": "raiversed/efficient"},
                            client=client,
                        )
                finally:
                    await client.aclose()
                self.assertEqual(raised.exception.code, "503")
                self.assertEqual(raised.exception.openai_code, autoroute.RTR_UNAVAILABLE)

    async def test_a_transport_error_is_fail_closed(self) -> None:
        def handler(request: httpx.Request) -> httpx.Response:
            raise httpx.ConnectTimeout("resolver down")

        client = httpx.AsyncClient(transport=httpx.MockTransport(handler))
        try:
            with self.assertRaises(ProxyException) as raised:
                await autoroute.resolve_router(
                    {"router": "raiversed/efficient"}, client=client
                )
        finally:
            await client.aclose()
        self.assertEqual(raised.exception.code, "503")
        self.assertEqual(raised.exception.openai_code, autoroute.RTR_UNAVAILABLE)


class Rewrite(unittest.IsolatedAsyncioTestCase):
    async def test_router_name_is_rewritten_before_the_allowlist(self) -> None:
        request = chat_request(model="raiversed/efficient")

        def handler(req: httpx.Request) -> httpx.Response:
            return httpx.Response(
                200,
                json={
                    "router": "raiversed/efficient",
                    "target": "gpt-x",
                    "complexity": "SIMPLE",
                    "capabilities": ["text"],
                    "qualityShortfall": False,
                },
            )

        client = httpx.AsyncClient(transport=httpx.MockTransport(handler))
        try:
            await autoroute.maybe_rewrite(
                request, entitlements(models=("gpt-x",)), client=client
            )
        finally:
            await client.aclose()
        self.assertEqual(request._json["model"], "gpt-x")
        self.assertEqual(request.scope["parsed_body"][1]["model"], "gpt-x")

    async def test_explicit_models_are_untouched(self) -> None:
        request = chat_request(model="gpt-x")

        def handler(req: httpx.Request) -> httpx.Response:
            raise AssertionError("explicit models must not call the resolver")

        client = httpx.AsyncClient(transport=httpx.MockTransport(handler))
        try:
            await autoroute.maybe_rewrite(
                request, entitlements(models=("gpt-x",)), client=client
            )
        finally:
            await client.aclose()
        self.assertEqual(request._json["model"], "gpt-x")

    async def test_an_entitled_model_with_a_router_prefix_is_untouched(self) -> None:
        request = chat_request(model="raiversed/efficient")

        def handler(req: httpx.Request) -> httpx.Response:
            raise AssertionError("entitled models must not call the resolver")

        client = httpx.AsyncClient(transport=httpx.MockTransport(handler))
        try:
            await autoroute.maybe_rewrite(
                request, entitlements(models=("raiversed/efficient",)), client=client
            )
        finally:
            await client.aclose()
        self.assertEqual(request._json["model"], "raiversed/efficient")

    async def test_a_target_outside_the_entitled_list_is_refused(self) -> None:
        request = chat_request(model="raiversed/efficient")

        def handler(req: httpx.Request) -> httpx.Response:
            return httpx.Response(200, json={"target": "not-entitled"})

        client = httpx.AsyncClient(transport=httpx.MockTransport(handler))
        try:
            with self.assertRaises(ProxyException) as raised:
                await autoroute.maybe_rewrite(
                    request, entitlements(models=("gpt-x",)), client=client
                )
        finally:
            await client.aclose()
        self.assertEqual(raised.exception.code, "503")
        self.assertEqual(request._json["model"], "raiversed/efficient")

    async def test_a_request_without_a_message_to_route_is_refused(self) -> None:
        request = chat_request(model="raiversed/efficient", messages=[{"role": "assistant", "content": "x"}])
        with self.assertRaises(ProxyException) as raised:
            await autoroute.maybe_rewrite(request, entitlements(models=("gpt-x",)))
        self.assertEqual(raised.exception.code, "422")
        self.assertEqual(raised.exception.openai_code, autoroute.RTR_NO_ASK)

    async def test_a_malformed_body_is_fail_closed(self) -> None:
        request = chat_request(model="raiversed/efficient", messages=42)
        with self.assertRaises(ProxyException) as raised:
            await autoroute.maybe_rewrite(request, entitlements(models=("gpt-x",)))
        self.assertEqual(raised.exception.code, "503")
        self.assertEqual(raised.exception.openai_code, autoroute.RTR_UNAVAILABLE)
        self.assertEqual(request._json["model"], "raiversed/efficient")

    async def test_a_malformed_body_warning_names_the_exception_type(self) -> None:
        request = chat_request(model="raiversed/efficient")
        with mock.patch.object(autoroute, "extract_turns", side_effect=ValueError("secret request body")):
            with self.assertLogs(autoroute.logger, level="WARNING") as logs:
                with self.assertRaises(ProxyException):
                    await autoroute.maybe_rewrite(request, entitlements(models=("gpt-x",)))
        output = "\n".join(logs.output)
        self.assertIn("ValueError", output)
        self.assertNotIn("secret request body", output)


if __name__ == "__main__":
    unittest.main()
