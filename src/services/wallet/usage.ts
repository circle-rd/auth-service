import { eq } from "drizzle-orm";
import { db } from "../../db/index.js";
import { applications } from "../../db/schema.js";
import { debitWallet } from "./ledger.js";
import { AUTO_TOPUP_THRESHOLD_MICRO } from "./auto-topup.js";
import { triggerAutoTopup } from "./auto-topup-charge.js";
import type { WalletMetadata, WalletOperationResult } from "./types.js";

export interface RecordUsageInput {
  accountId: string;
  /** Strictly positive, in micro-euros. */
  amount: bigint;
  idempotencyKey: string;
  /** Slug of the application that made the call (the token `azp`). */
  applicationSlug?: string;
  /** Personal gateway key id when the call did not come from an app session. */
  gatewayKeyId?: string;
  metadata?: WalletMetadata;
}

/**
 * Charge a consumption reported by the LLM gateway. The usage has already
 * happened, so an application that was deleted in the meantime must not make
 * the debit fail: the slug is always kept in the metadata and the ledger link
 * is simply left empty, exactly what `ON DELETE SET NULL` would do later.
 */
export async function recordUsage(
  input: RecordUsageInput,
): Promise<WalletOperationResult> {
  let applicationId: string | undefined;
  let isInternal = false;
  if (input.applicationSlug) {
    const [app] = await db
      .select({ id: applications.id, isInternal: applications.isInternal })
      .from(applications)
      .where(eq(applications.slug, input.applicationSlug))
      .limit(1);
    applicationId = app?.id;
    isInternal = app?.isInternal ?? false;
  }
  // A personal key is direct traffic even though it is bound to an application
  // for entitlements. Unknown applications are treated as external.
  const origin =
    input.gatewayKeyId !== undefined || !isInternal ? "direct" : "application";

  const result = await debitWallet({
    accountId: input.accountId,
    type: "usage",
    amount: input.amount,
    idempotencyKey: input.idempotencyKey,
    applicationId,
    metadata: {
      ...input.metadata,
      origin,
      ...(input.applicationSlug
        ? { applicationSlug: input.applicationSlug }
        : {}),
      ...(input.gatewayKeyId ? { gatewayKeyId: input.gatewayKeyId } : {}),
    },
  });
  if (
    !result.replayed &&
    result.transaction.balanceAfter <= AUTO_TOPUP_THRESHOLD_MICRO
  ) {
    triggerAutoTopup(input.accountId);
  }
  return result;
}
