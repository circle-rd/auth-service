/**
 * Fixtures shared by the relay-facing machine tests: accounts that carry a
 * username, confidential machine clients and device-flow user tokens.
 */
import { eq } from "drizzle-orm";
import { config } from "../../config.js";
import { db } from "../../db/index.js";
import { user as userTable } from "../../db/auth-schema.js";
import { signUpAndSignIn, type AuthServerHandle } from "./server.js";

export interface Actor {
  id: string;
  cookie: string;
}

/** Sign up, then set the role and username the test needs. */
export async function signInAs(
  handle: AuthServerHandle,
  email: string,
  role: "user" | "superadmin",
  username: string | null,
): Promise<Actor> {
  const { cookie } = await signUpAndSignIn(handle, {
    email,
    password: "Password123!",
    name: email,
  });
  await db
    .update(userTable)
    .set({ role, username })
    .where(eq(userTable.email, email));
  const [row] = await db
    .select({ id: userTable.id })
    .from(userTable)
    .where(eq(userTable.email, email));
  if (!row) throw new Error(`no account was created for ${email}`);
  return { id: row.id, cookie };
}

export function form(values: Record<string, string>): {
  headers: Record<string, string>;
  payload: string;
} {
  return {
    headers: { "content-type": "application/x-www-form-urlencoded" },
    payload: new URLSearchParams(values).toString(),
  };
}

/**
 * Create a confidential application with the given machine scopes and return a
 * `client_credentials` access token for it.
 */
export async function createMachineClient(
  handle: AuthServerHandle,
  admin: Actor,
  slug: string,
  scopes: readonly string[],
): Promise<string> {
  const created = await handle.app.inject({
    method: "POST",
    url: "/api/admin/applications",
    headers: {
      cookie: admin.cookie,
      "content-type": "application/json",
    },
    payload: JSON.stringify({
      name: slug,
      slug,
      allowedResources: [config.betterAuth.url],
    }),
  });
  if (created.statusCode !== 201) {
    throw new Error(`application ${slug}: ${created.statusCode}`);
  }
  const application = created.json().application as { id: string };
  const granted = await handle.app.inject({
    method: "PUT",
    url: `/api/admin/applications/${application.id}/machine-scopes`,
    headers: {
      cookie: admin.cookie,
      "content-type": "application/json",
    },
    payload: JSON.stringify({ scopes }),
  });
  if (granted.statusCode !== 200) {
    throw new Error(`machine scopes for ${slug}: ${granted.statusCode}`);
  }
  const clientSecret = created.json().clientSecret as string;
  const token = await handle.app.inject({
    method: "POST",
    url: "/api/auth/oauth2/token",
    headers: {
      "content-type": "application/x-www-form-urlencoded",
      authorization:
        "Basic " + Buffer.from(`${slug}:${clientSecret}`).toString("base64"),
    },
    payload: `grant_type=client_credentials&scope=${scopes.join(" ")}`,
  });
  if (token.statusCode !== 200) {
    throw new Error(`client_credentials for ${slug}: ${token.statusCode}`);
  }
  return token.json().access_token as string;
}

/**
 * Run the device grant the GPU SDK uses and return the user access token
 * the relay forwards to auth-service.
 */
export async function userRelayToken(
  handle: AuthServerHandle,
  actor: Actor,
  relayUrl: string,
): Promise<string> {
  const clientId = config.gpu.sdkClientId;
  if (!clientId) {
    throw new Error("GPU_SDK_CLIENT_ID must be set to use the GPU SDK device flow");
  }
  const code = await handle.app.inject({
    method: "POST",
    url: "/api/auth/device/code",
    ...form({
      client_id: clientId,
      scope: "openid profile offline_access gpu:execute",
      resource: relayUrl,
    }),
  });
  if (code.statusCode !== 200) {
    throw new Error(`device code: ${code.statusCode}`);
  }
  const grant = code.json<{ device_code: string; user_code: string }>();
  const verify = await handle.app.inject({
    method: "GET",
    url: `/api/auth/device?user_code=${encodeURIComponent(grant.user_code)}`,
    headers: { cookie: actor.cookie },
  });
  if (verify.statusCode !== 200) {
    throw new Error(`device verification: ${verify.statusCode}`);
  }
  const approve = await handle.app.inject({
    method: "POST",
    url: "/api/auth/device/approve",
    headers: { cookie: actor.cookie, "content-type": "application/json" },
    payload: { userCode: grant.user_code },
  });
  if (approve.statusCode !== 200) {
    throw new Error(`device approval: ${approve.statusCode}`);
  }
  const token = await handle.app.inject({
    method: "POST",
    url: "/api/auth/oauth2/token",
    ...form({
      grant_type: "urn:ietf:params:oauth:grant-type:device_code",
      device_code: grant.device_code,
      client_id: clientId,
    }),
  });
  if (token.statusCode !== 200) {
    throw new Error(`device token: ${token.statusCode}`);
  }
  return token.json().access_token as string;
}
