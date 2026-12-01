import { z } from "zod";
import { config } from "../../config.js";
import { logger } from "../../logger.js";
import { getRedisClient, type RedisClient } from "../redis-client.js";
import { ROUTING_MODALITIES, type RoutingPlan } from "./plan.js";

export const ROUTING_PLAN_TTL_SECONDS = 24 * 60 * 60;
const MAX_MEMORY_PLANS = 5_000;

const planCandidateSchema = z.object({
  model: z.string(),
  quality: z.union([z.literal(1), z.literal(2), z.literal(3)]).nullable(),
  speed: z.enum(["fast", "medium", "slow"]),
  blendedPerToken: z.number().nonnegative(),
  score: z.number().nullable(),
});

const policySelectionSchema = z.object({
  target: z.string().nullable(),
  candidates: z.array(planCandidateSchema),
});

const modalityRecordSchema = z.record(
  z.enum(ROUTING_MODALITIES),
  policySelectionSchema,
);

const routingPlanSchema = z.object({
  schema: z.literal(1),
  policies: z.object({
    free: modalityRecordSchema,
    efficient: modalityRecordSchema,
    frontier: modalityRecordSchema,
  }),
});

export interface RoutingPlanStore {
  get(key: string): Promise<RoutingPlan | null>;
  set(key: string, plan: RoutingPlan): Promise<void>;
}

export class MemoryRoutingPlanStore implements RoutingPlanStore {
  readonly #entries = new Map<
    string,
    { plan: RoutingPlan; expiresAt: number }
  >();

  async get(key: string): Promise<RoutingPlan | null> {
    const entry = this.#entries.get(key);
    if (!entry) return null;
    if (entry.expiresAt <= Date.now()) {
      this.#entries.delete(key);
      return null;
    }
    return entry.plan;
  }

  async set(key: string, plan: RoutingPlan): Promise<void> {
    if (!this.#entries.has(key) && this.#entries.size >= MAX_MEMORY_PLANS) {
      const oldest = this.#entries.keys().next().value;
      if (oldest !== undefined) this.#entries.delete(oldest);
    }
    this.#entries.set(key, {
      plan,
      expiresAt: Date.now() + ROUTING_PLAN_TTL_SECONDS * 1000,
    });
  }
}

export class RedisRoutingPlanStore implements RoutingPlanStore {
  readonly #client: RedisClient;

  constructor(client: RedisClient) {
    this.#client = client;
  }

  async get(key: string): Promise<RoutingPlan | null> {
    const raw = await this.#client.get(key);
    if (raw === null) return null;
    try {
      return routingPlanSchema.parse(JSON.parse(raw));
    } catch (err) {
      logger.warn({ err: String(err) }, "[routing] cached plan is invalid");
      await this.#client.del(key).catch(() => {});
      return null;
    }
  }

  async set(key: string, plan: RoutingPlan): Promise<void> {
    await this.#client.set(
      key,
      JSON.stringify(plan),
      "EX",
      ROUTING_PLAN_TTL_SECONDS,
    );
  }
}

let memoryStore: MemoryRoutingPlanStore | null = null;

export async function defaultRoutingPlanStore(): Promise<RoutingPlanStore> {
  const url = config.redis.url;
  if (!url) {
    memoryStore ??= new MemoryRoutingPlanStore();
    return memoryStore;
  }
  return new RedisRoutingPlanStore(await getRedisClient(url));
}
