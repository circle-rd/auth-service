import { randomUUID } from "node:crypto";
import { beforeEach, describe, expect, it } from "vitest";
import { user } from "../db/auth-schema.js";
import { db } from "../db/index.js";
import { gatewayObjects } from "../db/gateway-schema.js";
import { resourceUsageRecords } from "../db/resource-schema.js";
import { getUserGatewayUsage } from "../services/resources/monitoring.js";
import { cleanDb } from "./helpers/db.js";

beforeEach(async () => {
  await cleanDb();
});

describe("gateway usage cost split", () => {
  it("prices prompt and completion tokens from the mirrored tariff", async () => {
    await db.insert(user).values({
      id: "consumer",
      name: "Consumer",
      email: "consumer@example.com",
      emailVerified: true,
      role: "user",
      createdAt: new Date(),
      updatedAt: new Date(),
    });
    await db.insert(gatewayObjects).values({
      kind: "model",
      litellmId: "model-1",
      objectName: "u-ada/model",
      displayName: "u-ada/model",
      metadata: {
        pricing: {
          free: false,
          inputPerToken: 0.000001,
          outputPerToken: 0.000002,
          source: "litellm",
          stale: false,
        },
      },
    });
    await db.insert(resourceUsageRecords).values({
      occurredAt: new Date(),
      uri: "llm://u-ada/model",
      scheme: "llm",
      ownerType: "user",
      ownerId: "provider",
      subjectType: "user",
      subjectId: "consumer",
      clientId: "raiversed",
      requestId: randomUUID(),
      promptTokens: 1000,
      completionTokens: 500,
      totalTokens: 1500,
      costUsd: "0.002",
      usageSource: "provider",
    });

    const usage = await getUserGatewayUsage("consumer", "7d");

    expect(Number(usage.total.costUsdIn)).toBeCloseTo(0.001);
    expect(Number(usage.total.costUsdOut)).toBeCloseTo(0.001);
    expect(usage.total.tokensIn).toBe(1000);
    expect(usage.total.tokensOut).toBe(500);
  });
});
