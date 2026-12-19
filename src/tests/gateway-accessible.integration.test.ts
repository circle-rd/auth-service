import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { makeAuthServer, type AuthServerHandle } from "./helpers/server.js";
import { bootstrap } from "../bootstrap.js";
import { ensureCatalogueApplication } from "../services/resources/catalogue-app.js";
import { ensureGpuSdkClient } from "../services/gpu-clients.js";
import { syncBuiltinSchemes } from "../services/resources/scheme-service.js";
import { cleanDb } from "./helpers/db.js";
import {
  createMachineClient,
  signInAs,
  userRelayToken,
  type Actor,
} from "./helpers/relay.js";
import { eq } from "drizzle-orm";
import { db } from "../db/index.js";
import { applications } from "../db/schema.js";
import { resources } from "../db/resource-schema.js";
import { gatewayObjects, resourceGatewayLinks } from "../db/gateway-schema.js";

vi.hoisted(() => {
  process.env.RESOURCE_SCHEMES_ENABLED = "llm,agent,mcp,ssh,gpu";
  process.env.RESOURCE_SHARING_ENABLED = "true";
  process.env.GPU_RELAY_URL = "https://relay.example";
  process.env.GPU_SDK_CLIENT_ID = "gpu-relay-sdk";
  process.env.GPU_APPLICATION_SLUG = "gpu-app";
  process.env.OAUTH_DEVICE_GRANT_ENABLED = "true";
  process.env.REVERSE_AGENT_RESOURCE = "https://relay.example";
});

const RELAY_URL = "https://relay.example";

let handle: AuthServerHandle;
let superadmin: Actor;
let owner: Actor;
let machineToken: string;
let attachOnlyToken: string;

beforeAll(async () => {
  handle = await makeAuthServer();
  await cleanDb();
  superadmin = await signInAs(handle, "root@example.com", "superadmin", null);
  owner = await signInAs(handle, "owner@example.com", "user", "owner");
  await bootstrap();
  await syncBuiltinSchemes();
  await ensureCatalogueApplication();

  const gpuApp = await handle.app.inject({
    method: "POST",
    url: "/api/admin/applications",
    headers: {
      cookie: superadmin.cookie,
      "content-type": "application/json",
    },
    payload: JSON.stringify({
      name: "gpu-app",
      slug: "gpu-app",
      isPublic: true,
      resourceSharingEnabled: true,
      autoShareRelayModels: true,
    }),
  });
  expect(gpuApp.statusCode).toBe(201);
  await ensureGpuSdkClient();

  machineToken = await createMachineClient(handle, superadmin, "gpu-enroller", [
    "gateway:gpu:attach",
    "resources:read",
  ]);
  attachOnlyToken = await createMachineClient(
    handle,
    superadmin,
    "gpu-attach-only",
    ["gateway:gpu:attach"],
  );

  const attached = await handle.app.inject({
    method: "POST",
    url: "/api/internal/gateway/gpu/attach",
    headers: {
      authorization: `Bearer ${machineToken}`,
      "content-type": "application/json",
    },
    payload: JSON.stringify({
      ownerSub: owner.id,
      resourceName: "rig-1",
    }),
  });
  expect(attached.statusCode).toBe(200);
});

afterAll(async () => {
  await handle.cleanup();
});

describe("gateway accessible-resources", () => {
  it("lists the GPU resources the forwarded user token may reach", async () => {
    const token = await userRelayToken(handle, owner, RELAY_URL);
    const response = await handle.app.inject({
      method: "POST",
      url: "/api/internal/gateway/accessible-resources",
      headers: {
        authorization: `Bearer ${machineToken}`,
        "content-type": "application/json",
      },
      payload: JSON.stringify({ token, scheme: "gpu" }),
    });
    expect(response.statusCode).toBe(200);
    const body = response.json() as {
      resources: Array<{ resourceUri: string; scheme: string }>;
    };
    expect(body.resources.map((resource) => resource.resourceUri)).toContain(
      "gpu://u-owner/rig-1",
    );
  });

  it("narrows by pool and by scheme", async () => {
    const token = await userRelayToken(handle, owner, RELAY_URL);
    const call = (body: Record<string, string>) =>
      handle.app.inject({
        method: "POST",
        url: "/api/internal/gateway/accessible-resources",
        headers: {
          authorization: `Bearer ${machineToken}`,
          "content-type": "application/json",
        },
        payload: JSON.stringify({ token, ...body }),
      });

    const own = await call({ scheme: "gpu", pool: "@user" });
    expect(own.statusCode).toBe(200);
    expect(
      (own.json() as { resources: unknown[] }).resources.length,
    ).toBeGreaterThan(0);

    // An org pool narrows the grants that apply, never the caller's ownership.
    const byOrg = await call({
      scheme: "gpu",
      pool: "00000000-0000-0000-0000-000000000000",
    });
    expect(byOrg.statusCode).toBe(200);
    expect(
      (
        byOrg.json() as { resources: Array<{ resourceUri: string }> }
      ).resources.map((resource) => resource.resourceUri),
    ).toEqual(["gpu://u-owner/rig-1"]);

    const otherScheme = await call({ scheme: "llm" });
    expect(otherScheme.statusCode).toBe(200);
    expect((otherScheme.json() as { resources: unknown[] }).resources).toEqual(
      [],
    );
  });

  it("rejects a machine client without resources:read", async () => {
    const token = await userRelayToken(handle, owner, RELAY_URL);
    const response = await handle.app.inject({
      method: "POST",
      url: "/api/internal/gateway/accessible-resources",
      headers: {
        authorization: `Bearer ${attachOnlyToken}`,
        "content-type": "application/json",
      },
      payload: JSON.stringify({ token, scheme: "gpu" }),
    });
    expect(response.statusCode).toBe(403);
  });

  it("carries the mirrored gateway facts for a resource linked to a gateway model", async () => {
    const [app] = await db
      .select({ id: applications.id })
      .from(applications)
      .where(eq(applications.slug, "catalogue"));
    const [resource] = await db
      .insert(resources)
      .values({
        applicationId: app!.id,
        scheme: "llm",
        locator: "catalogue/openai/gpt-5.6-sol",
        uri: "llm://catalogue/openai/gpt-5.6-sol",
        displayName: "GPT 5.6 Sol",
        ownerType: "user",
        ownerId: owner.id,
        status: "validated",
      })
      .returning({ id: resources.id });
    const [object] = await db
      .insert(gatewayObjects)
      .values({
        kind: "model",
        litellmId: "openai/gpt-5.6-sol",
        objectName: "openai/gpt-5.6-sol",
        displayName: "GPT 5.6 Sol",
        metadata: {
          pricing: {
            free: false,
            inputPerToken: 0.00000125,
            outputPerToken: 0.00001,
            source: "litellm",
            stale: false,
          },
          supports: {
            functionCalling: true,
            vision: true,
            videoInput: false,
            audioInput: false,
            audioOutput: false,
          },
          mode: "chat",
          tags: ["music", "unknown-future-tag"],
          contextLength: 272000,
        },
      })
      .returning({ id: gatewayObjects.id });
    await db
      .insert(resourceGatewayLinks)
      .values({ resourceId: resource!.id, gatewayObjectId: object!.id });

    const expectedFacts = {
      pricing: {
        free: false,
        inputPerToken: 0.00000125,
        outputPerToken: 0.00001,
      },
      supports: {
        functionCalling: true,
        vision: true,
        videoInput: false,
        audioInput: false,
        audioOutput: false,
      },
      mode: "chat",
      tags: ["music", "unknown-future-tag"],
      contextLength: 272000,
    };

    const viaUser = await handle.app.inject({
      method: "GET",
      url: "/api/user/accessible-resources?scheme=llm",
      headers: { cookie: owner.cookie },
    });
    expect(viaUser.statusCode).toBe(200);
    const userBody = viaUser.json() as {
      resources: Array<Record<string, unknown> & { resourceUri: string }>;
    };
    expect(
      userBody.resources.find(
        (r) => r.resourceUri === "llm://catalogue/openai/gpt-5.6-sol",
      )?.gateway,
    ).toEqual(expectedFacts);
  });

  it("rejects a forwarded token that is not a first-party access token", async () => {
    const response = await handle.app.inject({
      method: "POST",
      url: "/api/internal/gateway/accessible-resources",
      headers: {
        authorization: `Bearer ${machineToken}`,
        "content-type": "application/json",
      },
      payload: JSON.stringify({ token: "not-a-real-token-0000000000" }),
    });
    expect(response.statusCode).toBe(401);
  });
});
