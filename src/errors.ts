export interface ApiErrorBody {
  code: string;
  message: string;
  details?: unknown;
}

export class ApiError extends Error {
  constructor(
    public readonly statusCode: number,
    public readonly code: string,
    message: string,
    public readonly details?: unknown,
  ) {
    super(message);
    this.name = "ApiError";
  }

  toJSON(): { error: ApiErrorBody } {
    return {
      error: {
        code: this.code,
        message: this.message,
        ...(this.details !== undefined ? { details: this.details } : {}),
      },
    };
  }
}

// Codes are never renumbered or reused: a gap in a domain is a retired code.

// ── AUTH ────────────────────────────────────────────────────────────────────
export const ERR = {
  AUTH_001: (msg = "Missing or invalid authentication token") =>
    new ApiError(401, "AUTH_001", msg),
  AUTH_009: (msg = "Password too weak") => new ApiError(400, "AUTH_009", msg),
  AUTH_011: (msg = "Insufficient permissions") =>
    new ApiError(403, "AUTH_011", msg),
  AUTH_012: (
    msg = "Invalid, expired or already used registration invitation",
  ) => new ApiError(400, "AUTH_012", msg),
  AUTH_013: (msg = "An account already exists for this email") =>
    new ApiError(409, "AUTH_013", msg),
  AUTH_014: (
    msg = "This invitation was issued for a different email address",
  ) => new ApiError(403, "AUTH_014", msg),
  AUTH_015: (
    msg = "Verify your email address before accepting this invitation",
  ) => new ApiError(403, "AUTH_015", msg),
  AUTH_016: (msg = "Session not found") => new ApiError(404, "AUTH_016", msg),
  AUTH_017: (msg = "Password confirmation failed") =>
    new ApiError(403, "AUTH_017", msg),
  AUTH_018: (msg = "Second-factor confirmation failed") =>
    new ApiError(403, "AUTH_018", msg),
  AUTH_019: (msg = "A recent sign-in is required for this action") =>
    new ApiError(403, "AUTH_019", msg),

  // ── APP ───────────────────────────────────────────────────────────────────
  APP_001: (msg = "Invalid application data", details?: unknown) =>
    new ApiError(400, "APP_001", msg, details),
  APP_002: (msg = "Application not found") => new ApiError(404, "APP_002", msg),
  APP_003: (msg = "Application slug already exists") =>
    new ApiError(409, "APP_003", msg),
  APP_005: (msg = "User does not have access to this application") =>
    new ApiError(403, "APP_005", msg),
  APP_006: (msg = "Social provider not enabled for this application") =>
    new ApiError(403, "APP_006", msg),
  APP_007: (msg = "System applications cannot be deleted") =>
    new ApiError(403, "APP_007", msg),
  APP_008: (msg = "Demo application limit reached", details?: unknown) =>
    new ApiError(403, "APP_008", msg, details),
  APP_009: (msg = "This application is suspended by the platform") =>
    new ApiError(403, "APP_009", msg),

  // ── PERM ──────────────────────────────────────────────────────────────────
  PERM_001: (msg = "Invalid permission format") =>
    new ApiError(400, "PERM_001", msg),
  PERM_002: (msg = "Role not found") => new ApiError(404, "PERM_002", msg),
  PERM_003: (msg = "Permission not found") =>
    new ApiError(404, "PERM_003", msg),
  PERM_004: (msg = "Role name already exists in this application") =>
    new ApiError(409, "PERM_004", msg),
  PERM_005: (msg = "Permission already defined") =>
    new ApiError(409, "PERM_005", msg),
  PERM_006: (msg = "Cannot delete a role that is assigned to users") =>
    new ApiError(400, "PERM_006", msg),
  PERM_007: (msg = "This application may not grant that role") =>
    new ApiError(403, "PERM_007", msg),

  // ── SUB ───────────────────────────────────────────────────────────────────
  SUB_001: (msg = "Subscription plan not found") =>
    new ApiError(404, "SUB_001", msg),
  SUB_002: (msg = "User already has an active subscription") =>
    new ApiError(409, "SUB_002", msg),
  SUB_003: (msg = "Plan has active subscribers, cannot delete") =>
    new ApiError(400, "SUB_003", msg),
  SUB_005: (
    msg = "Self-service plan changes require Stripe to be configured",
  ) => new ApiError(403, "SUB_005", msg),
  SUB_007: (
    msg = "A paid subscription already exists for this application: change its plan instead",
  ) => new ApiError(409, "SUB_007", msg),
  SUB_008: (
    msg = "This user has no Stripe subscription for this application",
  ) => new ApiError(404, "SUB_008", msg),

  // ── CONS ──────────────────────────────────────────────────────────────────
  CONS_001: (msg = "Invalid key format") => new ApiError(400, "CONS_001", msg),
  CONS_002: (msg = "Value must be a finite number") =>
    new ApiError(400, "CONS_002", msg),
  CONS_003: (msg = "User and application combination not found") =>
    new ApiError(404, "CONS_003", msg),
  CONS_004: (msg = "Caller not authorized (requires client_credentials)") =>
    new ApiError(403, "CONS_004", msg),
  CONS_005: (msg = "Invalid consumption identifier", details?: unknown) =>
    new ApiError(400, "CONS_005", msg, details),

  // ── BIL ───────────────────────────────────────────────────────────────────
  BIL_001: (msg = "Billing is not configured") =>
    new ApiError(503, "BIL_001", msg),
  BIL_002: (msg = "Invalid billing configuration") =>
    new ApiError(400, "BIL_002", msg),
  BIL_003: (msg = "Metered usage limit reached") =>
    new ApiError(403, "BIL_003", msg),
  BIL_004: (msg = "The payment provider rejected the request") =>
    new ApiError(502, "BIL_004", msg),

  // ── WAL ───────────────────────────────────────────────────────────────────
  WAL_001: (msg = "Wallet account not found") =>
    new ApiError(404, "WAL_001", msg),
  WAL_002: (msg = "Insufficient credit balance", details?: unknown) =>
    new ApiError(402, "WAL_002", msg, details),
  WAL_003: (msg = "Idempotency key already used with different parameters") =>
    new ApiError(409, "WAL_003", msg),
  WAL_004: (msg = "Invalid wallet amount", details?: unknown) =>
    new ApiError(400, "WAL_004", msg, details),
  WAL_005: (msg = "Invalid pagination cursor") =>
    new ApiError(400, "WAL_005", msg),
  WAL_006: (msg = "Online payment is not configured") =>
    new ApiError(503, "WAL_006", msg),
  WAL_007: (msg = "Usage pricing is not configured") =>
    new ApiError(503, "WAL_007", msg),

  // ── USR ───────────────────────────────────────────────────────────────────
  USR_001: (msg = "User not found") => new ApiError(404, "USR_001", msg),
  USR_002: (msg = "Cannot delete the last superadmin") =>
    new ApiError(400, "USR_002", msg),
  USR_003: (msg = "Invalid user data", details?: unknown) =>
    new ApiError(400, "USR_003", msg, details),
  // ── ORG ──────────────────────────────────────────────────────────────────
  ORG_001: (msg = "Organization not found") =>
    new ApiError(404, "ORG_001", msg),
  ORG_002: (msg = "Organization slug already exists") =>
    new ApiError(409, "ORG_002", msg),
  ORG_003: (msg = "Invalid organization data", details?: unknown) =>
    new ApiError(400, "ORG_003", msg, details),
  ORG_004: (msg = "Member not found in organization") =>
    new ApiError(404, "ORG_004", msg),
  ORG_005: (msg = "User is already a member of this organization") =>
    new ApiError(409, "ORG_005", msg),
  ORG_006: (msg = "Domain verification is not configured") =>
    new ApiError(400, "ORG_006", msg),
  ORG_007: (msg = "DNS TXT record not found or does not match") =>
    new ApiError(400, "ORG_007", msg),
  ORG_008: (msg = "This domain is already verified by another organization") =>
    new ApiError(409, "ORG_008", msg),
  ORG_009: (msg = "Auto-enrollment requires a verified domain") =>
    new ApiError(400, "ORG_009", msg),
  ORG_010: (msg = "DNS lookup failed; try again") =>
    new ApiError(503, "ORG_010", msg),
  ORG_011: (msg = "The last owner of a team cannot leave it") =>
    new ApiError(409, "ORG_011", msg),
  ORG_012: (msg = "This operation is only available for teams") =>
    new ApiError(403, "ORG_012", msg),
  ORG_013: (msg = "Team quota reached") => new ApiError(403, "ORG_013", msg),
  ORG_014: (msg = "Invitation token is not valid") =>
    new ApiError(404, "ORG_014", msg),
  ORG_015: (msg = "This team is not public") =>
    new ApiError(403, "ORG_015", msg),
  ORG_016: (msg = "Only a team owner can change its visibility") =>
    new ApiError(403, "ORG_016", msg),
  ORG_017: (
    msg = "Only a platform administrator or the team owner can delete this team",
  ) => new ApiError(403, "ORG_017", msg),
  ORG_018: (msg = "You are not allowed to join this team") =>
    new ApiError(403, "ORG_018", msg),
  // ── RES ───────────────────────────────────────────────────────────────────
  RES_001: (msg = "Invalid resource data", details?: unknown) =>
    new ApiError(400, "RES_001", msg, details),
  // Uniform denial: never distinguishes unknown, unpublished or disabled.
  RES_002: (msg = "Resource not found") => new ApiError(404, "RES_002", msg),
  RES_003: (msg = "Resource key already exists") =>
    new ApiError(409, "RES_003", msg),
  RES_004: (msg = "Resource not available") =>
    new ApiError(404, "RES_004", msg),
  RES_005: (msg = "Invalid resource URI") => new ApiError(400, "RES_005", msg),
  RES_006: (msg = "Resource key is immutable once published") =>
    new ApiError(409, "RES_006", msg),
  RES_007: (msg = "Resource grant not found") =>
    new ApiError(404, "RES_007", msg),
  RES_008: (msg = "An active grant already exists for this subject") =>
    new ApiError(409, "RES_008", msg),
  RES_009: (msg = "Resource upstream reference is immutable once published") =>
    new ApiError(409, "RES_009", msg),
  RES_010: (msg = "Resource invitation is invalid, expired or already used") =>
    new ApiError(400, "RES_010", msg),
  RES_011: (
    msg = "Usage record is not attributable to this subject and plan",
  ) => new ApiError(400, "RES_011", msg),
  RES_012: (msg = "Usage record conflicts with an existing event") =>
    new ApiError(409, "RES_012", msg),
  RES_013: (msg = "Resource scheme still has resources") =>
    new ApiError(409, "RES_013", msg),
  RES_014: (
    msg = "Permission level is not supported by this resource scheme",
  ) => new ApiError(400, "RES_014", msg),
  RES_015: (msg = "Resource grant is no longer active") =>
    new ApiError(409, "RES_015", msg),
  // A 4xx other than 401/403/408/429 makes the gateway stop retrying the event.
  RES_016: (msg = "Usage event does not match a valid decision") =>
    new ApiError(400, "RES_016", msg),
  RES_017: (msg = "A username is required to declare this resource") =>
    new ApiError(400, "RES_017", msg),
  RES_018: (
    msg = "The username is the namespace of resources the account owns",
  ) => new ApiError(409, "RES_018", msg),
  RES_019: (msg = "The relay still serves this model") =>
    new ApiError(409, "RES_019", msg),
  RES_020: (msg = "Only a revoked or expired grant can be deleted") =>
    new ApiError(409, "RES_020", msg),
  RES_023: (msg = "Provider attribution is not supported for this resource") =>
    new ApiError(400, "RES_023", msg),
  RES_024: (msg = "The provider is not the owner of this resource") =>
    new ApiError(403, "RES_024", msg),

  // ── KEY ───────────────────────────────────────────────────────────────────
  KEY_001: (msg = "Malformed, unknown or revoked gateway key") =>
    new ApiError(401, "KEY_001", msg),
  KEY_002: (msg = "Gateway key not found") => new ApiError(404, "KEY_002", msg),
  KEY_003: (msg = "Invalid gateway key payload") =>
    new ApiError(400, "KEY_003", msg),
  KEY_004: (
    msg = "Gateway key admission failed: membership, application or organization",
  ) => new ApiError(403, "KEY_004", msg),
  KEY_005: (msg = "Active gateway key limit reached") =>
    new ApiError(409, "KEY_005", msg),

  // ── MCP ───────────────────────────────────────────────────────────────────
  MCP_001: (msg = "Invalid, expired or revoked MCP key") =>
    new ApiError(401, "MCP_001", msg),
  MCP_002: (msg = "No MCP key exists for this account") =>
    new ApiError(404, "MCP_002", msg),

  // ── SRV ───────────────────────────────────────────────────────────────────
  SRV_001: (msg = "Internal server error") => new ApiError(500, "SRV_001", msg),
  SRV_002: (msg = "Service temporarily unavailable") =>
    new ApiError(503, "SRV_002", msg),
  SRV_003: (msg = "Database error") => new ApiError(500, "SRV_003", msg),
  SRV_004: (msg = "LLM gateway unavailable") =>
    new ApiError(502, "SRV_004", msg),

  // ── MAIL ──────────────────────────────────────────────────────────────────
  MAIL_002: (msg = "Mail transport failure", details?: unknown) =>
    new ApiError(502, "MAIL_002", msg, details),
  MAIL_003: (msg = "Too many email requests, please retry later") =>
    new ApiError(429, "MAIL_003", msg),

  // ── RATE ──────────────────────────────────────────────────────────────────
  RATE_001: (msg = "Too many authentication attempts, please retry later") =>
    new ApiError(429, "RATE_001", msg),
} as const;
