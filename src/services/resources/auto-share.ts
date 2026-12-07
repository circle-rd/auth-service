import { and, eq } from "drizzle-orm";
import { db } from "../../db/index.js";
import { applications } from "../../db/schema.js";

/** Applications that take every newly declared relay resource, read-only. */
export async function listAutoShareApplicationSlugs(): Promise<string[]> {
  const rows = await db
    .select({ slug: applications.slug })
    .from(applications)
    .where(
      and(
        eq(applications.autoShareRelayModels, true),
        eq(applications.resourceSharingEnabled, true),
        eq(applications.isActive, true),
      ),
    );
  return rows.map((row) => row.slug);
}
