import { eq } from "drizzle-orm";
import { db } from "../db/index.js";
import { oauthClient } from "../db/auth-schema.js";
import { applications } from "../db/schema.js";

/**
 * The application an OAuth client acts for. A client is linked to its
 * application through `oauthClient.metadata.applicationId` (a GPU SDK client
 * acts for the application configured as its `GPU_APPLICATION_SLUG`); clients
 * that predate the link use the application whose slug is the client id.
 */
export async function loadApplicationForClient(
  clientId: string,
): Promise<typeof applications.$inferSelect | null> {
  const [client] = await db
    .select({ metadata: oauthClient.metadata })
    .from(oauthClient)
    .where(eq(oauthClient.clientId, clientId))
    .limit(1);
  const link = linkedApplicationId(client?.metadata);
  if (link.kind === "broken") {
    // A malformed link must not fall back to another application with the same slug.
    return null;
  }
  if (link.kind === "linked") {
    const [linked] = await db
      .select()
      .from(applications)
      .where(eq(applications.id, link.applicationId))
      .limit(1);
    return linked ?? null;
  }
  const [bySlug] = await db
    .select()
    .from(applications)
    .where(eq(applications.slug, clientId))
    .limit(1);
  return bySlug ?? null;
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
