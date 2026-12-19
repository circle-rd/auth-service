import { beforeEach, describe, expect, it, vi } from "vitest";

const { mockSelect, state } = vi.hoisted(() => {
  const state = { rows: [] as unknown[], calls: 0 };
  const mockSelect = vi.fn(() => {
    const promise = Promise.resolve(state.rows);
    state.calls += 1;
    const chain: Record<string, unknown> = {
      from: () => chain,
      leftJoin: () => chain,
      where: () => chain,
      limit: () => promise,
      then: promise.then.bind(promise),
      catch: promise.catch.bind(promise),
      finally: promise.finally.bind(promise),
    };
    return chain;
  });
  return { mockSelect, state };
});

vi.mock("../db/index.js", () => ({ db: { select: mockSelect } }));

const {
  loadApplicationForClient,
  loadApplicationForClientMetadata,
  resolveApplicationForClient,
} = await import("./client-application.js");

const linkedApp = { id: "app-1", slug: "gpu-app" };
const slugApp = { id: "app-2", slug: "client-1" };

beforeEach(() => {
  mockSelect.mockClear();
  state.rows = [];
  state.calls = 0;
});

describe("loadApplicationForClient", () => {
  it("resolves a linked client to its application in one query", async () => {
    state.rows = [
      { metadata: { applicationId: "app-1" }, application: linkedApp },
    ];

    await expect(loadApplicationForClient("gpu-relay-sdk")).resolves.toBe(
      linkedApp,
    );
    expect(mockSelect).toHaveBeenCalledTimes(1);
  });

  it("prefers the linked application over an application with the client id as slug", async () => {
    state.rows = [
      { metadata: { applicationId: "app-1" }, application: linkedApp },
      { metadata: { applicationId: "app-1" }, application: slugApp },
    ];

    await expect(loadApplicationForClient("client-1")).resolves.toBe(linkedApp);
    expect(mockSelect).toHaveBeenCalledTimes(1);
  });

  it.each([null, "", 42, true, { nested: true }])(
    "fails closed when applicationId is present but unusable (%j)",
    async (applicationId) => {
      state.rows = [{ metadata: { applicationId }, application: slugApp }];

      await expect(loadApplicationForClient("client-1")).resolves.toBeNull();
      expect(mockSelect).toHaveBeenCalledTimes(1);
    },
  );

  it("fails closed when the linked application does not exist", async () => {
    state.rows = [
      { metadata: { applicationId: "missing-app" }, application: slugApp },
    ];

    await expect(loadApplicationForClient("client-1")).resolves.toBeNull();
    expect(mockSelect).toHaveBeenCalledTimes(1);
  });

  it("falls back to the slug when the applicationId key is absent", async () => {
    state.rows = [{ metadata: { clientId: "client-1" }, application: slugApp }];

    await expect(loadApplicationForClient("client-1")).resolves.toBe(slugApp);
    expect(mockSelect).toHaveBeenCalledTimes(1);
  });

  it("falls back to the slug when metadata is null", async () => {
    state.rows = [{ metadata: null, application: slugApp }];

    await expect(loadApplicationForClient("client-1")).resolves.toBe(slugApp);
  });

  it("returns null for an unknown client without a matching slug", async () => {
    state.rows = [];

    await expect(loadApplicationForClient("unknown")).resolves.toBeNull();
    expect(mockSelect).toHaveBeenCalledTimes(2);
  });
});

describe("resolveApplicationForClient", () => {
  it("resolves a valid link to the matching application", async () => {
    state.rows = [
      { metadata: { applicationId: "app-1" }, application: linkedApp },
      { metadata: { applicationId: "app-1" }, application: slugApp },
    ];

    await expect(resolveApplicationForClient("client-1")).resolves.toEqual({
      kind: "resolved",
      application: linkedApp,
    });
  });

  it("rejects a broken link even when an application shares the client id slug", async () => {
    state.rows = [{ metadata: { applicationId: "" }, application: slugApp }];

    await expect(resolveApplicationForClient("client-1")).resolves.toEqual({
      kind: "rejected",
    });
  });

  it("rejects a dangling link", async () => {
    state.rows = [
      { metadata: { applicationId: "missing-app" }, application: slugApp },
    ];

    await expect(resolveApplicationForClient("client-1")).resolves.toEqual({
      kind: "rejected",
    });
  });

  it("resolves an unlinked legacy client by slug", async () => {
    state.rows = [{ metadata: {}, application: slugApp }];

    await expect(resolveApplicationForClient("client-1")).resolves.toEqual({
      kind: "resolved",
      application: slugApp,
    });
  });

  it("reports an unlinked client with no matching application", async () => {
    state.rows = [{ metadata: {}, application: null }];

    await expect(resolveApplicationForClient("client-1")).resolves.toEqual({
      kind: "unlinked",
    });
  });

  it("reports an unknown client as unlinked", async () => {
    state.rows = [];

    await expect(resolveApplicationForClient("unknown")).resolves.toEqual({
      kind: "unlinked",
    });
  });
});

describe("loadApplicationForClientMetadata", () => {
  it("resolves the linked application from already loaded client metadata", async () => {
    state.rows = [{ application: linkedApp }];

    await expect(
      loadApplicationForClientMetadata("gpu-relay-sdk", {
        applicationId: "app-1",
      }),
    ).resolves.toBe(linkedApp);
    expect(mockSelect).toHaveBeenCalledTimes(1);
  });

  it("falls back to the slug when the link key is absent", async () => {
    state.rows = [{ application: slugApp }];

    await expect(
      loadApplicationForClientMetadata("client-1", { clientId: "client-1" }),
    ).resolves.toBe(slugApp);
  });

  it("fails closed on an unusable link without querying the database", async () => {
    state.rows = [{ application: slugApp }];

    await expect(
      loadApplicationForClientMetadata("client-1", { applicationId: null }),
    ).resolves.toBeNull();
    expect(mockSelect).not.toHaveBeenCalled();
  });
});
