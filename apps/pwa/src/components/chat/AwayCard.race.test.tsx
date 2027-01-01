import { afterEach, expect, test } from 'bun:test';
import { createElement } from 'react';
import { act, create, type ReactTestRenderer } from 'react-test-renderer';
import { AwayCard } from './AwayCard';

const originalFetch = globalThis.fetch;
const originalWindow = Object.getOwnPropertyDescriptor(globalThis, 'window');
const originalAct = Object.getOwnPropertyDescriptor(globalThis, 'IS_REACT_ACT_ENVIRONMENT');
afterEach(() => {
  globalThis.fetch = originalFetch;
  if (originalWindow) Object.defineProperty(globalThis, 'window', originalWindow); else delete (globalThis as Record<string, unknown>).window;
  if (originalAct) Object.defineProperty(globalThis, 'IS_REACT_ACT_ENVIRONMENT', originalAct); else delete (globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT;
});

test('older in-flight away read cannot replace a newer focus result or undo a seen action', async () => {
  const window = new EventTarget();
  Object.defineProperty(globalThis, 'window', { value: window, configurable: true });
  Object.defineProperty(globalThis, 'IS_REACT_ACT_ENVIRONMENT', { value: true, configurable: true });
  const reads: ((response: Response) => void)[] = [];
  globalThis.fetch = ((_url: unknown, options?: RequestInit) => options?.method === 'POST'
    ? Promise.resolve(Response.json({ ok: true }))
    : new Promise<Response>(resolve => reads.push(resolve))) as typeof fetch;
  const account = (name: string) => ({ since: 1, through: 2, completed: [{ key: name, name, url: '/app/chat', at: 2 }, { key: `${name}-2`, name: `${name} 2`, url: '/app/chat', at: 2 }], failed: [], waiting: [] });
  let tree!: ReactTestRenderer;
  await act(async () => { tree = create(createElement(AwayCard, { baseUrl: 'https://example.test', token: 'owner' })); });
  await act(async () => { window.dispatchEvent(new Event('focus')); });
  await act(async () => { reads[1]!(Response.json(account('New'))); });
  await act(async () => { reads[0]!(Response.json(account('Old'))); });
  expect(tree.root.findAllByType('li').map(row => row.findByType('a').children.join(''))).toEqual(['New', 'New 2']);
  await act(async () => { window.dispatchEvent(new Event('focus')); });
  await act(async () => { await tree.root.findByType('button').props.onClick(); });
  await act(async () => { reads[2]!(Response.json(account('Stale'))); });
  expect(tree.root.findAllByType('section')).toHaveLength(0);
  await act(async () => { tree.unmount(); });
});
