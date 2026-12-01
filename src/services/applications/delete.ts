import { db } from "../../db/index.js";
import { applications } from "../../db/schema.js";
import { oauthClient } from "../../db/auth-schema.js";
import { eq } from "drizzle-orm";
import { ERR } from "../../errors.js";
import { removeCorsOrigin } from "../../runtime-config.js";
import { deleteClientResource } from "../oauth-resources.js";
import {
  archiveApplicationCatalogue,
  loadApplicationCatalogue,
} from "../billing/catalog.js";
import { deleteGrantsNamingSubject } from "../resources/resource-deletion.js";
import { ADMIN_ROOM, publishEvent } from "../event-bus.js";

/** Delete an application, its OAuth client, links and named grants. */
export async function deleteApplication(applicationId: string): Promise<void> {
  const [existing] = await db
    .select({ isSystem: applications.isSystem })
    .from(applications)
    .where(eq(applications.id, applicationId))
    .limit(1);
  if (!existing) throw ERR.APP_002();
  if (existing.isSystem) throw ERR.APP_007();

  // Read the catalogue before the application's rows cascade away, so its
  // Stripe objects can be archived (never deleted) afterwards.
  const catalogue = await loadApplicationCatalogue(applicationId);

  // Application grants name the slug, with no foreign key: delete them with
  // the application so none is left pointing at a name that could be reused.
  const deleted = await db.transaction(async (tx) => {
    const [row] = await tx
      .delete(applications)
      .where(eq(applications.id, applicationId))
      .returning({
        id: applications.id,
        slug: applications.slug,
        url: applications.url,
      });
    if (row) await deleteGrantsNamingSubject("application", row.slug, tx);
    return row;
  });
  if (!deleted) throw ERR.APP_002();

  // Remove the oauthClient row (cascades to tokens/consents in BetterAuth tables)
  await db.delete(oauthClient).where(eq(oauthClient.clientId, deleted.slug));

  // Drop the client's protected-resource links.
  await deleteClientResource(deleted.slug);

  // Remove the URL from runtime-config.
  if (deleted.url) {
    removeCorsOrigin(deleted.url);
  }

  await archiveApplicationCatalogue(catalogue);

  publishEvent("application.changed", [ADMIN_ROOM]);
}
