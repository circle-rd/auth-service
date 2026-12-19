import { beforeEach, describe, expect, it, vi } from "vitest";
import { organization } from "../db/auth-schema.js";

const {
  mockTransaction,
  mockOuterSelect,
  mockOuterInsert,
  mockTxSelect,
  mockTxInsert,
  state,
} = vi.hoisted(() => {
  type Chain = {
    from: (table: unknown) => Chain;
    innerJoin: () => Chain;
    where: () => Chain;
    limit: () => Chain;
    for: (strength: string, options?: { of?: unknown[] }) => Promise<unknown[]>;
    then: Promise<unknown[]>["then"];
  };
  const state = {
    selects: [] as unknown[][],
    selectIndex: 0,
    locked: [] as { table: unknown; strength: string }[],
    insertValues: [] as unknown[],
    insertRows: [] as unknown[],
  };
  const mockTxSelect = vi.fn(() => {
    const rows = state.selects[state.selectIndex] ?? [];
    state.selectIndex += 1;
    const promise = Promise.resolve(rows);
    let table: unknown;
    const chain: Chain = {
      from: (next: unknown) => {
        table = next;
        return chain;
      },
      innerJoin: () => chain,
      where: () => chain,
      limit: () => chain,
      for: (strength: string, options?: { of?: unknown[] }) => {
        for (const lockedTable of options?.of ?? [table]) {
          state.locked.push({ table: lockedTable, strength });
        }
        return promise;
      },
      then: promise.then.bind(promise),
    };
    return chain;
  });
  const mockTxInsert = vi.fn(() => {
    const chain: Record<string, unknown> = {
      values: (values: unknown) => {
        state.insertValues.push(values);
        return chain;
      },
      onConflictDoNothing: () => chain,
      returning: () => Promise.resolve(state.insertRows),
    };
    return chain;
  });
  const mockTransaction = vi.fn(async (fn: (tx: unknown) => Promise<unknown>) =>
    fn({ select: mockTxSelect, insert: mockTxInsert }),
  );
  return {
    mockTransaction,
    mockOuterSelect: vi.fn(),
    mockOuterInsert: vi.fn(),
    mockTxSelect,
    mockTxInsert,
    state,
  };
});

vi.mock("../db/index.js", () => ({
  db: {
    transaction: mockTransaction,
    select: mockOuterSelect,
    insert: mockOuterInsert,
  },
}));

const { deriveTeamSlug, joinTeam } = await import("./teams.js");

const target = {
  id: "team-1",
  name: "Acme",
  slug: "acme-abc123",
  logo: null,
  public: true,
  createdAt: new Date("2026-12-01T10:00:00Z"),
};

beforeEach(() => {
  vi.clearAllMocks();
  state.selects = [];
  state.selectIndex = 0;
  state.locked = [];
  state.insertValues = [];
  state.insertRows = [];
});

describe("deriveTeamSlug", () => {
  it("normalises accents, case and punctuation, then adds a random suffix", () => {
    expect(deriveTeamSlug("\u00c9quipe  R&D !")).toMatch(
      /^equipe-r-d-[0-9a-f]{6}$/,
    );
  });

  it("keeps the slug within 50 characters without a doubled or trailing hyphen", () => {
    const slug = deriveTeamSlug(`${"a".repeat(41)} bbb`);
    expect(slug.length).toBeLessThanOrEqual(50);
    expect(slug).not.toContain("--");
    expect(slug).toMatch(/^a+-[0-9a-f]{6}$/);
  });

  it("gives two teams with the same name different slugs", () => {
    expect(deriveTeamSlug("Same")).not.toBe(deriveTeamSlug("Same"));
  });

  it("refuses a name that yields no usable character with ORG_003", () => {
    let caught: unknown;
    try {
      deriveTeamSlug("\u4e2d\u6587 ---");
    } catch (err) {
      caught = err;
    }
    expect(caught).toMatchObject({ code: "ORG_003", statusCode: 400 });
  });
});

describe("joinTeam", () => {
  it("locks the team, checks the ban and inserts the member in one transaction", async () => {
    state.selects = [[target], []];
    state.insertRows = [{ id: "member-1" }];

    const joined = await joinTeam("user-1", "invite-token");

    expect(mockTransaction).toHaveBeenCalledTimes(1);
    expect(mockOuterSelect).not.toHaveBeenCalled();
    expect(mockOuterInsert).not.toHaveBeenCalled();
    expect(state.locked).toHaveLength(1);
    expect(state.locked[0]?.table).toBe(organization);
    expect(state.locked[0]?.strength).toBe("update");
    expect(state.insertValues).toEqual([
      expect.objectContaining({
        organizationId: "team-1",
        userId: "user-1",
        role: "member",
      }),
    ]);
    expect(joined).toEqual({ ...target, role: "member", team: true });
  });

  it("refuses a banned user inside the transaction without inserting", async () => {
    state.selects = [[target], [{ userId: "user-1" }]];

    await expect(joinTeam("user-1", "invite-token")).rejects.toMatchObject({
      code: "ORG_018",
    });
    expect(mockTxInsert).not.toHaveBeenCalled();
  });

  it("rejects an unknown invitation token before locking or inserting", async () => {
    state.selects = [[]];

    await expect(joinTeam("user-1", "bad-token")).rejects.toMatchObject({
      code: "ORG_014",
    });
    expect(mockTxSelect).toHaveBeenCalledTimes(1);
    expect(mockTxInsert).not.toHaveBeenCalled();
  });
});
