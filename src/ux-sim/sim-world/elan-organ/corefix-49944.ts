import { WorkerRegistryStore } from '../../../nexus/worker-registry/store.js';
import { routeRequest } from '../../../nexus/api/http-server.js';
import { createNexusState } from '../../../nexus/state/state.js';
import { TabRegistry } from '../../../nexus/state/tab-registry.js';
import { NexusEventBus } from '../../../nexus/api/event-bus.js';
import { DESKTOP_CAPSULE_DETAIL_PATH, ELS_AGENTS_PATH, DESKTOP_ELAN_CARDS_PATH } from '../../../nexus/api/rest-route-paths.js';
import { renderPwa } from '../desktop/overview-render.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'COREFIX-49944', title: 'Capsule detail isolates re-registered worker receipts',
  async run(ctx) {
    const store = new WorkerRegistryStore(':memory:');
    const id = 'reused-capsule';
    store.registerWorker({ id, kind: 'inline-agent', isolation: 'L2b' });
    const old = store.appendEvent({ workerId: id, type: 'result', detail: 'old generation receipt' });
    store.deleteWorker(id);
    store.registerWorker({ id, kind: 'inline-agent', isolation: 'L2b' });
    const current = store.appendEvent({ workerId: id, type: 'result', detail: 'new generation receipt' });
    store.registerWorker({ id: 'ordinary', kind: 'inline-agent', isolation: 'L2b' });
    const ordinary = store.appendEvent({ workerId: 'ordinary', type: 'result', detail: 'ordinary receipt' });
    const state = createNexusState({ nexusVersion: 'test', phase: 'test' });
    const opts = { state, registry: new TabRegistry(state), eventBus: new NexusEventBus(),
      metaApi: { bearerToken: 'fixture-owner', noAuth: false },
      capsuleDetailSource: (workerId: string, limit: number) => ({ worker: store.getWorker(workerId), events: store.capsuleEvents(workerId, limit) }) };
    const read = async (workerId: string) => {
      const response = (await routeRequest(new Request(`http://device${DESKTOP_CAPSULE_DETAIL_PATH}?id=${workerId}`, { headers: { authorization: 'Bearer fixture-owner' } }), opts, {} as never, null, {} as never))!;
      return await response.json() as { status: string; layer: string | null; receipts: { seq: number; preview: string }[] };
    };
    const agents = { hosts: [], counts: { live: 1, asking: 0, unread: 0, stale: 0, down: 0 }, agents: [{ pane: 'parent', host: 'host', reach: 'local', title: 'task', activity: '', attention: '', asking: false, unread: 0, exited: false, stale: false, actions: [], subagents: [{ workerId: id, goal: 'task', state: 'working', color: 'green', currentTool: null, elapsedText: '', tier: '', collapsed: false, line: 'capsule', spectatorPaneId: 'pane' }] }] };
    let pathSeen = false;
    const page = await renderPwa('../../../../apps/pwa/src/components/agents/agents-list.tsx', 'AgentsList', async path => {
      if (path === ELS_AGENTS_PATH) return agents;
      if (path === DESKTOP_ELAN_CARDS_PATH) return { cards: [] };
      if (path === `${DESKTOP_CAPSULE_DETAIL_PATH}?id=${id}`) { pathSeen = true; return read(id); }
      throw new Error(`Unexpected request: ${path}`);
    });
    try {
      await page.act(() => (page.doc.querySelector('[aria-label="subagents"] button') as HTMLButtonElement).click());
      await page.settle();
      const panel = page.doc.querySelector('[data-capsule-detail]');
      const shown = panel?.textContent ?? '';
      const currentLink = !!panel?.querySelector(`a[href="#capsule-log-${current.seq}"]`) && !!panel?.querySelector(`#capsule-log-${current.seq}`);
      const currentOk = shown.includes('new generation receipt') && !shown.includes('old generation receipt');
      const plain = await read('ordinary');
      store.deleteWorker(id);
      const gone = await read(id);
      const failures: string[] = [];
      if (!currentOk || !currentLink || panel?.querySelector('[data-capsule-layer]')?.textContent !== 'L2b') failures.push(`C1: expected L2b and only new receipt #${current.seq} with log link; observed old=${shown.includes('old generation receipt')} new=${shown.includes('new generation receipt')} link=${currentLink} layer=${panel?.querySelector('[data-capsule-layer]')?.textContent}`);
      if (!currentOk || plain.status !== 'present' || !plain.receipts.some(r => r.seq === ordinary.seq) || gone.status !== 'gone' || !gone.receipts.some(r => r.seq === current.seq) || gone.receipts.some(r => r.seq === old.seq)) failures.push(`E1: expected current-only after reuse, ordinary receipt and current tombstone; observed old=${shown.includes('old generation receipt')} ordinary=${plain.receipts.some(r => r.seq === ordinary.seq)} gone=${gone.status} goneOld=${gone.receipts.some(r => r.seq === old.seq)} goneCurrent=${gone.receipts.some(r => r.seq === current.seq)}`);
      if (!pathSeen || !currentOk) failures.push(`U1: expected real detail request and current-only receipt; observed realPath=${pathSeen} old=${shown.includes('old generation receipt')} new=${shown.includes('new generation receipt')}`);
      if (failures.length) return simWorldFailure(failures.join('\u2028'));
      ctx.recorder.event('capsule.detail.generation.verified', { old: old.seq, current: current.seq });
      return { ok: true };
    } finally { await page.close(); store.close(); }
  },
}];
