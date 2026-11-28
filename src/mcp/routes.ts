import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import { generateId } from "better-auth";
import { config } from "../config.js";
import { db } from "../db/index.js";
import { oauthResource } from "../db/auth-schema.js";
import { invalidateAudiencesCache } from "../services/oauth-tokens.js";
import {
  authenticateMcpRequest,
  mcpChallenges,
  McpAuthError,
  MCP_SCOPES,
} from "./auth.js";
import { createMcpServer } from "./server.js";

function applyCors(req: FastifyRequest, reply: FastifyReply): void {
  reply.raw.setHeader("Access-Control-Allow-Origin", req.headers.origin ?? "*");
  reply.raw.setHeader("Vary", "Origin");
  reply.raw.setHeader(
    "Access-Control-Allow-Methods",
    "POST, GET, DELETE, OPTIONS",
  );
  reply.raw.setHeader(
    "Access-Control-Allow-Headers",
    "Authorization, Content-Type, MCP-Protocol-Version, Mcp-Session-Id, Last-Event-ID",
  );
  reply.raw.setHeader(
    "Access-Control-Expose-Headers",
    "WWW-Authenticate, Mcp-Session-Id",
  );
}

function protectedResourceMetadata() {
  const issuer = config.betterAuth.url.replace(/\/+$/, "");
  return {
    resource: config.mcp.resourceUrl,
    authorization_servers: [issuer],
    scopes_supported: MCP_SCOPES,
    bearer_methods_supported: ["header"],
    resource_name: "auth-service MCP",
  };
}

export async function mcpRoutes(fastify: FastifyInstance): Promise<void> {
  // MCP is an RFC 8707 protected resource. Register it so clients may request
  // an access token whose audience is the MCP endpoint.
  await db
    .insert(oauthResource)
    .values({
      id: generateId(),
      identifier: config.mcp.resourceUrl,
      name: "auth-service MCP",
    })
    .onConflictDoNothing();
  invalidateAudiencesCache();

  // RFC 9728 — clients discover the authorization server from the 401 challenge.
  const metadataHandler = async (_req: FastifyRequest, reply: FastifyReply) => {
    reply.header("Cache-Control", "public, max-age=300");
    reply.header("Access-Control-Allow-Origin", "*");
    await reply.send(protectedResourceMetadata());
  };
  fastify.get("/.well-known/oauth-protected-resource", metadataHandler);
  fastify.get("/.well-known/oauth-protected-resource/mcp", metadataHandler);

  // Stateless Streamable HTTP: one MCP server per request, no session to keep.
  fastify.post("/mcp", async (req, reply) => {
    applyCors(req, reply);
    try {
      const actor = await authenticateMcpRequest(req.headers.authorization);
      const server = createMcpServer(actor);
      const transport = new StreamableHTTPServerTransport({
        sessionIdGenerator: undefined,
        enableJsonResponse: true,
      });
      await server.connect(transport);
      reply.hijack();
      try {
        await transport.handleRequest(req.raw, reply.raw, req.body);
      } finally {
        await transport.close();
        await server.close();
      }
    } catch (err) {
      if (err instanceof McpAuthError) {
        reply
          .status(err.statusCode)
          .header("WWW-Authenticate", mcpChallenges())
          .send({
            error: {
              code: err.statusCode === 401 ? "AUTH_001" : "AUTH_011",
              message: err.message,
            },
          });
        return;
      }
      throw err;
    }
  });

  fastify.delete("/mcp", async (req, reply) => {
    applyCors(req, reply);
    try {
      await authenticateMcpRequest(req.headers.authorization);
    } catch (err) {
      if (err instanceof McpAuthError) {
        reply
          .status(err.statusCode)
          .header("WWW-Authenticate", mcpChallenges())
          .send({
            error: {
              code: err.statusCode === 401 ? "AUTH_001" : "AUTH_011",
              message: err.message,
            },
          });
        return;
      }
      throw err;
    }
    // Stateless mode has no session to terminate.
    await reply.status(204).send();
  });

  fastify.get("/mcp", async (req, reply) => {
    applyCors(req, reply);
    reply.header("Allow", "POST, DELETE, OPTIONS");
    await reply.status(405).send({
      error: { code: "SRV_001", message: "SSE is not enabled; use POST" },
    });
  });

  fastify.options("/mcp", async (req, reply) => {
    applyCors(req, reply);
    await reply.status(204).send();
  });
}
