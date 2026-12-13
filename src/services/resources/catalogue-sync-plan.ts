import { buildResourceUri, litellmLocatorName } from "./uri.js";

export type CatalogueSyncAction =
  | { kind: "present"; model: string; uri: string }
  | { kind: "declare"; model: string; uri: string; locator: string }
  | { kind: "invalid"; model: string; reason: string };

/**
 * Locator of an application-owned model: the owner application's slug, then the
 * gateway name. The slug is required, because the gateway name is whatever
 * follows the first `/` of the locator.
 */
export function catalogueLocatorOf(ownerSlug: string, model: string): string {
  return `${ownerSlug}/${litellmLocatorName(model)}`;
}

/**
 * Decide, per gateway model, whether its catalogue resource already exists or
 * must be declared. Pure: no database access, so the plan can be inspected and
 * tested before anything is written.
 */
export function planCatalogueSync(
  ownerSlug: string,
  models: readonly string[],
  existingUris: ReadonlySet<string>,
): CatalogueSyncAction[] {
  const seen = new Set<string>();
  return models.map((model): CatalogueSyncAction => {
    if (seen.has(model)) {
      return { kind: "invalid", model, reason: "duplicate model name" };
    }
    seen.add(model);
    const locator = catalogueLocatorOf(ownerSlug, model);
    let uri: string;
    try {
      uri = buildResourceUri("llm", locator);
    } catch (err) {
      return {
        kind: "invalid",
        model,
        reason: err instanceof Error ? err.message : String(err),
      };
    }
    return existingUris.has(uri)
      ? { kind: "present", model, uri }
      : { kind: "declare", model, uri, locator };
  });
}
