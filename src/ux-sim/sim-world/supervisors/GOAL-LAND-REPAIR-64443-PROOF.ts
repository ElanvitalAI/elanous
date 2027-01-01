import { createRequire } from 'node:module';
import { join } from 'node:path';
import { JSDOM } from 'jsdom';
import { NoticeLedger } from '../../../notices/notice-ledger.js';
import { NoticeDoor } from '../../../notices/notice-door.js';
import { awaySinceComputerView } from '../../../notices/away.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const requirePwa = createRequire(new URL('../../../../apps/pwa/package.json', import.meta.url));

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-LAND-REPAIR-64443-PROOF',
  title: 'Away card combines the latest view and seen cutoff',
  async run(ctx) {
    const dom = new JSDOM('<div id="root"></div>', { url: 'https://pwa.test/' });
    const keys = ['window', 'document', 'navigator', 'IS_REACT_ACT_ENVIRONMENT', 'fetch'] as const;
    const saved = new Map(keys.map(key => [key, Object.getOwnPropertyDescriptor(globalThis, key)]));
    const ledger = new NoticeLedger(join(ctx.universeRoot, `away-proof-${ctx.engine}.db`));
    // source: src/notices/away.ts, two-hour threshold
    const hour = 60 * 60 * 1000;
    let now = Date.now() - 10 * hour;
    const door = new NoticeDoor(ledger, { now: () => now });
    const { act, createElement } = requirePwa('react');
    const { createRoot } = requirePwa('react-dom/client');
    let root: { render(node: unknown): void; unmount(): void } | undefined;
    try {
      for (const key of keys) {
        const value = key === 'IS_REACT_ACT_ENVIRONMENT' ? true : key === 'fetch' ? async (_input: unknown, init?: RequestInit) => {
          if (init?.method === 'POST') {
            ledger.markAwayView(JSON.parse(String(init.body)).through);
            return Response.json({ ok: true });
          }
          const account = awaySinceComputerView(ledger, now);
          return Response.json({ ...account, completed: [...account.completed, ...account.completed] });
        } : (dom.window as unknown as Record<string, unknown>)[key];
        Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });
      }
      ledger.markAwayView(now);
      now += hour;
      door.happened({ key: 'done', kind: 'task_done', name: 'Build', place: 'chat', url: '/app/chat' });
      door.happened({ key: 'failed', kind: 'task_failed', name: 'Deploy', place: 'chat', url: '/app/chat' });
      door.happened({ key: 'opened', kind: 'task_done', name: 'Opened', place: 'chat', url: '/app/chat' });
      door.opened('opened');
      now += 3 * hour;
      const { AwayCard } = await import('../../../../apps/pwa/src/components/chat/AwayCard.js');
      root = createRoot(dom.window.document.getElementById('root')!);
      await act(async () => { root!.render(createElement(AwayCard, { baseUrl: 'https://example.test', token: 'owner' })); });
      const text = () => [...dom.window.document.querySelectorAll('li')].map(node => node.textContent).sort();
      if (JSON.stringify(text()) !== JSON.stringify(['Build', 'Deploy']) || dom.window.document.querySelectorAll('section').length !== 1) return simWorldFailure('Expected one card with unacknowledged completed and failed items');
      const button = dom.window.document.querySelector('button');
      if (!button) return simWorldFailure('Missing seen action');
      const cutoff = now;
      await act(async () => { button.click(); });
      if (ledger.awayView() !== cutoff || dom.window.document.querySelector('section')) return simWorldFailure('Seen action did not persist the cutoff and dismiss the card');
      now += hour;
      door.happened({ key: 'later1', kind: 'task_done', name: 'Later build', place: 'chat', url: '/app/chat' });
      door.happened({ key: 'later2', kind: 'task_waiting', name: 'Later approval', place: 'chat', url: '/app/chat' });
      now += 3 * hour;
      await act(async () => { dom.window.dispatchEvent(new dom.window.Event('focus')); });
      if (JSON.stringify(text()) !== JSON.stringify(['Later approval', 'Later build'])) return simWorldFailure('Focus did not refresh to only the post-view items');
      ctx.recorder.event('check', { id: 'C1-E1-U1', cutoff, after: text() });
      return { ok: true };
    } catch (error) {
      return simWorldFailure(error instanceof Error ? error.message : String(error));
    } finally {
      if (root) await act(async () => root!.unmount());
      ledger.close();
      dom.window.close();
      for (const key of keys) { const original = saved.get(key); if (original) Object.defineProperty(globalThis, key, original); else delete (globalThis as Record<string, unknown>)[key]; }
    }
  },
}];
