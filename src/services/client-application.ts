import { eq, or, sql } from "drizzle-orm";
import { db } from "../db/index.js";
import { oauthClient } from "../db/auth-schema.js";
import { applications } from "../db/schema.js";

type ApplicationRow = typeof applications.$inferSelect;

export type ClientApplicationResolution =
  | { kind: "resolved"; application: ApplicationRow }
  | { kind: "unlinked" }
  | { kind: "rejected" };

/**
 * The application an OAuth client acts for. A client is linked to its
 * application through `oauthClient.metadata.applicationId` (a GPU SDK client
 * acts for the application configured as its `GPU_APPLICATION_SLUG`); clients
 * that predate the link use the application whose slug is the client id.
 */
export async function resolveApplicationForClient(
  clientId: string,
): Promise<ClientApplicationResolution> {
  const rows = await db
    .select({ metadata: oauthClient.metadata, application: applications })
    .from(oauthClient)
    .leftJoin(
      applications,
      or(
        eq(applications.slug, clientId),
        sql`(${applications.id})::text = ${oauthClient.metadata} ->> 'applicationId'`,
      ),
    )
    .where(eq(oauthClient.clientId, clientId));

  if (rows.length === 0) {
    const [bySlug] = await db
      .select({ application: applications })
      .from(applications)
      .where(eq(applications.slug, clientId))
      .limit(1);
    return bySlug
      ? { kind: "resolved", application: bySlug.application }
      : { kind: "unlinked" };
  }

  const link = linkedApplicationId(rows[0]?.metadata);
  if (link.kind === "broken") return { kind: "rejected" };
  if (link.kind === "linked") {
    const application = rows.find(
      (row) => row.application?.id === link.applicationId,
    )?.application;
    return application
      ? { kind: "resolved", application }
      : { kind: "rejected" };
  }
  const application = rows.find(
    (row) => row.application?.slug === clientId,
  )?.application;
  return application ? { kind: "resolved", application } : { kind: "unlinked" };
}

export async function loadApplicationForClient(
  clientId: string,
): Promise<ApplicationRow | null> {
  const resolution = await resolveApplicationForClient(clientId);
  return resolution.kind === "resolved" ? resolution.application : null;
}

/**
 * Resolves the application for a client whose `oauthClient` row is already
 * loaded, so the caller does not read that row again.
 */
export async function loadApplicationForClientMetadata(
  clientId: string,
  metadata: unknown,
): Promise<ApplicationRow | null> {
  const link = linkedApplicationId(metadata);
  if (link.kind === "broken") return null;
  const [row] = await db
    .select({ application: applications })
    .from(applications)
    .where(
      link.kind === "linked"
        ? sql`(${applications.id})::text = ${link.applicationId}`
        : eq(applications.slug, clientId),
    )
    .limit(1);
  return row?.application ?? null;
}

type ClientLink =
  | { kind: "none" }
  | { kind: "linked"; applicationId: string }
  | { kind: "broken" };

function linkedApplicationId(metadata: unknown): ClientLink {
  if (typeof metadata !== "object" || metadata === null)
    return { kind: "none" };
  if (!("applicationId" in metadata)) return { kind: "none" };
  const value = (metadata as Record<string, unknown>).applicationId;
  if (typeof value === "string" && value.length > 0) {
    return { kind: "linked", applicationId: value };
  }
  // The link key is present but unusable: fail closed.
  return { kind: "broken" };
}
