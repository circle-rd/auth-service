import { and, eq } from "drizzle-orm";
import { auth } from "../../auth.js";
import { db } from "../../db/index.js";
import { account, user as userTable } from "../../db/auth-schema.js";
import { ERR } from "../../errors.js";
import { verifyStoredPassword } from "../legacy-password.js";

/** A passwordless account must have signed in this recently to delete itself. */
const RECENT_SIGN_IN_MS = 5 * 60_000;

export interface ReauthInput {
  userId: string;
  sessionCreatedAt: Date;
  headers: Headers;
  password?: string;
  totpCode?: string;
}

// Deletion is irreversible: prove ownership with the password (or a recent sign-in), then TOTP when enabled.
export async function assertReauthenticated(input: ReauthInput): Promise<void> {
  const [credential] = await db
    .select({ password: account.password })
    .from(account)
    .where(
      and(
        eq(account.userId, input.userId),
        eq(account.providerId, "credential"),
      ),
    )
    .limit(1);

  if (credential?.password) {
    if (
      !input.password ||
      !(await verifyStoredPassword({
        hash: credential.password,
        password: input.password,
      }))
    ) {
      throw ERR.AUTH_017();
    }
  } else if (
    Date.now() - input.sessionCreatedAt.getTime() >
    RECENT_SIGN_IN_MS
  ) {
    throw ERR.AUTH_019();
  }

  const [owner] = await db
    .select({ twoFactorEnabled: userTable.twoFactorEnabled })
    .from(userTable)
    .where(eq(userTable.id, input.userId))
    .limit(1);
  if (owner?.twoFactorEnabled) {
    if (!input.totpCode) throw ERR.AUTH_018();
    try {
      await auth.api.verifyTOTP({
        headers: input.headers,
        body: { code: input.totpCode },
      });
    } catch {
      throw ERR.AUTH_018();
    }
  }
}
