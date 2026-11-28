import { eq } from "drizzle-orm";
import { config } from "../config.js";
import { db } from "../db/index.js";
import { user as userTable } from "../db/auth-schema.js";
import { verifyBearerAccessToken } from "../services/oauth-tokens.js";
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

export interface McpActor {
  userId: string;
  role: string | null;
  clientId: string;
}

/**
 * Authenticate an MCP request. Only a user-bound JWT access token minted for
 * the MCP resource is accepted: the resource-server audience check prevents a
 * token issued for another application from being replayed here, and opaque
 * tokens are refused because they carry no verifiable audience.
 */
export async function authenticateMcpRequest(
  authorization: string | undefined,
): Promise<McpActor> {
  const token = authorization?.match(/^Bearer\s+(.+)$/i)?.[1]?.trim();
  if (!token) throw new McpAuthError("Missing bearer token", 401);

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

  const [user] = await db
    .select({ role: userTable.role })
    .from(userTable)
    .where(eq(userTable.id, verified.userId))
    .limit(1);
  if (!user) throw new McpAuthError("User not found", 401);
  if (!hasAnyRole(user.role, DEVELOPER_ROLES)) {
    throw new McpAuthError("Developer or administrator role required", 403);
  }

  return {
    userId: verified.userId,
    role: user.role,
    clientId: verified.clientId,
  };
}

export function mcpChallenges(): string {
  const metadata = `${config.betterAuth.url.replace(/\/+$/, "")}/.well-known/oauth-protected-resource`;
  return `Bearer resource_metadata="${metadata}", scope="${MCP_SCOPES.join(" ")}"`;
}
