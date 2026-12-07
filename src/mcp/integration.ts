export const MCP_LANGUAGES = ["typescript", "python", "rust", "other"] as const;

export type McpLanguage = (typeof MCP_LANGUAGES)[number];
export type McpClientType = "spa" | "backend";

export interface SdkIntegration {
  language: Exclude<McpLanguage, "other">;
  package: string;
  install: string;
  docsUrl: string;
}

export const SDK_INTEGRATIONS: readonly SdkIntegration[] = [
  {
    language: "typescript",
    package: "@circle-rd/auth-ai",
    install: "npm install @circle-rd/auth-ai",
    docsUrl: "https://docs.circle-cyber.com/auth-ai/typescript/",
  },
  {
    language: "python",
    package: "auth-ai",
    install: "pip install auth-ai",
    docsUrl: "https://docs.circle-cyber.com/auth-ai/python/",
  },
  {
    language: "rust",
    package: "auth-ai",
    install: "cargo add auth-ai",
    docsUrl: "https://docs.circle-cyber.com/auth-ai/rust/",
  },
];

export interface IntegrationInput {
  language: McpLanguage;
  clientType: McpClientType;
  issuer: string;
  clientId: string;
  clientSecret: string | null;
  redirectUris: string[];
  scopes: string[];
}

export interface IntegrationConfig {
  language: McpLanguage;
  sdk: SdkIntegration | null;
  env: Record<string, string>;
  snippet: string;
}

/**
 * Configuration a client copies to wire the created application. Secrets are
 * included only for confidential (backend) clients; a SPA never receives one.
 */
export function buildIntegration(input: IntegrationInput): IntegrationConfig {
  const sdk =
    SDK_INTEGRATIONS.find((entry) => entry.language === input.language) ?? null;
  const redirectUri = input.redirectUris[0] ?? "";
  const secret =
    input.clientType === "backend" ? (input.clientSecret ?? "") : null;

  if (input.language === "typescript") {
    const env: Record<string, string> = {
      AUTH_ISSUER: input.issuer,
      AUTH_CLIENT_ID: input.clientId,
      AUTH_REDIRECT_URI: redirectUri,
      AUTH_SCOPES: input.scopes.join(" "),
      ...(secret !== null ? { AUTH_CLIENT_SECRET: secret } : {}),
    };
    if (input.clientType === "spa") {
      env.VITE_AUTH_URL = input.issuer;
      env.VITE_AUTH_CLIENT_ID = input.clientId;
      env.VITE_AUTH_REDIRECT_URI = redirectUri;
    }
    return {
      language: input.language,
      sdk,
      env,
      snippet: [
        "const authConfig = {",
        `  issuer: "${input.issuer}",`,
        `  clientId: "${input.clientId}",`,
        `  redirectUri: "${redirectUri}",`,
        `  scopes: ${JSON.stringify(input.scopes)},`,
        input.clientType === "backend"
          ? "  clientSecret: process.env.AUTH_CLIENT_SECRET,"
          : "  // public client: PKCE, no client secret",
        "};",
      ].join("\n"),
    };
  }

  if (input.language === "python") {
    const env: Record<string, string> = {
      AUTH_ISSUER: input.issuer,
      AUTH_CLIENT_ID: input.clientId,
      AUTH_REDIRECT_URI: redirectUri,
      AUTH_SCOPES: input.scopes.join(" "),
      ...(secret !== null ? { AUTH_CLIENT_SECRET: secret } : {}),
    };
    return {
      language: input.language,
      sdk,
      env,
      snippet: [
        "auth_config = {",
        `    "issuer": "${input.issuer}",`,
        `    "client_id": "${input.clientId}",`,
        `    "redirect_uri": "${redirectUri}",`,
        `    "scopes": ${JSON.stringify(input.scopes)},`,
        secret !== null
          ? '    "client_secret": os.environ["AUTH_CLIENT_SECRET"],'
          : "",
        "}",
      ]
        .filter(Boolean)
        .join("\n"),
    };
  }

  if (input.language === "rust") {
    const env: Record<string, string> = {
      AUTH_ISSUER: input.issuer,
      AUTH_CLIENT_ID: input.clientId,
      AUTH_REDIRECT_URI: redirectUri,
      AUTH_SCOPES: input.scopes.join(" "),
      ...(secret !== null ? { AUTH_CLIENT_SECRET: secret } : {}),
    };
    return {
      language: input.language,
      sdk,
      env,
      snippet: [
        "AuthClientConfig {",
        `    issuer: "${input.issuer}".into(),`,
        `    client_id: "${input.clientId}".into(),`,
        `    redirect_uri: "${redirectUri}".into(),`,
        `    scopes: vec![${input.scopes.map((scope) => `"${scope}"`).join(", ")}],`,
        secret !== null
          ? '    client_secret: Some(std::env::var("AUTH_CLIENT_SECRET")?),'
          : "    client_secret: None, // public client: PKCE",
        "}",
      ].join("\n"),
    };
  }

  return {
    language: "other",
    sdk: null,
    env: {
      AUTH_ISSUER: input.issuer,
      AUTH_CLIENT_ID: input.clientId,
      AUTH_REDIRECT_URI: redirectUri,
      AUTH_SCOPES: input.scopes.join(" "),
      ...(secret !== null ? { AUTH_CLIENT_SECRET: secret } : {}),
    },
    snippet: [
      `issuer: ${input.issuer}`,
      `client_id: ${input.clientId}`,
      `redirect_uri: ${redirectUri}`,
      `scopes: ${input.scopes.join(" ")}`,
      "authorization_code + PKCE",
    ].join("\n"),
  };
}
