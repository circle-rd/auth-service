import { eq } from "drizzle-orm";
import { db } from "../../db/index.js";
import { applications } from "../../db/schema.js";
import { ERR } from "../../errors.js";
import { loadApplicationForClient } from "../client-application.js";

/** The origins an application may send a payer back to: its URL and callbacks. */
function registeredOrigins(app: {
  url: string | null;
  redirectUris: readonly string[];
}): Set<string> {
  const origins = new Set<string>();
  for (const raw of [app.url, ...app.redirectUris]) {
    if (!raw) continue;
    try {
      origins.add(new URL(raw).origin);
    } catch {
      // A stored value that is not a URL names no origin.
    }
  }
  return origins;
}

/**
 * A return address is https, carries no credentials or fragment, and sits on
 * an origin the application registered: a link cannot send a payer elsewhere.
 */
export function parseReturnTo(
  raw: string,
  app: { url: string | null; redirectUris: readonly string[] },
): string {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw ERR.APP_001("returnTo must be an absolute URL");
  }
  if (url.protocol !== "https:" || url.username || url.password || url.hash) {
    throw ERR.APP_001(
      "returnTo must be an https URL without credentials or fragment",
    );
  }
  if (!registeredOrigins(app).has(url.origin)) {
    throw ERR.APP_001(
      "returnTo must be on an origin the application registered",
    );
  }
  return url.toString();
}

/** `parseReturnTo` for an application named by its client id or its id. */
export async function resolveReturnTo(
  by: { slug: string } | { id: string },
  raw: string,
): Promise<string> {
  const app =
    "slug" in by
      ? await loadApplicationForClient(by.slug)
      : (
          await db
            .select({
              url: applications.url,
              redirectUris: applications.redirectUris,
            })
            .from(applications)
            .where(eq(applications.id, by.id))
            .limit(1)
        )[0];
  if (!app) throw ERR.APP_002();
  return parseReturnTo(raw, app);
}

export function withQueryParam(base: string, key: string, value: string) {
  const url = new URL(base);
  url.searchParams.set(key, value);
  return url.toString();
}
