// Exercise the actual Apps entry; only its daemon and browser are synthetic.
import { createRequire } from 'node:module';
import { simWorldFailure, type SimWorldScenario } from '../types.js';
const requirePwa = createRequire(new URL('../../../../apps/pwa/package.json', import.meta.url));

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'APPS-CARD-GRID', title: 'My apps on the Apps screen',
  async run(ctx) {
    const keys = ['window', 'navigator', 'document', 'IS_REACT_ACT_ENVIRONMENT'];
    const old = Object.fromEntries(keys.map(key => [key, Object.getOwnPropertyDescriptor(globalThis, key)]));
    const listeners = new Map<string, Set<() => void>>();
    let language = 'en-US';
    let confirmation = false;
    let tree: any;
    const set = (key: string, value: unknown) => Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });
    const check = (condition: unknown, expected: string, observed: unknown): void => { if (!condition) throw new Error(`Expected ${expected}; observed ${JSON.stringify(observed)}`); };
    const emit = (event: string) => listeners.get(event)?.forEach(fn => fn());
    try {
      for (const file of ['apps/pwa/src/app/apps/page.tsx', 'apps/pwa/src/components/my-apps/MyAppsRow.tsx', 'apps/pwa/src/components/my-apps/MyAppCard.tsx', 'apps/pwa/src/lib/my-apps/client.ts', 'apps/pwa/src/lib/words/my-apps.ts']) ctx.recorder.event('product', { file, bytes: ctx.readProduct(file).length });
      set('window', { location: { search: '' }, addEventListener: (name: string, fn: () => void) => { if (!listeners.has(name)) listeners.set(name, new Set()); listeners.get(name)!.add(fn); }, removeEventListener: (name: string, fn: () => void) => listeners.get(name)?.delete(fn), confirm: () => confirmation });
      set('navigator', { get language() { return language; }, userAgent: 'browser', platform: 'linux', clipboard: { writeText: async () => {} } });
      set('document', { visibilityState: 'visible' });
      set('IS_REACT_ACT_ENVIRONMENT', true);
      const { createElement, act } = requirePwa('react');
      const { create } = requirePwa('react-test-renderer');
      const { DaemonContext } = await import('../../../../apps/pwa/src/components/providers/DaemonProvider.js');
      const { default: Page } = await import('../../../../apps/pwa/src/app/apps/page.js');
      const base = { previewAddress: null, changedAt: '2026-01-01T00:00:00Z', versionCount: 4, availableActions: [] as string[] };
      const cards = [
        { ...base, id: 'page:live', title: 'Live page', kind: 'page', state: 'live', address: 'https://live.example.test', liveVersion: '4', availableActions: ['rollback'] },
        { ...base, id: 'hosted:draft', title: 'Draft service', kind: 'service', state: 'draft', address: null, liveVersion: null },
        { ...base, id: 'hosted:archive', title: 'Archived app', kind: 'site', state: 'put-away', address: 'https://archive.example.test', liveVersion: '2', availableActions: ['restore'] },
        { ...base, id: 'hosted:preview', title: 'Preview app', kind: 'site', state: 'preview', address: 'https://preview.example.test', liveVersion: '1', availableActions: ['publish'] },
        { ...base, id: 'hosted:problem', title: 'Problem app', kind: 'site', state: 'failing', address: null, liveVersion: '3', reason: 'The build did not finish.' },
      ];
      let rows = cards;
      const calls: string[] = [];
      const client = { fetchJson: async (path: string, init?: RequestInit) => {
        calls.push(`${init?.method ?? 'GET'} ${path}`);
        if (path === '/v1/my-apps') return { apps: rows };
        if (path === '/v1/instant-apps') return { apps: [], links: [] };
        if (init?.method === 'POST') return { ok: true };
        throw new Error(`Unexpected request ${path}`);
      }, fetchResponse: async () => Response.json({ rows: [] }) };
      const value = { client, config: { baseUrl: '', token: '', provider: '' }, setConfig() {}, sessionId: '', setSessionId() {} };
      await act(async () => { tree = create(createElement(DaemonContext.Provider, { value }, createElement(Page))); });
      const articles = () => tree.root.findAllByType('article');
      const text = (node: any): string => typeof node === 'string' ? node : typeof node === 'number' ? String(node) : (node.children ?? []).map(text).join('');
      const findCard = (title: string) => articles().find((node: any) => text(node).includes(title));
      const rendered = () => JSON.stringify(tree.toJSON());
      check(articles().length === cards.length, `${cards.length} app cards`, articles().length);
      for (const [title, word, address, version] of [['Live page', 'Live', 'https://live.example.test', 'Version 4'], ['Draft service', 'Draft', 'Address unavailable', 'Version unavailable'], ['Archived app', 'Archived', 'https://archive.example.test', 'Version 2']]) {
        const card = findCard(title); const actual = card ? text(card) : '';
        check(!!card && [title, word, address, version].every(s => actual.includes(s)), `${title} with ${word}, ${address}, ${version}`, actual);
      }
      check(text(findCard('Problem app')).includes('The build did not finish.'), 'problem reason', text(findCard('Problem app')));
      const button = (title: string, label: string) => findCard(title).findAllByType('button').find((b: any) => text(b) === label);
      check(!!button('Live page', 'Roll back') && !!button('Archived app', 'Restore') && !!button('Preview app', 'Publish'), 'list-named rollback, restore and publish', rendered());
      await act(async () => { button('Preview app', 'Publish').props.onClick(); });
      check(!calls.some(s => s.startsWith('POST')), 'no publish without confirmation', calls);
      confirmation = true;
      const before = calls.filter(s => s === 'GET /v1/my-apps').length;
      await act(async () => { button('Preview app', 'Publish').props.onClick(); });
      check(calls.includes('POST /v1/my-apps/hosted%3Apreview/publish') && calls.filter(s => s === 'GET /v1/my-apps').length > before, 'confirmed publish followed by refresh', calls);
      await act(async () => { button('Archived app', 'Restore').props.onClick(); });
      check(calls.includes('POST /v1/my-apps/hosted%3Aarchive/restore'), 'restore action sent', calls);
      confirmation = false;
      await act(async () => { button('Live page', 'Roll back').props.onClick(); });
      check(!calls.includes('POST /v1/my-apps/page%3Alive/rollback'), 'no rollback without confirmation', calls);
      confirmation = true;
      await act(async () => { button('Live page', 'Roll back').props.onClick(); });
      check(calls.includes('POST /v1/my-apps/page%3Alive/rollback'), 'confirmed rollback action sent', calls);
      language = 'ko-KR'; await act(async () => { emit('languagechange'); });
      for (const [title, word, version] of [['Live page', '공개 중', '4번째 판'], ['Draft service', '초안', '판 정보 없음'], ['Archived app', '보관함', '2번째 판'], ['Problem app', '문제 있음', '3번째 판']]) {
        const actual = text(findCard(title)); check(actual.includes(word) && actual.includes(version), `${title} in Korean with ${word} and ${version}`, actual);
      }
      rows = Array.from({ length: 12 }, (_, i) => ({ ...cards[0]!, id: `page:${i}`, title: `Long app title ${i} with full words`, availableActions: [] }));
      await act(async () => { emit('focus'); });
      check(articles().length === 12, '12 cards after focus refresh', articles().length);
      const grid = tree.root.findAll((node: any) => node.type === 'div' && (node.props.className ?? '').includes('grid-cols-1')).find((node: any) => node.findAllByType('article').length === 12);
      check(!!grid && grid.props.className.includes('sm:grid-cols-2'), 'one-column phone grid and responsive desktop grid', grid?.props.className);
      for (const card of articles()) {
        const classes = card.findAll((node: any) => typeof node.type === 'string').map((node: any) => node.props.className ?? '').join(' ');
        check(!/truncate|line-clamp|overflow-hidden/.test(classes), 'no clipped card text', classes);
        for (const control of card.findAll((node: any) => node.type === 'button' || node.type === 'a')) check((control.props.className ?? '').includes('min-h-11'), '44px card control', control.props.className);
      }
      ctx.recorder.event('check', { id: 'C1-C2-E1-U1', count: articles().length });
      return { ok: true };
    } catch (error) { return simWorldFailure(error instanceof Error ? error.message : String(error)); }
    finally { if (tree) tree.unmount(); for (const key of keys) { const descriptor = old[key]; if (descriptor) Object.defineProperty(globalThis, key, descriptor); else Reflect.deleteProperty(globalThis, key); } }
  },
}];
