/**
 * Platform-imposed warning for applications still in demo mode. It is added by
 * the server, never by the page or the e-mail template, so a custom template
 * cannot drop it. Kept free of database access so the renderers can use it.
 */

const DEMO_BANNER_TEXT = "DEMO MODE";
const DEMO_BANNER_SHARED_STYLE =
  "z-index:1000;padding:6px 12px;background-color:#fef3c7;color:#92400e;font-family:system-ui,-apple-system,Segoe UI,Roboto,Arial,sans-serif;font-size:12px;font-weight:700;line-height:1.4;letter-spacing:0.12em;text-align:center;text-transform:uppercase;";
const renderDemoBanner = (placementStyle: string): string =>
  `<div role="status" style="${placementStyle}${DEMO_BANNER_SHARED_STYLE}">${DEMO_BANNER_TEXT}</div>`;

export const DEMO_BANNER_HTML = renderDemoBanner("position:sticky;top:0;");
const DEMO_LOGIN_BANNER_HTML = renderDemoBanner(
  "position:relative;display:block;width:100%;box-sizing:border-box;",
);

export const DEMO_TEXT_NOTICE =
  "DEMO MODE - this application is not in production.";

export function withDemoBanner(html: string): string {
  const bodyOpen = /<body\b[^>]*>/i.exec(html);
  if (!bodyOpen) return `${DEMO_BANNER_HTML}${html}`;
  const at = bodyOpen.index + bodyOpen[0].length;
  return `${html.slice(0, at)}${DEMO_BANNER_HTML}${html.slice(at)}`;
}

export function withDemoBannerAfterSubtitle(html: string): string {
  const subtitle =
    /<(p|div|span)\b(?=[^>]*(?:\bclass\s*=\s*["'][^"']*\bsubtitle\b[^"']*["']|\bid\s*=\s*["'][^"']*\bsubtitle\b[^"']*["']))[^>]*>[\s\S]*?<\/\1>/i.exec(
      html,
    );
  if (!subtitle) return withDemoBanner(html);
  let at = subtitle.index + subtitle[0].length;
  const authHeaderStart = html.lastIndexOf(
    'class="auth-header"',
    subtitle.index,
  );
  if (authHeaderStart >= 0) {
    const authHeaderEnd = html.indexOf("</div>", at);
    if (authHeaderEnd >= 0) at = authHeaderEnd + "</div>".length;
  }
  return `${html.slice(0, at)}${DEMO_LOGIN_BANNER_HTML}${html.slice(at)}`;
}
