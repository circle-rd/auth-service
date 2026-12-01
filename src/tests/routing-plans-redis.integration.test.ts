import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { GenericContainer, type StartedTestContainer } from "testcontainers";
import { closeRedisClient, getRedisClient, type RedisClient } from "../services/redis-client.js";
import { buildRoutingPlan } from "../services/routing-plans/plan.js";
import { RedisRoutingPlanStore } from "../services/routing-plans/store.js";

let container: StartedTestContainer;
let client: RedisClient;

const plan = buildRoutingPlan([
  {
    model: "u-a/x",
    mode: "chat",
    pricing: {
      free: true,
      inputPerToken: 0,
      outputPerToken: 0,
      source: "default-free",
      stale: false,
    },
    qualityTier: 2,
    speedTier: "fast",
  },
]);

beforeAll(async () => {
  container = await new GenericContainer("redis:7-alpine")
    .withExposedPorts(6379)
    .start();
  client = await getRedisClient(
    `redis://${container.getHost()}:${container.getMappedPort(6379)}`,
  );
});

afterAll(async () => {
  await closeRedisClient();
  await container.stop();
});

describe("RedisRoutingPlanStore", () => {
  it("round-trips a plan through Redis", async () => {
    const store = new RedisRoutingPlanStore(client);
    await store.set("plan:test", plan);
    await expect(store.get("plan:test")).resolves.toEqual(plan);
  });

  it("ignores a corrupt cached plan instead of trusting it", async () => {
    const store = new RedisRoutingPlanStore(client);
    await client.set("plan:corrupt", "{not json");
    await expect(store.get("plan:corrupt")).resolves.toBeNull();
  });

  it("returns null for a missing key", async () => {
    const store = new RedisRoutingPlanStore(client);
    await expect(store.get("plan:missing")).resolves.toBeNull();
  });
});
