import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import { and, eq } from "drizzle-orm";
import { auth } from "../auth.js";
import { config } from "../config.js";
import { db } from "../db/index.js";
import { applications, appDelegations, userApplications } from "../db/schema.js";
import { resourceGrants, resources } from "../db/resource-schema.js";
import { member, organization, user as userTable } from "../db/auth-schema.js";
import {
  enableSchemeForApplication,
  syncBuiltinSchemes,
} from "../services/resources/scheme-service.js";
import { cleanDb } from "./helpers/db.js";
import { makeUserSession } from "./helpers/auth.js";
import { makeAuthServer, type AuthServerHandle } from "./helpers/server.js";

let handle: AuthServerHandle;
let appId: string;
let resourceId: string;
let sharedResourceId: string;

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

beforeAll(async () => {
  handle = await makeAuthServer();
});

afterAll(async () => {
  await handle.cleanup();
});

beforeEach(async () => {
  await cleanDb();
  vi.restoreAllMocks();
  await syncBuiltinSchemes();
  const [app] = await db
    .insert(applications)
    .values({
      name: "Grant app",
      slug: "grant-app",
      isActive: true,
      resourceSharingEnabled: true,
    })
    .returning();
  if (!app) throw new Error("application seed failed");
  appId = app.id;
  await enableSchemeForApplication(appId, "llm");
  await seedUser("owner");
  await seedUser("grant-manager");
  await seedUser("resource-manager");
  await db.insert(userApplications).values([
    { userId: "owner", applicationId: appId, isActive: true },
    { userId: "grant-manager", applicationId: appId, isActive: true },
  ]);
  await db.insert(appDelegations).values([
    {
      userId: "grant-manager",
      applicationId: appId,
      permission: "grants:manage",
      status: "active",
    },
    {
      userId: "resource-manager",
      applicationId: appId,
      permission: "resources:manage",
      status: "active",
    },
  ]);
  const [resource] = await db
    .insert(resources)
    .values({
      applicationId: appId,
      scheme: "llm",
      locator: "demo/model",
      uri: "llm://grant-app/demo/model",
      displayName: "Demo model",
      ownerType: "user",
      ownerId: "owner",
      status: "validated",
    })
    .returning();
  if (!resource) throw new Error("resource seed failed");
  resourceId = resource.id;
  const [shared] = await db
    .insert(resources)
    .values({
      applicationId: appId,
      scheme: "llm",
      locator: "grant-app/shared",
      uri: "llm://grant-app/shared",
      displayName: "Shared model",
      ownerType: "application",
      ownerId: appId,
      status: "validated",
    })
    .returning();
  if (!shared) throw new Error("resource seed failed");
  sharedResourceId = shared.id;
});

function asUser(id: string): void {
  vi.spyOn(auth.api, "getSession").mockResolvedValue(
    makeUserSession(id) as unknown as Awaited<
      ReturnType<typeof auth.api.getSession>
    >,
  );
}

async function getGrants(id: string = resourceId): Promise<number> {
  const res = await handle.app.inject({
    method: "GET",
    url: `/api/user/resources/${id}/grants`,
  });
  return res.statusCode;
}

describe("resource grant administration over HTTP", () => {
  it("leaves a personal resource's grants to its owner alone", async () => {
    asUser("owner");
    expect(await getGrants()).toBe(200);

    asUser("grant-manager");
    expect(await getGrants()).toBe(404);

    asUser("resource-manager");
    expect(await getGrants()).toBe(404);
  });

  it("allows a grants:manage delegate on an application-owned resource, and denies resources:manage only", async () => {
    asUser("grant-manager");
    expect(await getGrants(sharedResourceId)).toBe(200);

    asUser("owner");
    expect(await getGrants(sharedResourceId)).toBe(404);

    asUser("resource-manager");
    // Grant administration is concealed from resource managers as a 404.
    expect(await getGrants(sharedResourceId)).toBe(404);
  });

  it("lets a recipient add an accessible model to a team", async () => {
    const now = new Date();
    await db.insert(organization).values({
      id: "team-1",
      name: "Team 1",
      slug: "team-1",
      team: true,
      createdAt: now,
    });
    await db.insert(member).values({
      id: "member-1",
      organizationId: "team-1",
      userId: "owner",
      role: "member",
      createdAt: now,
    });
    await db.insert(resourceGrants).values({
      resourceId: sharedResourceId,
      subjectType: "everyone",
      subjectId: null,
      permission: "read",
      createdBy: "owner",
    });
    asUser("owner");
    const res = await handle.app.inject({
      method: "POST",
      url: `/api/user/resources/${sharedResourceId}/grants`,
      payload: {
        subjectType: "organization",
        subjectId: "team-1",
        permission: "read",
      },
    });
    expect(res.statusCode).toBe(201);
    expect(res.json().grant).toMatchObject({
      resourceId: sharedResourceId,
      subjectType: "organization",
      subjectId: "team-1",
      permission: "read",
    });
  });

  it("lets a team member see a shared model without the resource application membership", async () => {
    await seedUser("teammate");
    const now = new Date();
    await db.insert(organization).values({
      id: "team-2",
      name: "Team 2",
      slug: "team-2",
      team: true,
      createdAt: now,
    });
    await db.insert(member).values([
      {
        id: "member-owner",
        organizationId: "team-2",
        userId: "owner",
        role: "member",
        createdAt: now,
      },
      {
        id: "member-teammate",
        organizationId: "team-2",
        userId: "teammate",
        role: "member",
        createdAt: now,
      },
    ]);
    await db.insert(resourceGrants).values({
      resourceId: sharedResourceId,
      subjectType: "user",
      subjectId: "owner",
      permission: "read",
      createdBy: "owner",
    });
    asUser("owner");
    const share = await handle.app.inject({
      method: "POST",
      url: `/api/user/resources/${sharedResourceId}/grants`,
      payload: {
        subjectType: "organization",
        subjectId: "team-2",
        permission: "read",
      },
    });
    expect(share.statusCode).toBe(201);

    asUser("teammate");
    const listing = await handle.app.inject({
      method: "GET",
      url: "/api/user/accessible-resources?scheme=llm",
    });
    expect(listing.statusCode).toBe(200);
    const body = listing.json() as {
      resources: Array<{ resourceId: string; grantSubjectType?: string }>;
    };
    expect(body.resources).toContainEqual(
      expect.objectContaining({
        resourceId: sharedResourceId,
        grantSubjectType: "organization",
      }),
    );
  });

  it("does not let a team grant bypass an owner's application membership", async () => {
    const now = new Date();
    await db
      .update(userApplications)
      .set({ isActive: false })
      .where(
        and(
          eq(userApplications.userId, "owner"),
          eq(userApplications.applicationId, appId),
        ),
      );
    await db.insert(organization).values({
      id: "team-3",
      name: "Team 3",
      slug: "team-3",
      team: true,
      createdAt: now,
    });
    await db.insert(member).values({
      id: "member-owner-3",
      organizationId: "team-3",
      userId: "owner",
      role: "member",
      createdAt: now,
    });
    await db.insert(resourceGrants).values({
      resourceId,
      subjectType: "organization",
      subjectId: "team-3",
      permission: "read",
      createdBy: "owner",
    });
    asUser("owner");
    const listing = await handle.app.inject({
      method: "GET",
      url: "/api/user/accessible-resources?scheme=llm",
    });
    expect(listing.statusCode).toBe(200);
    const body = listing.json() as {
      resources: Array<{ resourceId: string }>;
    };
    expect(body.resources.map((resource) => resource.resourceId)).not.toContain(
      resourceId,
    );
  });

  it("keeps accessible team shares read-only and team-only", async () => {
    const now = new Date();
    await db.insert(organization).values([
      {
        id: "company-1",
        name: "Company 1",
        slug: "company-1",
        team: false,
        createdAt: now,
      },
    ]);
    await db.insert(member).values([
      {
        id: "member-company",
        organizationId: "company-1",
        userId: "owner",
        role: "member",
        createdAt: now,
      },
    ]);
    await db.insert(resourceGrants).values({
      resourceId: sharedResourceId,
      subjectType: "everyone",
      subjectId: null,
      permission: "read",
      createdBy: "owner",
    });
    asUser("owner");

    const write = await handle.app.inject({
      method: "POST",
      url: `/api/user/resources/${sharedResourceId}/grants`,
      payload: {
        subjectType: "organization",
        subjectId: "company-1",
        permission: "write",
      },
    });
    expect(write.statusCode).toBe(404);

    const company = await handle.app.inject({
      method: "POST",
      url: `/api/user/resources/${sharedResourceId}/grants`,
      payload: {
        subjectType: "organization",
        subjectId: "company-1",
        permission: "read",
      },
    });
    expect(company.statusCode).toBe(404);

    const outsider = await handle.app.inject({
      method: "POST",
      url: `/api/user/resources/${sharedResourceId}/grants`,
      payload: {
        subjectType: "organization",
        subjectId: "team-missing",
        permission: "read",
      },
    });
    expect(outsider.statusCode).toBe(404);
  });

  it("returns the deployment's enabled schemes with the catalogue", async () => {
    asUser("owner");
    const res = await handle.app.inject({
      method: "GET",
      url: "/api/user/resource-catalogue",
    });
    expect(res.statusCode).toBe(200);
    expect(res.json().enabledSchemes).toEqual(config.resources.enabledSchemes);
  });
});
