import { and, eq, isNull } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

vi.hoisted(() => {
  process.env.GATEWAY_ROUTER_MODELS =
    "raiversed/free,raiversed/efficient,raiversed/frontier";
  process.env.GATEWAY_ROUTER_APPLICATION_SLUG = "raiversed";
});

import { db } from "../db/index.js";
import { resourceGrants, resources } from "../db/resource-schema.js";
import { applications } from "../db/schema.js";
import { ensureRouterResources } from "../services/resources/router-resources.js";
import {
  enableSchemeForApplication,
  syncBuiltinSchemes,
} from "../services/resources/scheme-service.js";
import { cleanDb } from "./helpers/db.js";
import { makeAuthServer, type AuthServerHandle } from "./helpers/server.js";

let handle: AuthServerHandle;
let appId: string;

async function seedRouterApplication(): Promise<void> {
  await syncBuiltinSchemes();
  const [app] = await db
    .insert(applications)
    .values({
      name: "Router App",
      slug: "raiversed",
      resourceSharingEnabled: true,
    })
    .returning();
  if (!app) throw new Error("application seed failed");
  appId = app.id;
  await enableSchemeForApplication(appId, "llm");
}

beforeAll(async () => {
  handle = await makeAuthServer();
});

afterAll(async () => {
  await handle.cleanup();
});

beforeEach(async () => {
  await cleanDb();
  await seedRouterApplication();
});

describe("router resources", () => {
  it("declares the configured routers as validated llm resources with an everyone read grant", async () => {
    await ensureRouterResources();

    const rows = await db.select().from(resources).orderBy(resources.locator);
    expect(rows.map((row) => row.uri)).toEqual([
      "llm://raiversed/efficient",
      "llm://raiversed/free",
      "llm://raiversed/frontier",
    ]);
    for (const row of rows) {
      expect(row.applicationId).toBe(appId);
      expect(row.status).toBe("validated");
      const [grant] = await db
        .select()
        .from(resourceGrants)
        .where(
          and(
            eq(resourceGrants.resourceId, row.id),
            eq(resourceGrants.subjectType, "everyone"),
            isNull(resourceGrants.subjectId),
          ),
        );
      expect(grant?.permission).toBe("read");
    }
  });

  it("is idempotent and does not undo a revoked grant", async () => {
    await ensureRouterResources();
    const [free] = await db
      .select()
      .from(resources)
      .where(eq(resources.uri, "llm://raiversed/free"));
    if (!free) throw new Error("router resource missing");
    await db
      .update(resourceGrants)
      .set({ revokedAt: new Date() })
      .where(eq(resourceGrants.resourceId, free.id));

    await ensureRouterResources();

    const allResources = await db.select().from(resources);
    expect(allResources).toHaveLength(3);
    const grants = await db
      .select()
      .from(resourceGrants)
      .where(eq(resourceGrants.resourceId, free.id));
    expect(grants).toHaveLength(1);
    expect(grants[0]?.revokedAt).not.toBeNull();
  });

  it("creates nothing when the configured application is absent", async () => {
    await cleanDb();
    await ensureRouterResources();
    expect(await db.select().from(resources)).toHaveLength(0);
  });
});
