import { eq } from "drizzle-orm";
import { db } from "../db/index.js";
import { applications } from "../db/schema.js";
import { APP_SLUG_RE } from "./templates.js";

export interface ApplicationBranding {
  slug: string;
  name: string;
  iconUrl: string;
}

/**
 * Resolve the display identity of a relying party from an untrusted slug.
 *
 * The slug is only used to look up an existing application; the name and icon
 * returned to a template always come from the database. `applications.icon` is
 * an administrator-controlled URL, but it is still restricted to HTTPS so a
 * malformed value can never become a `javascript:` or mixed-content image.
 */
export async function applicationBranding(
  slug: string | null | undefined,
): Promise<ApplicationBranding | null> {
  if (!slug || !APP_SLUG_RE.test(slug) || slug.length > 64) return null;

  const [row] = await db
    .select({ name: applications.name, icon: applications.icon })
    .from(applications)
    .where(eq(applications.slug, slug))
    .limit(1);
  if (!row) return null;

  return {
    slug,
    name: row.name,
    iconUrl: httpsIconUrl(row.icon),
  };
}

/** Return the icon only when it is an absolute HTTPS URL. */
export function httpsIconUrl(icon: string | null | undefined): string {
  if (!icon) return "";
  try {
    const url = new URL(icon);
    return url.protocol === "https:" ? url.toString() : "";
  } catch {
    return "";
  }
}
