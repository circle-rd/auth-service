import { eq } from "drizzle-orm";
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.hoisted(() => {
  process.env.RESOURCE_SCHEMES_ENABLED = "llm,agent,mcp,ssh,gpu";
  process.env.GPU_RELAY_URL = "https://relay.example";
  process.env.OAUTH_DEVICE_GRANT_ENABLED = "true";
  process.env.RESOURCE_SHARING_ENABLED = "true";
  process.env.REVERSE_AGENT_RESOURCE = "https://relay.example";
});

import { db } from "../db/index.js";
import { member, organization, user as userTable } from "../db/auth-schema.js";
import { resourceGrants, resources } from "../db/resource-schema.js";
import { applications, userApplications } from "../db/schema.js";
import {
  declareGpuPools,
  findGpuTeam,
  isTeamMemberOfPool,
} from "../services/resources/gpu-pools.js";
import {
  CATALOGUE_SLUG,
  ensureCatalogueApplication,
} from "../services/resources/catalogue-app.js";
import { authorize } from "../services/resources/policy.js";
import {
  enableSchemeForApplication,
  syncBuiltinSchemes,
} from "../services/resources/scheme-service.js";
import { recordUsageEvent } from "../services/resources/usage.js";
import { cleanDb } from "./helpers/db.js";

const RELAY = "https://relay.example";

async function seedUser(id: string): Promise<void> {
  await db.insert(userTable).values({
    id,
    name: id,
    email: `${id}@example.com`,
    emailVerified: true,
    role: "user",
    createdAt: new Date(),
    updatedAt: new Date(),
  });
}

async function seedTeam(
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
      name: "raiversed",
      slug: "raiversed",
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
  await seedUser("alice-id");
  await seedUser("bob-id");
  await seedTeam("team-a-id", "team-a", ["alice-id"]);
  await seedTeam("team-b-id", "team-b", []);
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

describe("GPU pool declaration", () => {
  it("declares a validated pool owned by the catalogue and shares it with the team", async () => {
    await seedSdkApplication();
    const pools = await declareGpuPools(["team-a"]);
    expect(pools).toHaveLength(1);
    expect(pools[0]?.uri).toBe("gpu://team-a");
    const [catalogue] = await db
      .select({ id: applications.id })
      .from(applications)
      .where(eq(applications.slug, CATALOGUE_SLUG));
    const [resource] = await db.select().from(resources);
    expect(resource).toMatchObject({
      uri: "gpu://team-a",
      scheme: "gpu",
      ownerType: "application",
      ownerId: catalogue!.id,
      applicationId: catalogue!.id,
      status: "validated",
    });
    expect(await grantsOf()).toEqual([
      {
        subjectType: "application",
        subjectId: "raiversed",
        permission: "read",
        createdBy: "system:gpu-pools",
      },
      {
        subjectType: "organization",
        subjectId: "team-a-id",
        permission: "read",
        createdBy: "system:gpu-pools",
      },
    ]);
  });

  it("is idempotent", async () => {
    await seedSdkApplication();
    await declareGpuPools(["team-a"]);
    await declareGpuPools(["team-a"]);
    expect(await db.select().from(resources)).toHaveLength(1);
    expect(await grantsOf()).toHaveLength(2);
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
    await declareGpuPools(["team-a"]);
    const shared = await grantsOf();
    expect(shared.map((grant) => grant.subjectId)).toEqual(["team-a-id"]);
  });

  it("refuses an organization that is not a team", async () => {
    await db.insert(organization).values({
      id: "company-id",
      name: "Company",
      slug: "company",
      team: false,
      createdAt: new Date(),
    });
    await expect(declareGpuPools(["company"])).rejects.toThrow(/not found/);
    await expect(declareGpuPools(["missing"])).rejects.toThrow(/not found/);
  });
});

describe("GPU pool membership", () => {
  it("admits a member and refuses everyone else", async () => {
    expect(await isTeamMemberOfPool("alice-id", "team-a")).toBe(true);
    expect(await isTeamMemberOfPool("bob-id", "team-a")).toBe(false);
    expect(await isTeamMemberOfPool("alice-id", "missing")).toBe(false);
  });
});

describe("GPU pool authorization", () => {
  it("allows a member and denies a non-member", async () => {
    const appId = await seedSdkApplication();
    await declareGpuPools(["team-a"]);
    const caller = { id: appId, slug: "raiversed" };
    const resourceUri = "gpu://team-a";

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

  it("denies an audience the SDK application is not allowed to reach", async () => {
    const appId = await seedSdkApplication();
    await declareGpuPools(["team-a"]);
    const decision = await authorize({
      subjectId: "alice-id",
      caller: { id: appId, slug: "raiversed" },
      resourceUri: "gpu://team-a",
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
      .where(eq(applications.slug, "raiversed"));
    return {
      subjectId: "alice-id",
      caller: { id: app!.id, slug: "raiversed" },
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

  it("stores the provider of a pooled usage event and replays it idempotently", async () => {
    await seedSdkApplication();
    await declareGpuPools(["team-a"]);
    const requestId = "a".repeat(64);
    const input = await usageInput(requestId, "alice-id");
    const first = await recordUsageEvent(input);
    expect(first.replayed).toBe(false);
    expect(first.record.providerUserId).toBe("alice-id");
    const replay = await recordUsageEvent(input);
    expect(replay.replayed).toBe(true);
  });

  it("refuses a provider who does not belong to the pool team", async () => {
    await seedSdkApplication();
    await declareGpuPools(["team-a"]);
    await expect(
      recordUsageEvent(await usageInput("c".repeat(64), "bob-id")),
    ).rejects.toThrow(/member of this team/);
  });

  it("rejects a provider attribution on a non-pooled resource", async () => {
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
        caller: { id: catalogue!.id, slug: "raiversed" },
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

describe("GPU attach failures", () => {
  it("refuses an unknown team and a non-member owner", async () => {
    await seedSdkApplication();
    expect(await findGpuTeam("missing")).toBeNull();
    expect(await isTeamMemberOfPool("alice-id", "team-b")).toBe(false);
    expect(await isTeamMemberOfPool("bob-id", "team-a")).toBe(false);
  });
});
