/**
 * Accept a same-origin relative path and nothing else.
 *
 * A leading `//` makes the value protocol-relative, and browsers treat a
 * leading backslash like a slash — so `/\/evil.com` and `/\evil.com` would both
 * resolve to another origin. Either form would turn a `redirectTo` or a
 * back-to-sign-in link into an open redirect, so any backslash or whitespace is
 * rejected outright.
 */
export function safeRelativePath(value: unknown, fallback = "/"): string {
  if (typeof value !== "string") return fallback;
  if (!value.startsWith("/")) return fallback;
  if (value.startsWith("//")) return fallback;
  if (/[\\\s]/.test(value)) return fallback;
  return value;
}

/** The raw query string of a request URL, without the leading `?`. */
export function rawQueryString(url: string | undefined): string {
  if (!url || !url.includes("?")) return "";
  return url.split("?").slice(1).join("?");
}
