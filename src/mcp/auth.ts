import { eq } from "drizzle-orm";
import { config } from "../config.js";
import { db } from "../db/index.js";
import { user as userTable } from "../db/auth-schema.js";
import { verifyBearerAccessToken } from "../services/oauth-tokens.js";
import { MCP_KEY_PREFIX, resolveMcpKey } from "../services/mcp-keys.js";
import { DEVELOPER_ROLES, hasAnyRole } from "../services/roles.js";

export const MCP_SCOPES = ["mcp:invoke", "applications:write"] as const;

export class McpAuthError extends Error {
  constructor(
    message: string,
    readonly statusCode: 401 | 403,
  ) {
    super(message);
  }
}

export type McpCredential =
  { kind: "oauth"; clientId: string } | { kind: "api-key"; keyId: string };

export interface McpActor {
  userId: string;
  role: string | null;
  credential: McpCredential;
}

/**
 * Authenticate an MCP request. Two credentials are accepted:
 * - a user-bound JWT access token minted for the MCP resource (OAuth clients);
 * - a developer MCP key (`cmk_…`), stored hashed and bound to one account.
 * Both then go through the same developer-role check.
 */
export async function authenticateMcpRequest(
  authorization: string | undefined,
): Promise<McpActor> {
  const token = authorization?.match(/^Bearer\s+(.+)$/i)?.[1]?.trim();
  if (!token) throw new McpAuthError("Missing bearer token", 401);

  const authenticated = token.startsWith(MCP_KEY_PREFIX)
    ? await authenticateMcpKey(token)
    : await authenticateOAuthToken(token);

  const [user] = await db
    .select({ role: userTable.role })
    .from(userTable)
    .where(eq(userTable.id, authenticated.userId))
    .limit(1);
  if (!user) throw new McpAuthError("User not found", 401);
  if (!hasAnyRole(user.role, DEVELOPER_ROLES)) {
    throw new McpAuthError("Developer or administrator role required", 403);
  }

  return {
    userId: authenticated.userId,
    role: user.role,
    credential: authenticated.credential,
  };
}

async function authenticateMcpKey(token: string): Promise<{
  userId: string;
  credential: McpCredential;
}> {
  const resolved = await resolveMcpKey(token, new Date());
  if (!resolved.ok) {
    throw new McpAuthError("Invalid, expired or revoked MCP key", 401);
  }
  return {
    userId: resolved.userId,
    credential: { kind: "api-key", keyId: resolved.keyId },
  };
}

/**
 * Only a user-bound JWT access token minted for the MCP resource is accepted:
 * the resource-server audience check prevents a token issued for another
 * application from being replayed here, and opaque tokens are refused because
 * they carry no verifiable audience.
 */
async function authenticateOAuthToken(token: string): Promise<{
  userId: string;
  credential: McpCredential;
}> {
  const verified = await verifyBearerAccessToken(token);
  if (!verified || !verified.userId) {
    throw new McpAuthError("Invalid or expired access token", 401);
  }
  if (!verified.audiences.includes(config.mcp.resourceUrl)) {
    throw new McpAuthError("Token was not issued for the MCP resource", 401);
  }
  if (!MCP_SCOPES.every((scope) => verified.scopes.includes(scope))) {
    throw new McpAuthError(
      `Missing required scope: ${MCP_SCOPES.join(" ")}`,
      403,
    );
  }
  if (
    config.mcp.allowedClientIds.length > 0 &&
    !config.mcp.allowedClientIds.includes(verified.clientId)
  ) {
    throw new McpAuthError("OAuth client is not allowed to use MCP", 403);
  }
  return {
    userId: verified.userId,
    credential: { kind: "oauth", clientId: verified.clientId },
  };
}

export function mcpChallenges(): string {
  const metadata = `${config.betterAuth.url.replace(/\/+$/, "")}/.well-known/oauth-protected-resource`;
  return `Bearer resource_metadata="${metadata}", scope="${MCP_SCOPES.join(" ")}"`;
}
