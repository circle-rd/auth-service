# Strix audit brief — auth-service (read-only)

You are performing a security **audit** of this repository. This is a
read-only white-box review: do **not** modify, create, or delete any file.
Do not apply patches. Findings belong in the report only.

## Scope

In scope — code we own and can change:

- `src/routes/**` — all HTTP endpoints, especially public ones and
  everything under `src/routes/admin/**`.
- `src/middleware.ts` (or `src/middleware/**`) — auth, role, rate-limit,
  CORS, and session handling.
- `src/services/**` — business logic, Stripe, email, claims, wallet,
  entitlements, resource sharing.
- `src/db/schema.ts` — data model, ownership/tenant columns and relations
  used to scope access.
- `src/auth.ts`, `src/config.ts`, `src/errors.ts`, `src/server.ts`,
  `src/bootstrap.ts` — BetterAuth configuration (OAuth, session, trusted
  origins), configuration handling, error serialization, startup invariants.
- `litellm/*.py`, `litellm/*.yaml` — our LiteLLM gateway hooks and config
  (custom auth, wallet, entitlements, autoroute, resource discovery/usage).
- `frontend/**` — the Vue 3 SPA (auth flows, token handling, XSS sinks).
- `deploy/**`, `docker-compose.yml`, `Dockerfile` — only insofar as they
  expose ports, mount secrets, or weaken isolation of the service itself.

Out of scope — do not review, do not report findings against:

- Any third-party application or library, including but not limited to
  BetterAuth, LiteLLM (the proxy itself), Fastify, Drizzle ORM, Vue,
  Tailwind, Stripe SDK, PostgreSQL.
- Code under `node_modules/**`, `dist/**`, `frontend-dist/**`, `coverage/**`.
- Vulnerabilities whose root cause is inside a dependency (e.g. a CVE in
  BetterAuth). Report only flaws in **our** implementation: how we call,
  configure, extend, or rely on those libraries.
- Issues in generated files (`drizzle/**` migrations are reviewed only for
  data-exposure of sensitive columns, nothing else).

## Threat model and priority risks

Assume the attacker may be:

1. An unauthenticated remote user reaching public endpoints.
2. An authenticated low-privilege user manipulating any input the server
   accepts (body, query, headers, cookies, path params, webhook payloads).

Highest priority, in order:

1. **Authentication / session bypass** — missing or weak enforcement on any
   route, role confusion, session fixation, token forgery, JWT/JWKS
   mishandling, OAuth/OIDC protocol flaws in our implementation (authorize,
   token, userinfo, discovery, device flow, redirect_uri handling, state/
   nonce validation, PKCE).
2. **Access control on shared resources** — any path where one user can
   read, list, claim, modify, or delete resources shared by or owned by
   another user (IDOR/BOLA), including wallet, entitlements, resource
   grants, applications, organizations, teams, subscriptions, API keys.
   Verify every query that fetches a shared resource also enforces
   ownership/grant checks.
3. **Denial of service on authentication** — missing/weak rate limiting,
   expensive or unbounded work pre-auth (password hashing with attacker-
   chosen cost, enumeration via timing/error differences, resource
   exhaustion in token endpoints, SMTP/OTP abuse).
4. **Website impersonation / token theft** — XSS in the frontend or in
   email templates we render, open redirects, OAuth redirect_uri/client
   validation gaps, clickjacking, CSRF on state-changing routes, content
   sniffing, leaking tokens in URLs/logs/error messages, missing
   cookie/security headers.

Also review: SSRF (webhook URLs, discovery, templates), injection (SQL via
raw `sql\`\`` usage, command injection, SSTI in templates), mass assignment,
insecure direct object references, secrets handling, and verbose error
responses.

## Method

- Trace every HTTP entry point (route definition → Zod validation → service
  → DB query) and record the trust boundary crossing.
- For each shared-resource access, identify the exact authorization check;
  if absent or bypassable, that is a finding.
- Prefer confirmed, reproducible findings (HTTP request/response, or a
  precise code path) over speculation. PoC or a concrete exploit sketch is
  expected for high/critical findings.
- Map each finding to OWASP Top 10 / CWE and assign a CVSS-style severity.
- If you cannot reach a conclusion for an area, say so explicitly instead of
  inventing certainty.

## Output

- Findings only for in-scope code. Preface each finding with the file and
  line(s).
- Do not report missing hardening that is already documented as intentional
  in `AGENTS.md` / `docs-site/` (e.g. accepted risks with recorded exceptions).
- Keep false positives low: when unsure, mark the finding "needs manual
  review" rather than asserting exploitability.
