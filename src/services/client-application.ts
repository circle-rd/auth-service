import { eq } from "drizzle-orm";
import { db } from "../db/index.js";
import { oauthClient } from "../db/auth-schema.js";
import { applications } from "../db/schema.js";

/**
 * The application an OAuth client acts for. A client is linked to its
 * application through `oauthClient.metadata.applicationId` (the raiversed SDK
 * client acts for the `raiversed` application); clients that predate the link
 * use the application whose slug is the client id.
 */
export async function loadApplicationForClient(
  clientId: string,
): Promise<typeof applications.$inferSelect | null> {
  const [client] = await db
    .select({ metadata: oauthClient.metadata })
    .from(oauthClient)
    .where(eq(oauthClient.clientId, clientId))
    .limit(1);
  const applicationId = linkedApplicationId(client?.metadata);
  if (applicationId) {
    // A broken link must not fall back to another application with the same slug.
    const [linked] = await db
      .select()
      .from(applications)
      .where(eq(applications.id, applicationId))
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

function linkedApplicationId(metadata: unknown): string | null {
  if (typeof metadata !== "object" || metadata === null) return null;
  const value = (metadata as Record<string, unknown>).applicationId;
  return typeof value === "string" ? value : null;
}
