// DESKTOP-HTML-WIDGET-INLINE-RENDER — the pure render plan, height and srcdoc of the chat's HTML card.
import { expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import policyPack from '../../../../graphs/policies/desktop-html-widget.yaml';
import { CONTENT_HEIGHT_EXPR, clampHeight, frameSize, heightFromMessage, parseHtmlWidgetPolicy, renderPlan, snapshotSrc, srcdocWithReporter } from './html-inline-render';

const POLICY = parseHtmlWidgetPolicy(policyPack);
const ORIGIN = 'http://127.0.0.1:7777';

test('the policy reads the same from the parsed pack and the YAML text · bad bounds throw', () => {
  const text = readFileSync(join(import.meta.dir, '../../../../graphs/policies/desktop-html-widget.yaml'), 'utf8');
  expect(parseHtmlWidgetPolicy(text)).toEqual(POLICY);
  // 출처: #44387 — an inverted min > max policy must be refused; the numbers are the bad input, not a bound
  expect(() => parseHtmlWidgetPolicy({ version: 1, inline: { min_height_px: 900, max_height_px: 100, max_viewport_pct: 60, default_height_px: 480, srcdoc_max_bytes: 1, fetch_timeout_ms: 1 } })).toThrow();
});

test('height: clamped to the bounds · nonsense → default · only this card\'s token', () => {
  expect(clampHeight(640, POLICY)).toBe(640);
  expect(clampHeight(10, POLICY)).toBe(POLICY.minHeightPx);
  expect(clampHeight(99999, POLICY)).toBe(POLICY.maxHeightPx);
  expect(clampHeight(Number.NaN, POLICY)).toBe(POLICY.defaultHeightPx);
  expect(heightFromMessage({ elanousHtmlHeight: 300, token: 'a' }, 'a')).toBe(300);
  expect(heightFromMessage({ elanousHtmlHeight: 300, token: 'b' }, 'a')).toBeNull();
  expect(heightFromMessage('300', 'a')).toBeNull();
  expect(frameSize(640, POLICY)).toEqual({ height: '640px', maxHeight: `${POLICY.maxViewportPct}vh` });
  expect(() => parseHtmlWidgetPolicy({ version: 1, inline: { min_height_px: 1, max_height_px: 10, max_viewport_pct: 120, default_height_px: 5, srcdoc_max_bytes: 1, fetch_timeout_ms: 1 } })).toThrow();
});

test('srcdoc: <base> and the reporter go into <head>, else after the doctype, else on top · the base is attribute-escaped', () => {
  const a = srcdocWithReporter('<!doctype html><html><head lang="en"><title>t</title></head><body>x</body></html>', { base: `${ORIGIN}/v1/artifacts/0123456789abcdef/file`, token: 'tk' });
  expect(a.indexOf('<base href=')).toBeGreaterThan(a.indexOf('<head lang="en">'));
  expect(a.indexOf('<base href=')).toBeLessThan(a.indexOf('<title>'));
  expect(a).toContain('var t="tk"');
  expect(srcdocWithReporter('<!DOCTYPE html><p>x</p>', { base: 'b', token: 't' }).startsWith('<!DOCTYPE html><base href="b">')).toBe(true);
  expect(srcdocWithReporter('<p>x</p>', { base: 'x"><script>', token: 't' }).startsWith('<base href="x&quot;>&lt;script>">')).toBe(true);
});

test('snapshot: only the app\'s own artifact file · never a web page (no SSRF surface) · another daemon\'s file · a script address', () => {
  expect(snapshotSrc('/v1/artifacts/0123456789abcdef/file', ORIGIN)).toBe('/v1/artifacts/0123456789abcdef/snapshot');
  expect(snapshotSrc(`${ORIGIN}/v1/artifacts/0123456789abcdef/file`, ORIGIN)).toBe('/v1/artifacts/0123456789abcdef/snapshot');
  expect(snapshotSrc('http://other:7777/v1/artifacts/0123456789abcdef/file', ORIGIN)).toBeNull();
  expect(snapshotSrc('https://example.com/r.html', ORIGIN)).toBeNull();
  expect(snapshotSrc('javascript:alert(1)', ORIGIN)).toBeNull();
});

test('render plan: srcdoc · too big/not html/failed → snapshot (own file · web page by address) or unavailable', async () => {
  const ok = (body: string, type = 'text/html') => async () => ({ ok: true, status: 200, contentType: type, text: async () => body });
  const opts = { origin: ORIGIN, token: 't', policy: POLICY };
  const own = '/v1/artifacts/0123456789abcdef/file';
  expect((await renderPlan(own, own, ok('<p>hi</p>'), opts)).kind).toBe('srcdoc');
  expect(await renderPlan(own, own, ok('{}', 'application/json'), opts)).toEqual({ kind: 'snapshot', src: '/v1/artifacts/0123456789abcdef/snapshot', reason: 'not html (application/json)' });
  expect((await renderPlan(own, own, ok('x'.repeat(POLICY.srcdocMaxBytes + 1)), opts)).kind).toBe('snapshot');
  const web = 'https://example.com/r.html';
  // Never a bare frame (a page refusing framing would sit empty) · no daemon picture of a web address: the line + button.
  expect(await renderPlan(web, web, async () => { throw new TypeError('Failed to fetch'); }, opts)).toEqual({ kind: 'unavailable', reason: 'read failed (Failed to fetch)' });
  const remote = 'http://other:7777/v1/artifacts/0123456789abcdef/file';
  expect((await renderPlan(remote, remote, async () => { throw new TypeError('x'); }, opts)).kind).toBe('unavailable');
  const slow = await renderPlan(own, own, (_h, signal) => new Promise((_r, reject) => signal.addEventListener('abort', () => reject(new Error('aborted')))), { ...opts, policy: { ...POLICY, fetchTimeoutMs: 5 } });
  expect(slow).toEqual({ kind: 'snapshot', src: '/v1/artifacts/0123456789abcdef/snapshot', reason: 'read timed out' });
  expect(await renderPlan(own, null, ok(''), opts)).toEqual({ kind: 'snapshot', src: '/v1/artifacts/0123456789abcdef/snapshot', reason: 'no address' });
});

test('content height: a short page reports its body bottom (not the frame viewport) · a long page its scrollHeight', () => {
  const run = (scroll: number, bottom: number, body = true) => new Function('document', 'window', 'getComputedStyle', `return ${CONTENT_HEIGHT_EXPR}`)(
    { documentElement: { scrollHeight: scroll, getBoundingClientRect: () => ({ height: 222 }) }, body: body ? { scrollHeight: scroll, getBoundingClientRect: () => ({ bottom }) } : null },
    { innerHeight: 480, scrollY: 0 }, () => ({ marginBottom: '8px' })) as number;
  expect(run(480, 300)).toBe(308);
  expect(run(5000, 4990)).toBe(5000);
  expect(run(480, 0, false)).toBe(222);
  expect(srcdocWithReporter('<p>x</p>', { base: 'b', token: 't' })).toContain(CONTENT_HEIGHT_EXPR);
});
