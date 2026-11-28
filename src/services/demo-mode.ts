/**
 * Platform-imposed warning for applications still in demo mode. It is added by
 * the server, never by the page or the e-mail template, so a custom template
 * cannot drop it. Kept free of database access so the renderers can use it.
 */

export const DEMO_BANNER_HTML =
  '<div role="status" style="position:sticky;top:0;z-index:1000;padding:6px 12px;background-color:#fef3c7;color:#92400e;font-family:system-ui,-apple-system,Segoe UI,Roboto,Arial,sans-serif;font-size:12px;font-weight:700;line-height:1.4;letter-spacing:0.12em;text-align:center;text-transform:uppercase;">DEMO MODE</div>';

export const DEMO_TEXT_NOTICE =
  "DEMO MODE - this application is not in production.";

/** Places the banner right after the opening `<body>` tag, or at the top. */
export function withDemoBanner(html: string): string {
  const bodyOpen = /<body\b[^>]*>/i.exec(html);
  if (!bodyOpen) return `${DEMO_BANNER_HTML}${html}`;
  const at = bodyOpen.index + bodyOpen[0].length;
  return `${html.slice(0, at)}${DEMO_BANNER_HTML}${html.slice(at)}`;
}
