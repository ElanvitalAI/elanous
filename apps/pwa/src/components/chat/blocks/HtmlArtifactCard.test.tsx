// DESKTOP-HTML-ARTIFACT-WIDGET · DESKTOP-HTML-WIDGET-INLINE-RENDER — the chat's HTML report card: render contract (the report
// drawn in place as a sandboxed srcdoc · snapshot fallback · two buttons).
import { afterEach, expect, test } from 'bun:test';
import { act, create, type ReactTestRenderer } from 'react-test-renderer';
import {
  injectSrcdocCorsGuard,
  isSrcdocCorsFallbackEvent,
  resolveHtmlFallbackPlan,
  resolveSrcdocCorsFallback,
} from '../../../lib/html-widget-fallback';
import { HtmlArtifactCard } from './HtmlArtifactCard';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
let tree: ReactTestRenderer | undefined;
afterEach(async () => { if (tree) await act(async () => tree!.unmount()); tree = undefined; });

const html = async () => ({ ok: true, status: 200, contentType: 'text/html', text: async () => '<html><head></head><body><p>Weekly</p></body></html>' });
const denied = async () => ({ ok: false, status: 401, contentType: null, text: async () => '' });
const settle = () => act(async () => { await new Promise((r) => setTimeout(r, 10)); });

test('an artifact report: drawn in place as srcdoc (no allow-same-origin) · follows light/dark · capped at the window share · name · Open beside chat · Full screen', async () => {
  await act(async () => { tree = create(<HtmlArtifactCard href="/v1/artifacts/0123456789abcdef/file" title="weekly.html" read={html} />); });
  await settle();
  const frames = tree!.root.findAllByType('iframe');
  expect(frames).toHaveLength(1);
  expect(frames[0]!.props.src).toBeUndefined();
  expect(String(frames[0]!.props.srcDoc)).toContain('<p>Weekly</p>');
  expect(String(frames[0]!.props.sandbox)).not.toContain('allow-same-origin');
  expect(frames[0]!.props.style).toEqual({ colorScheme: 'light dark', height: '2400px', maxHeight: '60vh' });
  expect(tree!.root.findByProps({ 'data-elanous-html-name': '' }).children.join('')).toBe('weekly.html');
  const labels = tree!.root.findAllByType('button').map((b) => b.children.join(''));
  expect(labels).toEqual(['Open beside chat', 'Full screen']);
});

test('the HTML cannot be read: the daemon snapshot + «Open beside chat for detail» (no empty frame)', async () => {
  await act(async () => { tree = create(<HtmlArtifactCard href="/v1/artifacts/0123456789abcdef/file" read={denied} />); });
  await settle();
  expect(tree!.root.findAllByType('iframe')).toHaveLength(0);
  expect(tree!.root.findByType('img').props.src).toBe('/v1/artifacts/0123456789abcdef/snapshot');
  expect(tree!.root.findAllByType('button').map((b) => b.children.join(''))).toContain('Open beside chat for detail');
  expect(tree!.root.findByProps({ 'data-elanous-html-fullscreen': '' }).props.disabled).toBe(false);
});

test('nothing drawn (the snapshot failed too): Full screen waits (disabled) · the detail button stays', async () => {
  await act(async () => { tree = create(<HtmlArtifactCard href="/v1/artifacts/fedcba9876543210/file" read={denied} />); });
  await settle();
  await act(async () => { tree!.root.findByType('img').props.onError(); });
  expect(tree!.root.findByProps({ 'data-elanous-html-fullscreen': '' }).props.disabled).toBe(true);
  expect(tree!.root.findAllByType('button').map((b) => b.children.join(''))).toContain('Open beside chat for detail');
});

test('an address the frame may not load renders nothing', async () => {
  await act(async () => { tree = create(<HtmlArtifactCard href="javascript:alert(1)" read={html} />); });
  expect(tree!.toJSON()).toBeNull();
});

test('srcdoc CORS guard injects detector and validates fallback message tokens', () => {
  const html = '<!doctype html><html><head><title>R</title></head><body><div id="app"></div></body></html>';
  const guarded = injectSrcdocCorsGuard(html, {
    base: 'http://127.0.0.1:7777/v1/artifacts/0123456789abcdef/file',
    token: 'tok-123',
  });
  expect(guarded).toContain('<base href="http://127.0.0.1:7777/v1/artifacts/0123456789abcdef/file">');
  expect(guarded).toContain('elanousHtmlCorsFallback');
  expect(isSrcdocCorsFallbackEvent({ elanousHtmlCorsFallback: true, reason: 'srcdoc-same-origin-cors', token: 'tok-123' }, 'tok-123'))
    .toEqual({ reason: 'srcdoc-same-origin-cors' });
  expect(isSrcdocCorsFallbackEvent({ elanousHtmlCorsFallback: true, token: 'wrong' }, 'tok-123')).toBeNull();

  expect(resolveSrcdocCorsFallback('/v1/artifacts/0123456789abcdef/file', 'http://127.0.0.1:7777', '/v1/artifacts/0123456789abcdef/file'))
    .toEqual({ kind: 'frame', src: '/v1/artifacts/0123456789abcdef/file', reason: 'srcdoc-same-origin-cors' });
  expect(resolveSrcdocCorsFallback('/v1/artifacts/0123456789abcdef/file', 'http://127.0.0.1:7777', '/v1/artifacts/0123456789abcdef/file', true))
    .toEqual({ kind: 'snapshot', src: '/v1/artifacts/0123456789abcdef/file', snapshotSrc: '/v1/artifacts/0123456789abcdef/snapshot', reason: 'srcdoc-same-origin-cors' });
});

test('resolveHtmlFallbackPlan handles CORS-refused pages with inline frame when frameable and unavailable notice when blocked', async () => {
  const url = 'https://reports.example.com/weekly.html';
  const corsRead = async () => { throw new TypeError('Failed to fetch'); };

  const frameable = await resolveHtmlFallbackPlan({
    href: url,
    frameSrc: url,
    origin: 'http://127.0.0.1:7777',
    token: 'tok-1',
    read: corsRead,
    canFrame: async () => true,
  });
  expect(frameable).toEqual({ kind: 'frame', src: url, reason: 'cors-refused-inline-frame' });

  const blocked = await resolveHtmlFallbackPlan({
    href: url,
    frameSrc: url,
    origin: 'http://127.0.0.1:7777',
    token: 'tok-1',
    read: corsRead,
    canFrame: async () => false,
  });
  expect(blocked.kind).toBe('unavailable');
});
