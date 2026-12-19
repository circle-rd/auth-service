import { eq } from "drizzle-orm";
import { config } from "../../config.js";
import { ERR } from "../../errors.js";
import { db } from "../../db/index.js";
import { applications, userApplications } from "../../db/schema.js";
import { logger } from "../../logger.js";
import { enableSchemeForApplication } from "./scheme-service.js";

/**
 * Owner application of the resources auto-declared from the gateway and the
 * relay. It has no OAuth client, no secret and no code: every resource must
 * belong to an application, and this one is the authorization boundary for
 * relay models and GPU pools.
 */
export const CATALOGUE_SLUG = "catalogue";
const CATALOGUE_NAME = "Catalogue";
const CATALOGUE_SCHEMES = ["llm", "agent", "mcp", "gpu"] as const;

/**
 * Make the user an active member of the catalogue application so they may own
 * resources there. Idempotent.
 */
export async function ensureCatalogueMember(userId: string): Promise<string> {
  const catalogueId = await findCatalogueApplicationId();
  if (!catalogueId) throw ERR.RES_004();
  await db
    .insert(userApplications)
    .values({ userId, applicationId: catalogueId, isActive: true })
    .onConflictDoUpdate({
      target: [userApplications.userId, userApplications.applicationId],
      set: { isActive: true },
    });
  return catalogueId;
}

/** The catalogue application id, or null before bootstrap created it. */
export async function findCatalogueApplicationId(): Promise<string | null> {
  const [row] = await db
    .select({ id: applications.id })
    .from(applications)
    .where(eq(applications.slug, CATALOGUE_SLUG))
    .limit(1);
  return row?.id ?? null;
}

export async function ensureCatalogueApplication(): Promise<void> {
  const [existing] = await db
    .select({ id: applications.id, isSystem: applications.isSystem })
    .from(applications)
    .where(eq(applications.slug, CATALOGUE_SLUG))
    .limit(1);
  if (existing && !existing.isSystem) {
    throw new Error(
      `[bootstrap] ${CATALOGUE_SLUG} is already an application but not a system one; ` +
        "rename or delete it before starting",
    );
  }
  const values = {
    name: CATALOGUE_NAME,
    description:
      "Owner of the resources declared from the LLM gateway and the relay",
    isActive: true,
    isSystem: true,
    isInternal: true,
    skipConsent: true,
    allowRegister: false,
    isPublic: false,
    resourceSharingEnabled: true,
    allowedScopes: [],
    redirectUris: [],
  };
  const [app] = existing
    ? await db
        .update(applications)
        .set({ ...values, updatedAt: new Date() })
        .where(eq(applications.id, existing.id))
        .returning({ id: applications.id })
    : await db
        .insert(applications)
        .values({ ...values, slug: CATALOGUE_SLUG })
        .returning({ id: applications.id });
  if (!app) throw new Error("[bootstrap] catalogue application not ensured");
  for (const scheme of CATALOGUE_SCHEMES) {
    if (config.resources.enabledSchemes.includes(scheme)) {
      await enableSchemeForApplication(app.id, scheme);
    }
  }
  logger.info("[res] catalogue application ensured");
}
