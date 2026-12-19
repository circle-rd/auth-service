import { beforeEach, describe, expect, it, vi } from "vitest";

const {
  state,
  db,
  createResource,
  findCatalogueApplicationId,
  insertResourceGrant,
  isSchemeEnabledForApplication,
  linkResourceToGatewayObject,
  loadSharingApplicationBySlug,
  markResourceValidated,
} = vi.hoisted(() => {
  const state = {
    existing: [] as Array<{ id: string; uri: string; status: string }>,
    grants: [] as Array<{ id: string }>,
    inserted: [] as Array<{
      resourceId: string;
      subjectType: string;
      subjectId: string | null;
      createdBy: string;
      permission: string;
    }>,
    listedUpdates: [] as Array<Record<string, unknown>>,
  };
  const db = {
    select: (fields: Record<string, unknown>) => ({
      from: () => ({
        where: () => {
          if ("uri" in fields) return Promise.resolve(state.existing);
          const query = Promise.resolve(state.grants) as Promise<
            Array<{ id: string }>
          > & { limit: () => Promise<Array<{ id: string }>> };
          query.limit = () => Promise.resolve(state.grants);
          return query;
        },
      }),
    }),
    update: () => ({
      set: (values: Record<string, unknown>) => ({
        where: () => {
          state.listedUpdates.push(values);
          return Promise.resolve([]);
        },
      }),
    }),
  };
  return {
    state,
    db,
    createResource: vi.fn(),
    findCatalogueApplicationId: vi.fn(),
    insertResourceGrant: vi.fn(),
    isSchemeEnabledForApplication: vi.fn(),
    linkResourceToGatewayObject: vi.fn(),
    loadSharingApplicationBySlug: vi.fn(),
    markResourceValidated: vi.fn(),
  };
});

vi.mock("../../db/index.js", () => ({ db }));

vi.mock("../../logger.js", () => ({
  logger: { warn: vi.fn(), info: vi.fn(), error: vi.fn() },
}));

vi.mock("../gateway-inventory.js", () => ({
  linkResourceToGatewayObject,
}));

vi.mock("./catalogue-app.js", () => ({
  CATALOGUE_SLUG: "catalogue",
  findCatalogueApplicationId,
}));

vi.mock("./application-scope.js", () => ({
  loadSharingApplicationBySlug,
}));

vi.mock("./scheme-service.js", () => ({
  isSchemeEnabledForApplication,
}));

vi.mock("./grants.js", () => ({
  insertResourceGrant,
}));

vi.mock("./registry.js", () => ({
  createResource,
  markResourceValidated,
}));

import {
  CATALOGUE_SYNC_ACTOR,
  syncCatalogueResources,
} from "./catalogue-sync.js";

beforeEach(() => {
  state.existing = [];
  state.grants = [];
  state.inserted = [];
  state.listedUpdates = [];
  findCatalogueApplicationId.mockResolvedValue("catalogue-id");
  isSchemeEnabledForApplication.mockResolvedValue(true);
  loadSharingApplicationBySlug.mockImplementation(async (slug: string) =>
    slug === "raiversed" ? { id: "raiversed-id", slug } : null,
  );
  createResource.mockResolvedValue({
    id: "created-id",
    scheme: "llm",
    locator: "catalogue/openai/gpt",
  });
  linkResourceToGatewayObject.mockResolvedValue(true);
  markResourceValidated.mockResolvedValue(undefined);
  insertResourceGrant.mockImplementation(
    async (input: {
      resourceId: string;
      subjectType: string;
      subjectId: string | null;
      createdBy: string;
      permission: string;
    }) => {
      state.inserted.push(input);
      return { id: "grant-id" };
    },
  );
});

describe("syncCatalogueResources share targets", () => {
  it("rejects the catalogue application itself before any write", async () => {
    await expect(
      syncCatalogueResources(["openai/gpt"], {
        apply: true,
        listed: true,
        shares: ["catalogue"],
      }),
    ).rejects.toThrow(/catalogue application cannot be a share target/);
    expect(createResource).not.toHaveBeenCalled();
    expect(state.inserted).toEqual([]);
    expect(state.listedUpdates).toEqual([]);
  });

  it("rejects a share target without the llm scheme before any write", async () => {
    isSchemeEnabledForApplication.mockImplementation(
      async (applicationId: string) => applicationId === "catalogue-id",
    );
    await expect(
      syncCatalogueResources(["openai/gpt"], {
        apply: true,
        listed: true,
        shares: ["raiversed"],
      }),
    ).rejects.toThrow(
      /llm scheme is not enabled for share target\(s\): raiversed/,
    );
    expect(createResource).not.toHaveBeenCalled();
    expect(state.inserted).toEqual([]);
    expect(state.listedUpdates).toEqual([]);
  });
});

describe("syncCatalogueResources existing resources", () => {
  it("marks a validated resource listed and grants only the shared applications", async () => {
    state.existing = [
      {
        id: "res-1",
        uri: "llm://catalogue/openai/gpt",
        status: "validated",
      },
    ];
    const report = await syncCatalogueResources(["openai/gpt"], {
      apply: true,
      listed: true,
      shares: ["raiversed"],
    });
    expect(report.present).toEqual(["openai/gpt"]);
    expect(report.grantsAdded).toBe(1);
    expect(state.listedUpdates).toEqual([
      expect.objectContaining({ listed: true }),
    ]);
    expect(state.inserted).toEqual([
      {
        resourceId: "res-1",
        subjectType: "application",
        subjectId: "raiversed",
        createdBy: CATALOGUE_SYNC_ACTOR,
        permission: "read",
      },
    ]);
  });

  it("leaves existing listed state alone while grants already exist", async () => {
    state.existing = [
      {
        id: "res-1",
        uri: "llm://catalogue/openai/gpt",
        status: "validated",
      },
    ];
    state.grants = [{ id: "grant-1" }];
    const report = await syncCatalogueResources(["openai/gpt"], {
      apply: true,
      listed: false,
      shares: ["raiversed"],
    });
    expect(report.grantsAdded).toBe(0);
    expect(state.inserted).toEqual([]);
    expect(state.listedUpdates).toEqual([]);
  });
});
