import assert from 'node:assert/strict';
import { WorkerRegistryStore } from '../../../nexus/worker-registry/store.js';
import { routeRequest } from '../../../nexus/api/http-server.js';
import { createNexusState } from '../../../nexus/state/state.js';
import { TabRegistry } from '../../../nexus/state/tab-registry.js';
import { NexusEventBus } from '../../../nexus/api/event-bus.js';
import { DESKTOP_CAPSULE_DETAIL_PATH, ELS_AGENTS_PATH, DESKTOP_ELAN_CARDS_PATH } from '../../../nexus/api/rest-route-paths.js';
import { renderPwa, textOf } from '../desktop/overview-render.js';
import type { SimWorldScenario } from '../types.js';

const cases = [
  ['GOAL-FLEET-DESKTOP-CAPSULE-DETAIL-PROOF', 'present'],
  ['FLEET-DESKTOP-CAPSULE-DETAIL-GONE', 'gone'],
  ['FLEET-DESKTOP-CAPSULE-DETAIL-SECRET', 'secret'],
] as const;
export const simWorldScenarios: readonly SimWorldScenario[] = cases.map(([id, mode]) => ({
  id, title: `Capsule click through the Agents entry: ${mode}`,
  async run(ctx) {
    const store = new WorkerRegistryStore(':memory:');
    const workerId = 'fixture-capsule';
    store.registerWorker({ id: workerId, kind: 'inline-agent', isolation: 'L2b' });
    const syntheticSecret = 'fixture-only-credential';
    const receipt = store.appendEvent({ workerId, type: 'result', detail: mode === 'secret'
      ? `token=${syntheticSecret}` : 'Synthetic verification completed.' });
    store.appendEvent({ workerId: 'other-fixture', type: 'output', detail: 'Unrelated output must not appear.' });
    const source = (id: string, limit: number) => ({ worker: store.getWorker(id), events: store.capsuleEvents(id, limit) });
    const state = createNexusState({ nexusVersion: 'test', phase: 'test' });
    const opts = { state, registry: new TabRegistry(state), eventBus: new NexusEventBus(),
      metaApi: { bearerToken: 'fixture-owner', noAuth: false }, capsuleDetailSource: source };
    const agents = {
      hosts: [], counts: { live: 1, asking: 0, unread: 0, stale: 0, down: 0 },
      agents: [{ pane: 'fixture-parent', host: 'fixture-host', reach: 'local', title: 'Synthetic task',
        activity: '', attention: '', asking: false, unread: 0, exited: false, stale: false, actions: [],
        subagents: [{ workerId, goal: 'Synthetic task', state: 'working', color: 'green', currentTool: null,
          elapsedText: '', tier: '', collapsed: false, line: 'Synthetic capsule', spectatorPaneId: 'fixture-spectator' }] }],
    };
    let watched = '';
    let wire = '';
    const page = await renderPwa('../../../../apps/pwa/src/components/agents/agents-list.tsx', 'AgentsList', async path => {
      if (path === ELS_AGENTS_PATH) return agents;
      if (path === DESKTOP_ELAN_CARDS_PATH) return { cards: [] };
      if (path.startsWith(DESKTOP_CAPSULE_DETAIL_PATH)) {
        const response = (await routeRequest(new Request(`http://device${path}`, {
          headers: { authorization: 'Bearer fixture-owner' },
        }), opts, {} as never, null, {} as never))!;
        assert.equal(response.status, 200);
        const body = await response.json();
        wire = JSON.stringify(body);
        return body;
      }
      throw new Error(`Unexpected request: ${path}`);
    }, { onSpectate: (_pane: string, id: string) => { watched = id; } });
    try {
      assert.equal(page.doc.querySelector('[data-capsule-detail]'), null);
      if (mode === 'gone') store.deleteWorker(workerId); // deletion between list and click
      await page.act(() => (page.doc.querySelector('[aria-label="subagents"] button') as HTMLButtonElement).click());
      await page.settle();
      const panel = page.doc.querySelector('[data-capsule-detail]');
      assert.ok(panel, 'click did not open capsule details');
      assert.ok(!wire.includes(syntheticSecret), 'secret escaped the HTTP boundary');
      assert.ok(page.requests.some(r => r.path === `${DESKTOP_CAPSULE_DETAIL_PATH}?id=${workerId}`));
      assert.ok(textOf(page.doc, '[data-capsule-detail]').includes(`#${receipt.seq}`), 'receipt absent');
      const log = panel.querySelector(`a[href="#capsule-log-${receipt.seq}"]`);
      assert.ok(log && page.doc.querySelector(log.getAttribute('href')!), 'log link has no target');
      assert.ok(!panel.textContent!.includes('Unrelated output'), 'cross-capsule receipt leak');
      if (mode === 'gone') {
        assert.ok(panel.querySelector('[data-capsule-tombstone]'), 'missing tombstone');
        assert.equal([...panel.querySelectorAll('button')].some(b => b.textContent === 'Watch'), false);
      } else {
        assert.equal(textOf(page.doc, '[data-capsule-layer]'), 'L2b');
        if (mode === 'secret') assert.equal(textOf(page.doc, `#capsule-log-${receipt.seq}`), 'token=***');
        const watch = [...panel.querySelectorAll('button')].find(b => b.textContent === 'Watch')!;
        await page.act(() => watch.click());
        assert.equal(watched, workerId, 'spectator navigation lost');
      }
      ctx.recorder.event('capsule.detail.verified', { mode });
      return { ok: true };
    } finally { await page.close(); store.close(); }
  },
}));
