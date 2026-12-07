import { ERR } from "../../errors.js";
import {
  ORGANIZATION_SELF_SCOPE,
  RESOURCE_SELF_SCOPE,
} from "../../compat/scopes.js";

/** Scopes a developer-owned application may be granted by its owner. */
export const DEVELOPER_APP_SCOPES: ReadonlySet<string> = new Set([
  "openid",
  "profile",
  "email",
  "offline_access",
  "roles",
  "permissions",
  "features",
  "org",
]);

const LOCAL_HOSTS = new Set(["localhost", "127.0.0.1", "[::1]"]);

// Their flags (resource sharing, teams) add and strip them, so the flag decides.
const FLAG_OWNED_SCOPES: ReadonlySet<string> = new Set([
  RESOURCE_SELF_SCOPE,
  ORGANIZATION_SELF_SCOPE,
]);

export interface DeveloperAppSettings {
  allowedScopes?: readonly string[];
  skipConsent?: boolean;
  autoShareRelayModels?: boolean;
  backchannelLogoutUri?: string | null;
  redirectUris?: readonly string[];
  postLogoutRedirectUris?: readonly string[];
}

/** A redirect target is https, or plain http on this machine for development. */
export function assertDeveloperRedirectUris(
  uris: readonly string[],
  field: string,
): void {
  for (const raw of uris) {
    const url = new URL(raw);
    const local = url.protocol === "http:" && LOCAL_HOSTS.has(url.hostname);
    if (url.protocol !== "https:" && !local) {
      throw ERR.APP_001(`${field} must use https (http only for localhost)`);
    }
    if (url.username || url.password) {
      throw ERR.APP_001(`${field} must not embed credentials`);
    }
    if (url.hash) throw ERR.APP_001(`${field} must not have a fragment`);
  }
}

/**
 * Settings an application owner may not choose: the consent screen and the
 * scopes protect the signed-in user from an application this installation
 * does not run, and a back-channel URI makes the server call an address the
 * owner picked.
 */
export function assertDeveloperAppSettings(
  settings: DeveloperAppSettings,
): void {
  if (settings.skipConsent === true) {
    throw ERR.AUTH_011(
      "Skipping the consent screen is an administrator setting",
    );
  }
  if (settings.autoShareRelayModels === true) {
    throw ERR.AUTH_011("Relay model sharing is an administrator setting");
  }
  if (settings.backchannelLogoutUri) {
    throw ERR.AUTH_011("Back-channel logout is an administrator setting");
  }
  const refused = (settings.allowedScopes ?? []).filter(
    (scope) =>
      !DEVELOPER_APP_SCOPES.has(scope) && !FLAG_OWNED_SCOPES.has(scope),
  );
  if (refused.length > 0) {
    throw ERR.AUTH_011(
      `Scopes reserved to administrators: ${refused.join(", ")}`,
    );
  }
  assertDeveloperRedirectUris(settings.redirectUris ?? [], "redirectUris");
  assertDeveloperRedirectUris(
    settings.postLogoutRedirectUris ?? [],
    "postLogoutRedirectUris",
  );
}
