// DESKTOP-HTML-WIDGET-INLINE-RENDER (대표 12-08 23:4x «HTML 을 보여주는 위젯 자체가 바로 화면 결과물이 채팅 안에서 보여야 한다 ·
// 내장 브라우저는 더 자세히 볼 뿐») — the pure half of how the chat's HTML report card draws the result in place:
//   1. srcdoc first — the card reads the report's HTML and draws it in its own sandboxed frame (no dependence on the frame
//      being allowed to load the address: file:// · a credential · a CSP · frame-ancestors);
//   2. the daemon's snapshot (a PNG it drew in headless Chrome) when the HTML cannot be read;
//   (a web page whose HTML another origin will not hand over: one line + «Open beside chat for detail») — never an empty box.
// The card's height follows the page (the page reports its height to the card) between the policy's bounds; past the top the
// page scrolls inside the card. Numbers = graphs/policies/desktop-html-widget.yaml. The card = HtmlArtifactCard.tsx.
//
// 세 얼굴: 관측 = data-render (srcdoc · snapshot · frame · unavailable) and data-height on the card · debugLog
//          desktop.html-widget { render, reason } / 판단 근거 = renderPlan's reason (why the card fell back) / 수복과 인계 =
//          every fallback keeps «Open in the side browser for detail» (the person's way to the full page).

import { parse } from 'yaml';

export interface HtmlWidgetPolicy {
  readonly minHeightPx: number;
  readonly maxHeightPx: number;
  /** The card's height cap as a share of the window's height (CSS vh). */
  readonly maxViewportPct: number;
  readonly defaultHeightPx: number;
  readonly srcdocMaxBytes: number;
  readonly fetchTimeoutMs: number;
}

const positiveInt = (value: unknown, field: string): number => {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 1) throw new Error(`desktop-html-widget policy: ${field} must be a positive integer`);
  return value;
};

/** The policy pack as the bundler hands it over: webpack gives the YAML text (asset/source), bun test the parsed object. */
export function parseHtmlWidgetPolicy(raw: unknown): HtmlWidgetPolicy {
  const doc = (typeof raw === 'string' ? parse(raw) : raw) as { version?: unknown; inline?: Record<string, unknown> } | null;
  if (!doc || typeof doc !== 'object' || doc.version !== 1) throw new Error('desktop-html-widget policy: version must be 1');
  const i = doc.inline ?? {};
  const policy = {
    minHeightPx: positiveInt(i.min_height_px, 'inline.min_height_px'),
    maxHeightPx: positiveInt(i.max_height_px, 'inline.max_height_px'),
    maxViewportPct: positiveInt(i.max_viewport_pct, 'inline.max_viewport_pct'),
    defaultHeightPx: positiveInt(i.default_height_px, 'inline.default_height_px'),
    srcdocMaxBytes: positiveInt(i.srcdoc_max_bytes, 'inline.srcdoc_max_bytes'),
    fetchTimeoutMs: positiveInt(i.fetch_timeout_ms, 'inline.fetch_timeout_ms'),
  };
  if (policy.maxViewportPct > 100) throw new Error('desktop-html-widget policy: inline.max_viewport_pct must be at most 100');
  if (policy.minHeightPx > policy.maxHeightPx) throw new Error('desktop-html-widget policy: inline.min_height_px must not exceed max_height_px');
  if (policy.defaultHeightPx < policy.minHeightPx || policy.defaultHeightPx > policy.maxHeightPx) throw new Error('desktop-html-widget policy: inline.default_height_px must sit between min and max');
  return policy;
}

/** The frame's height for a page `reported` px tall: clamped to the policy's bounds (past max the page scrolls inside). */
export function clampHeight(reported: number, policy: HtmlWidgetPolicy): number {
  if (!Number.isFinite(reported) || reported <= 0) return policy.defaultHeightPx;
  return Math.min(policy.maxHeightPx, Math.max(policy.minHeightPx, Math.ceil(reported)));
}

/** The frame's CSS size: the clamped height, never taller than the policy's share of the window (past it: scroll inside). */
export function frameSize(heightPx: number, policy: HtmlWidgetPolicy): { height: string; maxHeight: string } {
  return { height: `${heightPx}px`, maxHeight: `${policy.maxViewportPct}vh` };
}

/** The message key the injected reporter posts (with the card's own token, so one card never takes another's height). */
export const HEIGHT_MESSAGE_KEY = 'elanousHtmlHeight';

/** A message from the card's own frame: the height it reported, or null (another card's token · not a height). */
export function heightFromMessage(data: unknown, token: string): number | null {
  if (!data || typeof data !== 'object') return null;
  const d = data as Record<string, unknown>;
  const h = d[HEIGHT_MESSAGE_KEY];
  return d.token === token && typeof h === 'number' && Number.isFinite(h) && h > 0 ? h : null;
}

const escapeAttr = (v: string): string => v.replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;');

/**
 * The page's own content height (review r2 ①: scrollHeight is never below the frame's viewport, so a short page could never
 * shrink the card). When the content overflows the frame its scrollHeight is the truth; when it fits, the bottom of the body
 * (with its margin) is — the card then shrinks to the page.
 */
export const CONTENT_HEIGHT_EXPR = '(function(){var d=document.documentElement,b=document.body,vh=window.innerHeight||0;'
  + 'var sh=Math.max(d?d.scrollHeight:0,b?b.scrollHeight:0);if(sh>vh+1)return sh;'
  + 'if(!b)return d?Math.ceil(d.getBoundingClientRect().height):sh;var r=b.getBoundingClientRect(),cs=getComputedStyle(b);'
  + 'return Math.ceil(r.bottom+(parseFloat(cs.marginBottom)||0)+(window.scrollY||0))})()';

/**
 * The report's HTML as the frame's srcdoc: a `<base href>` so its relative addresses (images · scripts · links) still resolve
 * against where it lives, and a small reporter that tells the card the page's height (on load · on every resize). The page's
 * own content is untouched. The frame stays sandboxed without allow-same-origin: the page can post its height and nothing else.
 */
export function srcdocWithReporter(html: string, opts: { base: string; token: string }): string {
  const head = `<base href="${escapeAttr(opts.base)}">`
    + `<script>(function(){var t=${JSON.stringify(opts.token)};function s(){try{`
    + `parent.postMessage({${HEIGHT_MESSAGE_KEY}:${CONTENT_HEIGHT_EXPR},token:t},'*')}catch(e){}}`
    + `addEventListener('load',s);addEventListener('DOMContentLoaded',s);`
    + `try{new ResizeObserver(s).observe(document.documentElement)}catch(e){setInterval(s,1000)}})();</script>`;
  // After an existing <head …> (the page's charset/meta stay first-ish), else at the very top.
  const m = /<head(\s[^>]*)?>/i.exec(html);
  if (m) return html.slice(0, m.index + m[0].length) + head + html.slice(m.index + m[0].length);
  const doctype = /^\s*<!doctype[^>]*>/i.exec(html);
  if (doctype) return html.slice(0, doctype[0].length) + head + html.slice(doctype[0].length);
  return head + html;
}

const ARTIFACT_FILE = /^\/v1\/artifacts\/([a-f0-9]{16})\/file$/;

/**
 * The daemon's picture of the report: an artifact file on the app's own daemon (relative · or on the app's origin) → its
 * file snapshot. A web page gets no daemon picture (review r3: the daemon never opens an address a page named — no SSRF
 * surface): when its HTML cannot be read the card says so and «Open beside chat for detail» opens it in the side browser.
 */
export function snapshotSrc(href: string, origin: string): string | null {
  const trimmed = href.trim();
  const own = ARTIFACT_FILE.exec(trimmed);
  if (own) return `/v1/artifacts/${own[1]}/snapshot`;
  try {
    const url = new URL(trimmed);
    const m = ARTIFACT_FILE.exec(url.pathname);
    if (m && url.origin === origin && !url.search) return `/v1/artifacts/${m[1]}/snapshot`;
  } catch { /* not an address */ }
  return null;
}

/** The absolute address the srcdoc's <base> points at (a relative artifact path resolves on the app's origin). */
export function baseHref(href: string, origin: string): string {
  try { return new URL(href.trim(), origin || undefined).href; } catch { return href.trim(); }
}

export type InlineRender =
  | { kind: 'srcdoc'; srcdoc: string }
  | { kind: 'snapshot'; src: string; reason: string }
  | { kind: 'unavailable'; reason: string };

export interface HtmlReader {
  /** Read the page's HTML (same credential the app's own calls carry). Throws/rejects on failure. */
  (href: string, signal: AbortSignal): Promise<{ ok: boolean; status: number; contentType: string | null; text(): Promise<string> }>;
}

/**
 * How the card draws `href`: srcdoc when its HTML can be read (within the policy's time and size) · else the daemon's snapshot
 * (an artifact on the app's own daemon) · else «unavailable»: a line and «Open beside chat for detail» (never a blank box).
 */
export async function renderPlan(href: string, frameSrc: string | null, read: HtmlReader, opts: { origin: string; token: string; policy: HtmlWidgetPolicy }): Promise<InlineRender> {
  const snap = snapshotSrc(href, opts.origin);
  let reason = 'no address';
  if (frameSrc) {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), opts.policy.fetchTimeoutMs);
    try {
      const res = await read(frameSrc, ctrl.signal);
      if (!res.ok) reason = `read ${res.status}`;
      else if (res.contentType && !/^text\/html\b|^application\/xhtml/i.test(res.contentType)) reason = `not html (${res.contentType})`;
      else {
        const html = await res.text();
        if (new TextEncoder().encode(html).length > opts.policy.srcdocMaxBytes) reason = 'too large for the card';
        else if (!html.trim()) reason = 'empty page';
        else return { kind: 'srcdoc', srcdoc: srcdocWithReporter(html, { base: baseHref(frameSrc, opts.origin), token: opts.token }) };
      }
    } catch (error) {
      reason = ctrl.signal.aborted ? 'read timed out' : `read failed (${error instanceof Error ? error.message.slice(0, 80) : 'unknown'})`;
    } finally { clearTimeout(timer); }
  }
  // Never the address in a bare frame: a page that refuses framing would sit there empty and nothing can tell (review r2 ②);
  // a web page has no daemon picture (review r3 — no SSRF surface) → the line and the side browser button.
  if (snap) return { kind: 'snapshot', src: snap, reason };
  return { kind: 'unavailable', reason };
}
