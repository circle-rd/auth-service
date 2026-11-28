import { and, eq, inArray, or } from "drizzle-orm";
import { z } from "zod";
import { config } from "../../config.js";
import { db } from "../../db/index.js";
import { saasInstances, saasProvisioningRequests } from "../../db/schema.js";
import { ERR } from "../../errors.js";
import { logger } from "../../logger.js";
import { signLandingPayload } from "../landing-signature.js";
import { resolveSaasHosts } from "./hosts.js";

export const saasRequestSchema = z
  .object({
    id: z.string().uuid(),
    user_id: z.string().uuid(),
    email: z.string().email(),
    plan: z.literal("saas_dedicated"),
    billing_cycle: z.enum(["monthly", "yearly"]),
    auth_host: z.string().min(1).max(253),
    llm_host: z.string().max(253).nullable(),
    litellm_enabled: z.boolean(),
    resource_sharing_enabled: z.boolean(),
    team_enabled: z.boolean(),
    reverse_relay: z.boolean(),
    stripe_key_present: z.boolean(),
    status: z.literal("pending"),
    checkout_session_id: z.string().min(1).max(255),
  })
  .strict()
  .refine((value) => value.litellm_enabled || value.llm_host === null, {
    message: "llm_host must be null when LiteLLM is disabled",
  });

export type SaasRequest = z.infer<typeof saasRequestSchema>;

const provisionerResponseSchema = z.union([
  z.object({
    status: z.literal("provisioned"),
    url: z.string().url(),
    adminPassword: z.string().min(8).max(256),
  }),
  z.object({
    status: z.literal("failed"),
    error: z.string().max(500).optional(),
  }),
]);

export interface SaasProvisionResult {
  statusCode: number;
  body: Record<string, unknown>;
}

async function existingResult(
  requestId: string,
): Promise<SaasProvisionResult | null> {
  const [request] = await db
    .select()
    .from(saasProvisioningRequests)
    .where(eq(saasProvisioningRequests.id, requestId))
    .limit(1);
  if (!request) return null;

  const [instance] = await db
    .select()
    .from(saasInstances)
    .where(eq(saasInstances.requestId, requestId))
    .limit(1);
  if (instance) {
    // The admin password is never stored, so a retry cannot return it again.
    return {
      statusCode: 200,
      body: {
        requestId,
        instanceId: instance.id,
        status: "provisioned",
        url: instance.url,
        adminPassword: null,
        alreadyProvisioned: true,
      },
    };
  }
  if (request.status === "failed") {
    return {
      statusCode: 409,
      body: {
        requestId,
        status: "failed",
        error: { code: "PROV_004", message: "Provisioning already failed" },
      },
    };
  }
  return {
    statusCode: 202,
    body: { requestId, status: request.status },
  };
}

async function callProvisioner(
  request: SaasRequest,
  hosts: ReturnType<typeof resolveSaasHosts>,
): Promise<{ url: string; adminPassword: string }> {
  const url = config.saas.provisionerUrl;
  const secret = config.saas.provisionerSecret;
  if (!url || !secret) {
    throw ERR.PROV_002(
      "SAAS_PROVISIONER_URL and SAAS_PROVISIONER_SECRET are required",
    );
  }

  const payload = JSON.stringify({
    requestId: request.id,
    clientName: hosts.clientName,
    authHost: hosts.authHost,
    llmHost: hosts.llmHost,
    relayHost: hosts.relayHost,
    litellm: request.litellm_enabled,
    resourceSharing: request.resource_sharing_enabled,
    team: request.team_enabled,
    relay: request.reverse_relay,
    adminEmail: request.email,
    baseDomain: config.saas.baseDomain,
  });
  const timestamp = Math.floor(Date.now() / 1000).toString();
  let response: Response;
  try {
    response = await fetch(`${url}/provision`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-provisioner-timestamp": timestamp,
        "x-provisioner-signature": signLandingPayload(
          secret,
          timestamp,
          payload,
        ),
      },
      body: payload,
      signal: AbortSignal.timeout(config.saas.requestTimeoutMs),
    });
  } catch (err) {
    throw ERR.PROV_002(
      err instanceof Error && err.name === "TimeoutError"
        ? "Provisioner timed out"
        : "Provisioner unreachable",
    );
  }

  const text = await response.text();
  if (!response.ok) {
    throw ERR.PROV_002(`Provisioner answered ${response.status}`);
  }
  let parsedJson: unknown;
  try {
    parsedJson = JSON.parse(text);
  } catch {
    throw ERR.PROV_003("Provisioner returned an invalid response");
  }
  const parsed = provisionerResponseSchema.safeParse(parsedJson);
  if (!parsed.success) {
    throw ERR.PROV_003("Provisioner returned an invalid response");
  }
  if (parsed.data.status === "failed") {
    throw ERR.PROV_003(parsed.data.error ?? "Provisioner reported a failure");
  }
  return parsed.data;
}

/**
 * Validate a signed SaaS request and deploy it through the isolated provisioner.
 * The admin password is returned to the caller once and never persisted here.
 */
export async function provisionSaasRequest(
  raw: unknown,
): Promise<SaasProvisionResult> {
  const parsed = saasRequestSchema.safeParse(raw);
  if (!parsed.success) {
    throw ERR.PROV_001("Invalid provisioning request", parsed.error.flatten());
  }
  const request = parsed.data;
  const hosts = resolveSaasHosts({
    authHost: request.auth_host,
    llmHost: request.llm_host,
    litellmEnabled: request.litellm_enabled,
    baseDomain: config.saas.baseDomain,
  });

  const [existing] = await db
    .select({ id: saasProvisioningRequests.id })
    .from(saasProvisioningRequests)
    .where(
      or(
        eq(saasProvisioningRequests.id, request.id),
        eq(
          saasProvisioningRequests.checkoutSessionId,
          request.checkout_session_id,
        ),
      ),
    )
    .limit(1);
  if (existing) {
    const result = await existingResult(existing.id);
    if (result) return result;
  }

  const [hostConflict] = await db
    .select({ id: saasInstances.id })
    .from(saasInstances)
    .where(eq(saasInstances.authHost, hosts.authHost))
    .limit(1);
  if (hostConflict) {
    throw ERR.PROV_004("An instance already exists for this host");
  }
  const [pendingHost] = await db
    .select({ id: saasProvisioningRequests.id })
    .from(saasProvisioningRequests)
    .where(
      and(
        eq(saasProvisioningRequests.authHost, hosts.authHost),
        inArray(saasProvisioningRequests.status, [
          "pending",
          "provisioning",
          "provisioned",
        ]),
      ),
    )
    .limit(1);
  if (pendingHost) {
    throw ERR.PROV_004("A provisioning request already uses this host");
  }

  const inserted = await db
    .insert(saasProvisioningRequests)
    .values({
      id: request.id,
      landingUserId: request.user_id,
      email: request.email,
      plan: request.plan,
      billingCycle: request.billing_cycle,
      clientName: hosts.clientName,
      authHost: hosts.authHost,
      llmHost: hosts.llmHost,
      litellmEnabled: request.litellm_enabled,
      resourceSharingEnabled: request.resource_sharing_enabled,
      teamEnabled: request.team_enabled,
      reverseRelay: request.reverse_relay,
      stripeKeyPresent: request.stripe_key_present,
      checkoutSessionId: request.checkout_session_id,
      status: "provisioning",
    })
    .onConflictDoNothing()
    .returning({ id: saasProvisioningRequests.id });
  if (inserted.length === 0) {
    const result = await existingResult(request.id);
    if (result) return result;
    throw ERR.PROV_004();
  }

  try {
    const deployed = await callProvisioner(request, hosts);
    const instance = await db.transaction(async (tx) => {
      await tx
        .update(saasProvisioningRequests)
        .set({ status: "provisioned", error: null, updatedAt: new Date() })
        .where(eq(saasProvisioningRequests.id, request.id));
      const [row] = await tx
        .insert(saasInstances)
        .values({
          requestId: request.id,
          landingUserId: request.user_id,
          email: request.email,
          clientName: hosts.clientName,
          authHost: hosts.authHost,
          llmHost: hosts.llmHost,
          litellmEnabled: request.litellm_enabled,
          resourceSharingEnabled: request.resource_sharing_enabled,
          teamEnabled: request.team_enabled,
          reverseRelay: request.reverse_relay,
          status: "active",
          url: deployed.url,
        })
        .returning();
      return row!;
    });

    logger.info(
      { requestId: request.id, clientName: hosts.clientName },
      "[saas] instance provisioned",
    );
    return {
      statusCode: 201,
      body: {
        requestId: request.id,
        instanceId: instance.id,
        status: "provisioned",
        url: instance.url,
        adminEmail: request.email,
        adminPassword: deployed.adminPassword,
      },
    };
  } catch (err) {
    const message =
      err instanceof Error ? err.message.slice(0, 500) : "deployment failed";
    await db
      .update(saasProvisioningRequests)
      .set({ status: "failed", error: message, updatedAt: new Date() })
      .where(eq(saasProvisioningRequests.id, request.id));
    logger.error(
      { requestId: request.id, clientName: hosts.clientName },
      "[saas] instance deployment failed",
    );
    throw err instanceof Error && "code" in err
      ? err
      : ERR.PROV_003("Instance deployment failed");
  }
}
