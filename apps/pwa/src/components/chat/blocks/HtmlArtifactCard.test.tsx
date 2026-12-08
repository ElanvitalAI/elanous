// DESKTOP-HTML-ARTIFACT-WIDGET — the chat's HTML report card: render contract (one sandboxed frame · two buttons).
import { afterEach, expect, test } from 'bun:test';
import { act, create, type ReactTestRenderer } from 'react-test-renderer';
import { HtmlArtifactCard } from './HtmlArtifactCard';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
let tree: ReactTestRenderer | undefined;
afterEach(async () => { if (tree) await act(async () => tree!.unmount()); tree = undefined; });

test('an artifact report: one sandboxed frame (no allow-same-origin) · name · Open beside chat · Full screen', async () => {
  await act(async () => { tree = create(<HtmlArtifactCard href="/v1/artifacts/0123456789abcdef/file" title="weekly.html" />); });
  const frames = tree!.root.findAllByType('iframe');
  expect(frames).toHaveLength(1);
  expect(frames[0]!.props.src).toBe('/v1/artifacts/0123456789abcdef/file');
  expect(String(frames[0]!.props.sandbox)).not.toContain('allow-same-origin');
  expect(tree!.root.findByProps({ 'data-elanous-html-name': '' }).children.join('')).toBe('weekly.html');
  const labels = tree!.root.findAllByType('button').map((b) => b.children.join(''));
  expect(labels).toEqual(['Open beside chat', 'Full screen']);
});

test('an address the frame may not load renders nothing', async () => {
  await act(async () => { tree = create(<HtmlArtifactCard href="javascript:alert(1)" />); });
  expect(tree!.toJSON()).toBeNull();
});
