import { afterEach, expect, test } from 'bun:test';
import { act, create, type ReactTestRenderer } from 'react-test-renderer';
import { PdfCard } from './PdfCard';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
let tree: ReactTestRenderer | undefined;
const originalFetch = globalThis.fetch;
afterEach(async () => { if (tree) await act(async () => tree!.unmount()); tree = undefined; globalThis.fetch = originalFetch; });

test('a same-origin PDF that is not there shows an error and keeps Open and Download links', async () => {
  globalThis.fetch = async () => new Response('', { status: 404 });
  await act(async () => { tree = create(<PdfCard href="/files/missing.pdf" />); });
  expect(tree!.root.findByProps({ role: 'status' }).children.join('')).toContain('Preview unavailable');
  expect(tree!.root.findAllByType('a').map(node => node.props.href)).toEqual(['/files/missing.pdf', '/files/missing.pdf']);
});

test('a cross-origin PDF is never probed — CORS or a 405 on HEAD cannot hide the preview', async () => {
  let probes = 0;
  globalThis.fetch = async () => { probes++; return new Response('', { status: 405 }); };
  await act(async () => { tree = create(<PdfCard href="https://example.test/report.pdf" />); });
  expect(probes).toBe(0);
  expect(tree!.root.findAllByType('iframe')).toHaveLength(1);
});

test('a same-origin HEAD that fails on the network keeps the preview', async () => {
  globalThis.fetch = async () => { throw new TypeError('network'); };
  await act(async () => { tree = create(<PdfCard href="/files/report.pdf" />); });
  expect(tree!.root.findAllByType('iframe')).toHaveLength(1);
});
