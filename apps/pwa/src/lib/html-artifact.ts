// DESKTOP-HTML-ARTIFACT-WIDGET (대표 12-08 22:0x «the final report as an HTML page, shown right in the chat widget or in the
// browser beside it») — the pure half of the chat's HTML report card: which addresses are an HTML report, the preview frame's
// sandbox, and where «Open beside chat» goes. The card is components/chat/blocks/HtmlArtifactCard.tsx.
//
// Safety: an HTML report is somebody's page. The preview frame runs its scripts (charts) but never gets the app's origin —
// no allow-same-origin, so it cannot read the daemon's API, the person's storage or the chat around it. The daemon also
// serves an organ's own .html with `Content-Security-Policy: sandbox allow-scripts` (src/work-canvas/work-canvas-api.ts).

/** The preview frame's sandbox: scripts and links that open a new window — never allow-same-origin, never top navigation. */
export const HTML_PREVIEW_SANDBOX = 'allow-scripts allow-popups allow-popups-to-escape-sandbox';

/** An organ's own file on the daemon (work-canvas artifacts route) — same shape the daemon accepts. */
const ARTIFACT_FILE = /^\/v1\/artifacts\/[a-f0-9]{16}\/file$/;
const HTML_PATH = /\.html?$/i;

function httpUrl(value: string): URL | null {
  try {
    const url = new URL(value.trim());
    return url.protocol === 'http:' || url.protocol === 'https:' ? url : null;
  } catch { return null; }
}

/** An address a person or tool wrote that is an HTML page: an http(s) address whose path ends in .html/.htm. */
export function htmlHref(value: string): string | null {
  const url = httpUrl(value);
  return url && HTML_PATH.test(url.pathname) ? value.trim() : null;
}

/** A chat paragraph that is the report itself: one link whose text IS its address (an autolink), or one plain-text address.
 *  A titled link («[Search result](…/page.html)») is a link the answer cites, not a report — null. */
export function paragraphHtmlHref(p: { link?: { href?: string; text: string }; text?: string }): string | null {
  if (p.link) return p.link.href && p.link.text.trim() === p.link.href.trim() ? htmlHref(p.link.href) : null;
  return typeof p.text === 'string' ? htmlHref(p.text) : null;
}

/** What the preview frame may load: an http(s) address or the daemon's own artifact file path. Anything else → null. */
export function htmlFrameSrc(href: string): string | null {
  const trimmed = href.trim();
  if (ARTIFACT_FILE.test(trimmed)) return trimmed;
  return httpUrl(trimmed) ? trimmed : null;
}

/** The card's label: the given title, else the address's last path part (an artifact file without a title: «report.html»). */
export function htmlName(href: string, title?: string): string {
  if (title && title.trim()) return title.trim();
  if (ARTIFACT_FILE.test(href.trim())) return 'report.html';
  try {
    const last = decodeURIComponent(new URL(href).pathname.split('/').filter(Boolean).at(-1) ?? '');
    if (last) return last;
    return new URL(href).host;
  } catch { return 'report.html'; }
}

export type BesideTarget =
  /** The app's own file (owner credential): the side panel beside the chat shows it (the desktop's side browser has no credential). */
  | { kind: 'side-panel' }
  /** A web page in the desktop app: its built-in side browser beside the chat (main.ts window-open handler · open-in-browser). */
  | { kind: 'side-browser'; url: string }
  /** A web page in a browser tab: a new tab. */
  | { kind: 'new-tab'; url: string };

/** Where «Open beside chat» goes for this address. `origin` = the app page's origin. Any other page — the app's origin
 *  included — is a web page: the side browser (desktop) or a new tab. */
export function besideTarget(href: string, opts: { desktop: boolean; origin: string }): BesideTarget {
  const trimmed = href.trim();
  // Only the daemon's own artifact file (owner credential, relative or on the app's origin) stays in the app's side panel.
  let own = ARTIFACT_FILE.test(trimmed);
  const url = httpUrl(trimmed);
  if (url && url.origin === opts.origin && ARTIFACT_FILE.test(url.pathname) && !url.search) own = true;
  if (own || !url) return { kind: 'side-panel' };
  return opts.desktop
    ? { kind: 'side-browser', url: `elanous://open-in-browser?url=${encodeURIComponent(url.href)}` }
    : { kind: 'new-tab', url: url.href };
}

const HTML_MIME = /^text\/html\b/i;

/**
 * The HTML reports a tool's output names explicitly: an MCP content item — `resource_link` or embedded `resource` — whose
 * mimeType is text/html, with an http(s) uri. Any other object (a search hit, even one that carries a text/html mime) is not
 * a report the turn made — it stays text.
 * MCP App UI resources (`ui://…`) are the app frame's business and never match (not http(s)).
 */
export function mcpResultHtmls(raw: unknown): Array<{ href: string; title?: string }> {
  const found: Array<{ href: string; title?: string }> = [];
  const visit = (node: unknown, depth: number): void => {
    if (depth > 5 || !node || typeof node !== 'object') return;
    if (Array.isArray(node)) { node.forEach((item) => visit(item, depth + 1)); return; }
    const rec = node as Record<string, unknown>;
    // MCP content items only: a `resource_link`, or an embedded `resource` ({ type: 'resource', resource: { uri, mimeType } }).
    const item = rec.type === 'resource_link' ? rec
      : rec.type === 'resource' && rec.resource && typeof rec.resource === 'object' ? rec.resource as Record<string, unknown> : null;
    const mime = item && typeof item.mimeType === 'string' ? item.mimeType : undefined;
    const address = item && typeof item.uri === 'string' && httpUrl(item.uri) ? item.uri : undefined;
    if (item && mime && HTML_MIME.test(mime) && address) {
      const titled = [item.title, item.name].find((v) => typeof v === 'string' && v.trim()) as string | undefined;
      if (!found.some((f) => f.href === address)) found.push({ href: address, ...(titled ? { title: titled } : {}) });
      return;
    }
    Object.values(rec).forEach((item) => visit(item, depth + 1));
  };
  visit(raw, 0);
  return found;
}
