import { ERR } from "../../errors.js";

const HOST_RE =
  /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)+$/;
const CLIENT_RE = /^[a-z0-9](?:[a-z0-9-]{0,30}[a-z0-9])?$/;
const RESERVED_CLIENTS = new Set([
  "www",
  "api",
  "admin",
  "auth",
  "llm",
  "relay",
  "mail",
  "smtp",
]);

export interface SaasHostInput {
  authHost: string;
  llmHost: string | null;
  litellmEnabled: boolean;
  baseDomain: string;
}

export interface ResolvedSaasHosts {
  clientName: string;
  authHost: string;
  llmHost: string | null;
  relayHost: string;
  url: string;
}

/**
 * Derive the tenant name from the auth host and enforce the platform naming
 * scheme. A tenant may use `auth.<client>.<base>` or `<client>.<base>`; the
 * LLM and relay hosts stay on dedicated labels so they can never collide.
 */
export function resolveSaasHosts(input: SaasHostInput): ResolvedSaasHosts {
  const base = input.baseDomain.toLowerCase().replace(/\.+$/, "");
  const authHost = input.authHost.toLowerCase();
  if (!HOST_RE.test(authHost) || !authHost.endsWith(`.${base}`)) {
    throw ERR.PROV_001(`auth_host must be a hostname under ${base}`);
  }
  const suffix = `.${base}`;
  const rest = authHost.slice(0, -suffix.length);
  const clientName = rest.startsWith("auth.") ? rest.slice(5) : rest;
  if (!CLIENT_RE.test(clientName) || RESERVED_CLIENTS.has(clientName)) {
    throw ERR.PROV_001("Invalid or reserved client name");
  }

  const litellmHost = input.litellmEnabled ? `llm.${clientName}.${base}` : null;
  if (input.litellmEnabled) {
    if (!input.llmHost) {
      throw ERR.PROV_001("llm_host is required when LiteLLM is enabled");
    }
    if (input.llmHost.toLowerCase() !== litellmHost) {
      throw ERR.PROV_001(`llm_host must be ${litellmHost}`);
    }
  } else if (input.llmHost !== null) {
    throw ERR.PROV_001("llm_host must be null when LiteLLM is disabled");
  }

  return {
    clientName,
    authHost,
    llmHost: litellmHost,
    relayHost: `relay.${clientName}.${base}`,
    url: `https://${authHost}`,
  };
}
