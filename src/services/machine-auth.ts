import { eq } from "drizzle-orm";
import { config } from "../config.js";
import { db } from "../db/index.js";
import { oauthClient } from "../db/auth-schema.js";
import { ERR } from "../errors.js";
import type { MachineScope } from "./machine-scopes.js";
import { verifyBearerAccessToken } from "./oauth-tokens.js";
import { loadApplicationForClientMetadata } from "./client-application.js";

interface MachineClient {
  clientId: string;
  metadata: unknown;
}

/**
 * Authorize a machine-to-machine call: a valid `client_credentials` token
 * carrying `scope`. The client's current configuration is checked as well as
 * the token, so disabling a client or removing a scope takes effect at once
 * instead of when the (possibly stateless JWT) token expires.
 */
async function authorizeMachineClient(
  authorization: string | undefined,
  scope: MachineScope,
): Promise<MachineClient> {
  if (!authorization?.startsWith("Bearer ")) throw ERR.AUTH_001();

  const verified = await verifyBearerAccessToken(authorization.slice(7));
  if (!verified) throw ERR.AUTH_001("Invalid or expired access token");
  if (verified.userId) {
    throw ERR.AUTH_011("A client_credentials token is required");
  }
  // A JWT minted for another resource server must not be replayed here; an
  // opaque token carries no audience and is bound to its client by its row.
  if (
    verified.audiences.length > 0 &&
    !verified.audiences.includes(config.betterAuth.url)
  ) {
    throw ERR.AUTH_011("Access token audience does not include this API");
  }
  if (!verified.scopes.includes(scope)) {
    throw ERR.AUTH_011(`Missing required scope: ${scope}`);
  }

  const [client] = await db
    .select({
      disabled: oauthClient.disabled,
      scopes: oauthClient.clientCredentialsScopes,
      metadata: oauthClient.metadata,
    })
    .from(oauthClient)
    .where(eq(oauthClient.clientId, verified.clientId))
    .limit(1);
  if (!client || client.disabled || !client.scopes?.includes(scope)) {
    throw ERR.AUTH_011(`Client is not authorized for scope: ${scope}`);
  }
  return { clientId: verified.clientId, metadata: client.metadata };
}

export async function requireMachineScope(
  authorization: string | undefined,
  scope: MachineScope,
): Promise<{ clientId: string }> {
  const { clientId } = await authorizeMachineClient(authorization, scope);
  return { clientId };
}

/**
 * Authorize a machine call made on behalf of one application. The caller can
 * only ever act for the application behind its client: no route accepts an
 * application id from the request.
 */
export async function requireMachineApplication(
  authorization: string | undefined,
  scope: MachineScope,
): Promise<{ applicationId: string; clientId: string }> {
  const { clientId, metadata } = await authorizeMachineClient(
    authorization,
    scope,
  );
  const app = await loadApplicationForClientMetadata(clientId, metadata);
  if (!app) throw ERR.APP_002();
  return { applicationId: app.id, clientId };
}
