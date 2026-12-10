// DESKTOP-HTML-WIDGET-BESIDE-SAME-IFRAME — pure fallback resolution & srcdoc CORS detection for HtmlArtifactCard.
// Supports: (E1) detecting same-origin JSON fetch CORS failures inside opaque-origin srcdoc previews and falling
// back to the address frame or daemon snapshot instead of leaving an empty card; and (E2) showing a CORS-refused
// web page inline by address when framing is allowed, or rendering an explicit notice when framing is refused.

export const SRCDOC_CORS_MESSAGE_KEY = 'elanousHtmlCorsFallback';

export interface HtmlReadResponse {
  readonly ok: boolean;
  readonly status: number;
  readonly contentType: string | null;
  text(): Promise<string>;
}

export type HtmlReadPort = (href: string, signal: AbortSignal) => Promise<HtmlReadResponse>;
export type FrameProbePort = (href: string, signal: AbortSignal) => Promise<boolean>;

export type FallbackRenderPlan =
  | { readonly kind: 'frame'; readonly src: string; readonly reason?: string }
  | { readonly kind: 'srcdoc'; readonly src: string; readonly srcdoc: string }
  | { readonly kind: 'snapshot'; readonly src: string; readonly snapshotSrc: string; readonly reason: string }
  | { readonly kind: 'unavailable'; readonly src?: string; readonly reason: string };

const ARTIFACT_FILE_RE = /^\/v1\/artifacts\/([a-f0-9]{16})\/file$/;
const HTML_MIME_RE = /^text\/html\b|^application\/xhtml/i;
const DEFAULT_READ_TIMEOUT_MS = 5_000;

const escapeAttr = (value: string): string =>
  value.replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;');

/** Daemon screenshot endpoint for a local artifact file, or null for external web pages (no SSRF surface). */
export function snapshotPathForArtifact(href: string, origin: string): string | null {
  const trimmed = href.trim();
  const localMatch = ARTIFACT_FILE_RE.exec(trimmed);
  if (localMatch) return `/v1/artifacts/${localMatch[1]}/snapshot`;
  try {
    const url = new URL(trimmed);
    const pathMatch = ARTIFACT_FILE_RE.exec(url.pathname);
    if (pathMatch && url.origin === origin && !url.search) {
      return `/v1/artifacts/${pathMatch[1]}/snapshot`;
    }
  } catch {
    // Non-absolute href cannot resolve against origin.
  }
  return null;
}

/** Resolve the <base href> inserted into srcdoc so relative links & fetches resolve against the report's origin. */
export function resolveBaseHref(href: string, origin: string): string {
  try {
    return new URL(href.trim(), origin || undefined).href;
  } catch {
    return href.trim();
  }
}

/** Inject <base href> plus a lightweight detector that notifies the card when a same-origin fetch fails under CORS. */
export function injectSrcdocCorsGuard(html: string, opts: { readonly base: string; readonly token: string }): string {
  const headSnippet = `<base href="${escapeAttr(opts.base)}">`
    + `<script>(function(){var tok=${JSON.stringify(opts.token)},base=${JSON.stringify(opts.base)};`
    + `var bo='';try{bo=new URL(base).origin;}catch(e){}`
    + `function isSameOriginJson(u){try{var p=new URL(String(u||''),base);return p.origin===bo&&/\\.json(?:$|[?#])|\\/api\\//i.test(p.pathname);}catch(e){return false;}}`
    + `function notify(why){try{parent.postMessage({${SRCDOC_CORS_MESSAGE_KEY}:true,reason:why,token:tok},'*');}catch(e){}}`
    + `var origFetch=window.fetch;`
    + `if(typeof origFetch==='function'){window.fetch=function(input,init){`
    + `var u=typeof input==='string'?input:(input&&input.url)||'';`
    + `return origFetch.apply(this,arguments).catch(function(err){if(isSameOriginJson(u))notify('srcdoc-same-origin-cors');throw err;});};}`
    + `addEventListener('unhandledrejection',function(ev){var msg=String(ev&&ev.reason||'');if(/cors|failed to fetch|networkerror/i.test(msg))notify('srcdoc-same-origin-cors');});`
    + `})();</script>`;

  const headMatch = /<head(\s[^>]*)?>/i.exec(html);
  if (headMatch) {
    const idx = headMatch.index + headMatch[0].length;
    return html.slice(0, idx) + headSnippet + html.slice(idx);
  }
  const doctypeMatch = /^\s*<!doctype[^>]*>/i.exec(html);
  if (doctypeMatch) {
    const idx = doctypeMatch.index + doctypeMatch[0].length;
    return html.slice(0, idx) + headSnippet + html.slice(idx);
  }
  return headSnippet + html;
}

/** Validate a postMessage payload sent by our own srcdoc CORS detector. */
export function isSrcdocCorsFallbackEvent(data: unknown, token: string): { readonly reason: string } | null {
  if (!data || typeof data !== 'object' || Array.isArray(data)) return null;
  const record = data as Record<string, unknown>;
  if (record[SRCDOC_CORS_MESSAGE_KEY] !== true) return null;
  if (record.token !== token) return null;
  const reason = typeof record.reason === 'string' && record.reason.trim()
    ? record.reason.trim()
    : 'srcdoc-same-origin-cors';
  return { reason };
}

/** Determine whether a fetch rejection represents a CORS / network refusal rather than a clean HTML response. */
export function isCorsReadError(error: unknown): boolean {
  if (error instanceof TypeError) return true;
  const msg = error instanceof Error ? error.message : String(error ?? '');
  return /cors|failed to fetch|networkerror|cross-origin/i.test(msg);
}

/** Build the fallback render plan when a srcdoc preview hits a same-origin CORS failure. */
export function resolveSrcdocCorsFallback(
  href: string,
  origin: string,
  frameSrc: string,
  preferSnapshot = false,
): FallbackRenderPlan {
  const snapshotSrc = snapshotPathForArtifact(href, origin);
  if (preferSnapshot && snapshotSrc) {
    return { kind: 'snapshot', src: frameSrc, snapshotSrc, reason: 'srcdoc-same-origin-cors' };
  }
  return { kind: 'frame', src: frameSrc, reason: 'srcdoc-same-origin-cors' };
}

/**
 * Resolve how the HTML widget renders inline:
 * - Without a custom `read` port, preserve direct sandboxed framing (`frame`).
 * - With `read`, prefer `srcdoc` + CORS detector; if `read` fails with CORS/refusal, probe framing (`canFrame`):
 *   fall back to `snapshot` (for daemon artifacts when framing refused) or `frame` (when framing allowed) or an
 *   explicit `unavailable` notice (when framing is refused).
 */
export async function resolveHtmlFallbackPlan(opts: {
  readonly href: string;
  readonly frameSrc: string | null;
  readonly origin: string;
  readonly token: string;
  readonly read?: HtmlReadPort;
  readonly canFrame?: FrameProbePort;
  readonly timeoutMs?: number;
}): Promise<FallbackRenderPlan> {
  if (!opts.frameSrc) return { kind: 'unavailable', reason: 'Invalid address' };
  if (!opts.read) return { kind: 'frame', src: opts.frameSrc };

  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), opts.timeoutMs ?? DEFAULT_READ_TIMEOUT_MS);
  let reason = 'HTML read unavailable';
  let corsRefused = false;
  try {
    const res = await opts.read(opts.frameSrc, ctrl.signal);
    if (!res.ok) {
      reason = `HTML read failed (HTTP ${res.status})`;
    } else if (res.contentType && !HTML_MIME_RE.test(res.contentType)) {
      reason = `Not HTML (${res.contentType})`;
    } else {
      const html = await res.text();
      if (!html.trim()) {
        reason = 'Empty HTML document';
      } else {
        return {
          kind: 'srcdoc',
          src: opts.frameSrc,
          srcdoc: injectSrcdocCorsGuard(html, { base: resolveBaseHref(opts.frameSrc, opts.origin), token: opts.token }),
        };
      }
    }
  } catch (error) {
    corsRefused = isCorsReadError(error);
    reason = ctrl.signal.aborted
      ? 'HTML read timed out'
      : corsRefused
        ? 'HTML read blocked by CORS'
        : `HTML read failed (${error instanceof Error ? error.message : 'unknown'})`;
  } finally {
    clearTimeout(timer);
  }

  const snapshotSrc = snapshotPathForArtifact(opts.href, opts.origin);
  if (opts.canFrame) {
    try {
      const allowed = await opts.canFrame(opts.frameSrc, ctrl.signal);
      if (allowed) {
        return { kind: 'frame', src: opts.frameSrc, reason: corsRefused ? 'cors-refused-inline-frame' : reason };
      }
      if (snapshotSrc) return { kind: 'snapshot', src: opts.frameSrc, snapshotSrc, reason };
      return { kind: 'unavailable', src: opts.frameSrc, reason: 'This page cannot be embedded inline (framing refused). Use Open beside chat.' };
    } catch {
      if (snapshotSrc) return { kind: 'snapshot', src: opts.frameSrc, snapshotSrc, reason };
      return { kind: 'unavailable', src: opts.frameSrc, reason: 'This page cannot be embedded inline (framing probe failed). Use Open beside chat.' };
    }
  }

  if (snapshotSrc) {
    return { kind: 'snapshot', src: opts.frameSrc, snapshotSrc, reason };
  }
  return { kind: 'unavailable', src: opts.frameSrc, reason };
}
