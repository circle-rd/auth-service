import { eq } from "drizzle-orm";
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.hoisted(() => {
  process.env.RESOURCE_SCHEMES_ENABLED = "llm,agent,mcp,ssh,gpu";
  process.env.GPU_RELAY_URL = "https://relay.example";
  process.env.GPU_SDK_CLIENT_ID = "gpu-relay-sdk";
  process.env.GPU_APPLICATION_SLUG = "gpu-app";
  process.env.OAUTH_DEVICE_GRANT_ENABLED = "true";
  process.env.RESOURCE_SHARING_ENABLED = "true";
  process.env.REVERSE_AGENT_RESOURCE = "https://relay.example";
});

import type * as GrantsModule from "../services/resources/grants.js";

vi.mock("../services/resources/grants.js", async (importOriginal) => {
  const actual = await importOriginal<typeof GrantsModule>();
  return {
    ...actual,
    createResourceGrant: vi.fn(actual.createResourceGrant),
  };
});

import { db } from "../db/index.js";
import { member, organization, user as userTable } from "../db/auth-schema.js";
import { resourceGrants, resources } from "../db/resource-schema.js";
import { applications, userApplications } from "../db/schema.js";
import { declareGpuNode } from "../services/resources/gpu-nodes.js";
import {
  CATALOGUE_SLUG,
  ensureCatalogueApplication,
} from "../services/resources/catalogue-app.js";
import { authorize } from "../services/resources/policy.js";
import { createResourceGrant } from "../services/resources/grants.js";
import {
  createResource,
  markResourceValidated,
} from "../services/resources/registry.js";
import {
  enableSchemeForApplication,
  syncBuiltinSchemes,
} from "../services/resources/scheme-service.js";
import { recordUsageEvent } from "../services/resources/usage.js";
import { cleanDb } from "./helpers/db.js";

const RELAY = "https://relay.example";

async function seedUser(id: string, username: string | null): Promise<void> {
  await db.insert(userTable).values({
    id,
    name: id,
    email: `${id}@example.com`,
    emailVerified: true,
    role: "user",
    username: username ?? null,
    createdAt: new Date(),
    updatedAt: new Date(),
  });
}

async function seedOrg(
  id: string,
  slug: string,
  memberIds: readonly string[],
): Promise<void> {
  await db.insert(organization).values({
    id,
    name: slug,
    slug,
    team: true,
    createdAt: new Date(),
  });
  for (const userId of memberIds) {
    await db.insert(member).values({
      id: `${id}-${userId}`,
      organizationId: id,
      userId,
      role: "owner",
      createdAt: new Date(),
    });
  }
}

async function seedSdkApplication(): Promise<string> {
  const [app] = await db
    .insert(applications)
    .values({
      name: "gpu-app",
      slug: "gpu-app",
      resourceSharingEnabled: true,
      autoShareRelayModels: true,
      allowedResources: [RELAY],
    })
    .returning({ id: applications.id });
  await enableSchemeForApplication(app!.id, "gpu");
  for (const userId of ["alice-id", "bob-id"]) {
    await db.insert(userApplications).values({
      userId,
      applicationId: app!.id,
      isActive: true,
    });
  }
  return app!.id;
}

beforeEach(async () => {
  await cleanDb();
  await syncBuiltinSchemes();
  await ensureCatalogueApplication();
  await seedUser("alice-id", "alice");
  await seedUser("bob-id", "bob");
  await seedUser("noname-id", null);
});

const grantsOf = () =>
  db
    .select({
      subjectType: resourceGrants.subjectType,
      subjectId: resourceGrants.subjectId,
      permission: resourceGrants.permission,
      createdBy: resourceGrants.createdBy,
    })
    .from(resourceGrants)
    .orderBy(resourceGrants.subjectType, resourceGrants.subjectId);

describe("GPU node declaration", () => {
  it("declares a validated user-owned resource and auto-shares it with opted-in applications", async () => {
    await seedSdkApplication();
    const declaration = await declareGpuNode({
      ownerSub: "alice-id",
      resourceName: "rig-1a2b",
    });
    expect(declaration.resourceUri).toBe("gpu://u-alice/rig-1a2b");
    expect(declaration.created).toBe(true);
    const [resource] = await db.select().from(resources);
    expect(resource).toMatchObject({
      uri: "gpu://u-alice/rig-1a2b",
      scheme: "gpu",
      ownerType: "user",
      ownerId: "alice-id",
      status: "validated",
    });
    expect(await grantsOf()).toEqual([
      {
        subjectType: "application",
        subjectId: "gpu-app",
        permission: "read",
        createdBy: "alice-id",
      },
    ]);
  });

  it("is idempotent and keeps the existing resource on re-attach", async () => {
    await seedSdkApplication();
    const first = await declareGpuNode({
      ownerSub: "alice-id",
      resourceName: "rig-1a2b",
    });
    const second = await declareGpuNode({
      ownerSub: "alice-id",
      resourceName: "rig-1a2b",
    });
    expect(second.created).toBe(false);
    expect(second.resourceId).toBe(first.resourceId);
    expect(await db.select().from(resources)).toHaveLength(1);
    expect(await grantsOf()).toHaveLength(1);
  });

  it("does not restore auto-share grants when re-attaching a node that failed validation", async () => {
    await seedSdkApplication();
    const first = await declareGpuNode({
      ownerSub: "alice-id",
      resourceName: "rig-1a2b",
    });
    await db.delete(resourceGrants);
    await db
      .update(resources)
      .set({ status: "validation_failed" })
      .where(eq(resources.id, first.resourceId));
    const second = await declareGpuNode({
      ownerSub: "alice-id",
      resourceName: "rig-1a2b",
    });
    expect(second.created).toBe(false);
    expect(second.resourceId).toBe(first.resourceId);
    const [resource] = await db.select().from(resources);
    expect(resource?.status).toBe("validated");
    expect(await grantsOf()).toEqual([]);
  });

  it("rejects invalid node names and owners without a username", async () => {
    await seedSdkApplication();
    await expect(
      declareGpuNode({ ownerSub: "alice-id", resourceName: "Bad_Name" }),
    ).rejects.toThrow(/must match/);
    await expect(
      declareGpuNode({ ownerSub: "noname-id", resourceName: "rig-1a2b" }),
    ).rejects.toThrow(/[Uu]sername/);
  });

  it("does not share with an application that did not opt in", async () => {
    const [other] = await db
      .insert(applications)
      .values({
        name: "Other",
        slug: "other",
        resourceSharingEnabled: true,
        autoShareRelayModels: false,
      })
      .returning({ id: applications.id });
    await enableSchemeForApplication(other!.id, "gpu");
    await declareGpuNode({ ownerSub: "alice-id", resourceName: "rig-1a2b" });
    expect(await grantsOf()).toEqual([]);
  });

  it("keeps the node when a grant cannot be created", async () => {
    await seedSdkApplication();
    vi.mocked(createResourceGrant).mockRejectedValueOnce(
      new Error("connection reset"),
    );
    const declaration = await declareGpuNode({
      ownerSub: "alice-id",
      resourceName: "rig-1a2b",
    });
    expect(declaration.created).toBe(true);
    expect(await db.select().from(resources)).toHaveLength(1);
    expect(await grantsOf()).toEqual([]);
  });

  it("adopts the node a concurrent attach created", async () => {
    await seedSdkApplication();
    const declarations = await Promise.all([
      declareGpuNode({ ownerSub: "alice-id", resourceName: "rig-1a2b" }),
      declareGpuNode({ ownerSub: "alice-id", resourceName: "rig-1a2b" }),
    ]);
    const [first, second] = declarations;
    expect(first!.resourceId).toBe(second!.resourceId);
    expect(declarations.map((d) => d.created).sort()).toEqual([false, true]);
    expect(await db.select().from(resources)).toHaveLength(1);
  });

  it("refuses a URI already held outside the catalogue", async () => {
    const appId = await seedSdkApplication();
    const foreign = await createResource({
      applicationId: appId,
      scheme: "gpu",
      locator: "u-alice/rig-1a2b",
      displayName: "rig-1a2b",
      ownerType: "user",
      ownerId: "alice-id",
    });
    await markResourceValidated(foreign.id);
    await expect(
      declareGpuNode({ ownerSub: "alice-id", resourceName: "rig-1a2b" }),
    ).rejects.toMatchObject({ code: "RES_001" });
  });

  it("binds the locator to the owner's username", async () => {
    const appId = await seedSdkApplication();
    await expect(
      createResource({
        applicationId: appId,
        scheme: "gpu",
        locator: "u-bob/rig-1a2b",
        displayName: "rig-1a2b",
        ownerType: "user",
        ownerId: "alice-id",
      }),
    ).rejects.toMatchObject({ code: "RES_005" });
    await expect(
      createResource({
        applicationId: appId,
        scheme: "gpu",
        locator: "u-alice/rig-1a2b",
        displayName: "rig-1a2b",
        ownerType: "application",
        ownerId: appId,
      }),
    ).rejects.toMatchObject({ code: "RES_005" });
    expect(await db.select().from(resources)).toEqual([]);
  });
});

describe("GPU node authorization", () => {
  it("allows the owner and denies others before any grant exists", async () => {
    const appId = await seedSdkApplication();
    await declareGpuNode({ ownerSub: "alice-id", resourceName: "rig-1a2b" });
    const caller = { id: appId, slug: "gpu-app" };
    const resourceUri = "gpu://u-alice/rig-1a2b";

    const allowed = await authorize({
      subjectId: "alice-id",
      caller,
      resourceUri,
      audience: RELAY,
      permission: "read",
    });
    expect(allowed.decision).toBe("allow");

    const denied = await authorize({
      subjectId: "bob-id",
      caller,
      resourceUri,
      audience: RELAY,
      permission: "read",
    });
    expect(denied).toEqual({ decision: "deny", reason: "no_grant" });
  });

  it("allows an organization the owner shared the node with", async () => {
    const appId = await seedSdkApplication();
    await seedOrg("org-acme-id", "acme", ["alice-id", "bob-id"]);
    const { resourceId } = await declareGpuNode({
      ownerSub: "alice-id",
      resourceName: "rig-1a2b",
    });
    await createResourceGrant({
      resourceId,
      subjectType: "organization",
      subjectId: "org-acme-id",
      actorUserId: "alice-id",
      permission: "read",
    });
    const decision = await authorize({
      subjectId: "bob-id",
      caller: { id: appId, slug: "gpu-app" },
      resourceUri: "gpu://u-alice/rig-1a2b",
      audience: RELAY,
      permission: "read",
    });
    expect(decision.decision).toBe("allow");
  });

  it("denies an audience the SDK application is not allowed to reach", async () => {
    const appId = await seedSdkApplication();
    await declareGpuNode({ ownerSub: "alice-id", resourceName: "rig-1a2b" });
    const decision = await authorize({
      subjectId: "alice-id",
      caller: { id: appId, slug: "gpu-app" },
      resourceUri: "gpu://u-alice/rig-1a2b",
      audience: "https://unknown.example",
      permission: "read",
    });
    expect(decision).toEqual({ decision: "deny", reason: "invalid_audience" });
  });
});

describe("GPU usage attribution", () => {
  async function usageInput(requestId: string, providerSub?: string) {
    const [resource] = await db.select().from(resources);
    const [app] = await db
      .select({ id: applications.id })
      .from(applications)
      .where(eq(applications.slug, "gpu-app"));
    return {
      subjectId: "alice-id",
      caller: { id: app!.id, slug: "gpu-app" },
      resourceId: resource!.id,
      resourceUri: resource!.uri,
      requestId,
      occurredAt: new Date(),
      usageSource: "provider" as const,
      costUsd: "0.25",
      promptTokens: null,
      completionTokens: null,
      totalTokens: null,
      ...(providerSub !== undefined ? { providerSub } : {}),
    };
  }

  it("stores the provider of a GPU usage event and replays it idempotently", async () => {
    await seedSdkApplication();
    await declareGpuNode({ ownerSub: "alice-id", resourceName: "rig-1a2b" });
    const requestId = "a".repeat(64);
    const input = await usageInput(requestId, "alice-id");
    const first = await recordUsageEvent(input);
    expect(first.replayed).toBe(false);
    expect(first.record.providerUserId).toBe("alice-id");
    const replay = await recordUsageEvent(input);
    expect(replay.replayed).toBe(true);
  });

  it("refuses a provider who is not the resource owner", async () => {
    await seedSdkApplication();
    await declareGpuNode({ ownerSub: "alice-id", resourceName: "rig-1a2b" });
    await expect(
      recordUsageEvent(await usageInput("c".repeat(64), "bob-id")),
    ).rejects.toMatchObject({ code: "RES_024" });
  });

  it("rejects a provider attribution on a non-GPU resource", async () => {
    const [catalogue] = await db
      .select({ id: applications.id })
      .from(applications)
      .where(eq(applications.slug, CATALOGUE_SLUG));
    const [resource] = await db
      .insert(resources)
      .values({
        applicationId: catalogue!.id,
        scheme: "llm",
        locator: "catalogue/model",
        uri: "llm://catalogue/model",
        displayName: "model",
        ownerType: "application",
        ownerId: catalogue!.id,
        status: "validated",
      })
      .returning();
    await expect(
      recordUsageEvent({
        subjectId: "alice-id",
        caller: { id: catalogue!.id, slug: "gpu-app" },
        resourceId: resource!.id,
        resourceUri: resource!.uri,
        requestId: "b".repeat(64),
        occurredAt: new Date(),
        usageSource: "provider",
        costUsd: "0.25",
        promptTokens: null,
        completionTokens: null,
        totalTokens: null,
        providerSub: "alice-id",
      }),
    ).rejects.toThrow(/Provider attribution/);
  });
});
