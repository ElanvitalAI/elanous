import { afterEach, expect, test } from 'bun:test';
import { act, create } from 'react-test-renderer';
import { AwayCard, AwayCardView } from './AwayCard';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
const originalFetch = globalThis.fetch;
afterEach(() => { globalThis.fetch = originalFetch; });

test('loads one card from the authenticated away endpoint', async () => {
  let url = '', authorization = '';
  globalThis.fetch = (async (input, init) => {
    url = String(input); authorization = new Headers(init?.headers).get('authorization') ?? '';
    return Response.json({ since: 1000, through: 10000, completed: [{ key: 'a', name: 'Build', url: '/', at: 2000 }], failed: [{ key: 'b', name: 'Deploy', url: '/', at: 2000 }], waiting: [{ key: 'c', name: 'Approval', url: '/', at: 2000 }] });
  }) as typeof fetch;
  let tree!: ReturnType<typeof create>;
  await act(async () => { tree = create(<AwayCard baseUrl="https://example.test" token="owner" />); });
  expect(url).toBe('https://example.test/v1/notices/away');
  expect(authorization).toBe('Bearer owner');
  expect(tree.root.findAllByType('section')).toHaveLength(1);
  expect(tree.root.findAllByType('a').map(row => row.children.join(''))).toEqual(['Deploy', 'Build', 'Approval']);
  await act(async () => tree.unmount());
  globalThis.fetch = (async () => Response.json({ since: 1000, through: 10000, completed: [{ key: 'b', name: 'Deploy', url: '', at: 2000 }], failed: [{ key: 'a', name: 'Build', url: '', at: 2000 }], waiting: [{ key: 'c', name: 'Approval', url: '', at: 2000 }] })) as typeof fetch;
  await act(async () => { tree = create(<AwayCard baseUrl="https://example.test" token="owner" />); });
  expect(tree.root.findAllByProps({ 'aria-label': 'While I was away' })).toHaveLength(1);
  expect(tree.root.findAllByType('li').map(row => row.children.join(''))).toEqual(['Build', 'Deploy', 'Approval']);
  await act(async () => tree.unmount());
});

test('empty and failed responses never produce a success card', async () => {
  for (const response of [Response.json({ since: 1000, through: 10000, completed: [], failed: [], waiting: [] }), new Response('failed', { status: 500 })]) {
    globalThis.fetch = (async () => response) as typeof fetch;
    let tree!: ReturnType<typeof create>;
    await act(async () => { tree = create(<AwayCard baseUrl="https://example.test" token="owner" />); });
    expect(tree.toJSON()).toBeNull();
    await act(async () => tree.unmount());
  }
});

test('shows each key only once across groups and refreshes on focus', async () => {
  let dupTree!: ReturnType<typeof create>;
  await act(async () => {
    dupTree = create(<AwayCardView account={{ since: 1000, through: 10000, completed: [{ key: 'dup', name: 'Build', url: '/', at: 2000 }, { key: 'dup', name: 'Build', url: '/', at: 2000 }], failed: [{ key: 'dup', name: 'Build', url: '/', at: 2000 }], waiting: [] }} onSeen={() => {}} />);
  });
  expect(dupTree.root.findAllByType('li')).toHaveLength(1);
  await act(async () => dupTree.unmount());

  const originalWindow = Object.getOwnPropertyDescriptor(globalThis, 'window');
  const events = new EventTarget();
  Object.defineProperty(globalThis, 'window', { configurable: true, value: events });
  let calls = 0;
  globalThis.fetch = (async () => {
    calls += 1;
    return Response.json(calls === 1
      ? { since: 1000, through: 10000, completed: [{ key: 'a', name: 'Before look', url: '', at: 1500 }, { key: 'a', name: 'Before look', url: '', at: 1500 }], failed: [], waiting: [] }
      : { since: 2000, through: 10000, completed: [{ key: 'b', name: 'After look', url: '', at: 2500 }, { key: 'b', name: 'After look', url: '', at: 2500 }], failed: [], waiting: [] });
  }) as typeof fetch;
  try {
    let tree!: ReturnType<typeof create>;
    await act(async () => { tree = create(<AwayCard baseUrl="https://example.test" token="owner" />); });
    expect(tree.root.findAllByType('li').map(row => row.children.join(''))).toEqual(['Before look']);
    await act(async () => { events.dispatchEvent(new Event('focus')); });
    expect(tree.root.findAllByType('li').map(row => row.children.join(''))).toEqual(['After look']);
    await act(async () => tree.unmount());
  } finally {
    if (originalWindow) Object.defineProperty(globalThis, 'window', originalWindow);
    else delete (globalThis as { window?: Window }).window;
  }
});

test('seen sends the account cutoff and removes the card only on success', async () => {
  const requests: Array<{ method: string | undefined; body: unknown }> = [];
  globalThis.fetch = (async (_input, init) => {
    requests.push({ method: init?.method, body: init?.body ? JSON.parse(String(init.body)) : null });
    return init?.method === 'POST' ? Response.json({ ok: true }) : Response.json({ since: 1000, through: 9000,
      completed: [{ key: 'a', name: 'Build', url: '/app/chat', at: 2000 }], failed: [{ key: 'b', name: 'Deploy', url: '/app/chat', at: 3000 }], waiting: [] });
  }) as typeof fetch;
  let tree!: ReturnType<typeof create>;
  await act(async () => { tree = create(<AwayCard baseUrl="https://example.test" token="owner" />); });
  await act(async () => { tree.root.findByType('button').props.onClick(); });
  expect(requests[1]).toEqual({ method: 'POST', body: { through: 9000 } });
  expect(tree.toJSON()).toBeNull();
  await act(async () => tree.unmount());
});
