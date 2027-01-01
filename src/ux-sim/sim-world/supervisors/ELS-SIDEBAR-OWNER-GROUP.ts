import { remoteSeatMigrate } from '../../../loop-agent/v3/tab-health-kind.js';
import { WorkerRegistryStore } from '../../../nexus/worker-registry/store.js';
import { elsGhostPolicy } from '../../../nexus/worker-registry/subagent-ux.js';
import { createCapsuleSpectatorManager } from '../../../els/capsule-spectator.js';
import { parsePaneRows, parseRemoteRows } from '../../../els/attach-view.js';
import { loadSideWorkersPolicy, WORKER_SECTION_KEY } from '../../../els/side-workers.js';
import { layoutSpaceList } from '../../../els/space-tabs-view.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'ELS-SIDEBAR-OWNER-GROUP',
  title: 'The left list shows workers beneath their seat or loop',
  async run(ctx) {
    let now = Date.now();
    const store = new WorkerRegistryStore(':memory:', () => new Date(now));
    const workspaces = [{ id: 'seats', name: 'Seats' }, { id: 'loops', name: 'Loops' }];
    const listing = {
      workspaces,
      tabs: [],
      panes: [
        { pane: 'seat', address: 'seats/tab/seat', workspace: 'Seats', title: 'UX', seat: 'UX', state: 'working' },
        { pane: 'old-helper', address: 'seats/tab/old-helper', workspace: 'HND-OPS', title: 'update-seat UX', state: 'exited' },
        { pane: 'loop', address: 'loops/tab/loop', workspace: 'Loops', title: '↻ REVIEW-LOOP', state: 'working' },
      ],
    };
    const remoteHost = `sim-${ctx.seed}`;
    const remote = parseRemoteRows(JSON.stringify({ panes: [
      { pane: 'remote', address: `${remoteHost}:seats/tab/remote`, ws: 'seats', workspace: 'Seats', title: 'HAND-06', host: remoteHost, seat: 'HAND-06', reach: 'up', state: 'working' },
    ] }));
    const manager = createCapsuleSpectatorManager({
      core: { list: () => ({ exitCode: 0, message: JSON.stringify(listing) }) } as Parameters<typeof createCapsuleSpectatorManager>[0]['core'],
      store,
      now: () => now,
    });
    const folds = new Map([['seats', false], ['loops', false], [WORKER_SECTION_KEY, false]]);
    const screen = () => layoutSpaceList([
      ...parsePaneRows(JSON.stringify({ ...listing, capsules: manager.sidebarRows() })), ...remote,
    ], 'seat', 80, 48, undefined, 0, [], undefined, 'grouped', undefined, undefined, folds).lines
      .map(line => line.replace(/\u001b\[[0-9;?]*[A-Za-z]/g, '').trimEnd());
    try {
      const empty = manager.sidebarRows().length === 0;
      const missing = manager.openTab('missing');
      store.registerWorker({ id: 'opaque-turn', kind: 'pane-agent', owner: 'UX' });
      store.registerWorker({ id: 'remote-turn', kind: 'pane-agent', owner: 'HAND-06' });
      store.setActualState('opaque-turn', 'done');
      store.setActualState('remote-turn', 'done');
      now += loadSideWorkersPolicy().finishedGraceMs;
      for (const [id, parent] of [['Local task', 'opaque-turn'], ['Remote task', 'remote-turn'], ['Loop task', 'REVIEW-LOOP'], ['Unknown A', 'absent-a'], ['Unknown B', 'absent-b']] as const) {
        store.registerWorker({ id, kind: 'inline-agent', parent });
        store.setActualState(id, 'working');
      }
      const before = store.listWorkers();
      const target = { address: remoteHost, host: remoteHost, cwd: ctx.universeRoot };
      const helpers = new Set<string>();
      const idlePorts = {
        read: () => null,
        close: (address: string) => { helpers.delete(address); },
        sleep: async () => {},
      };
      const denied = await remoteSeatMigrate('HAND-06', target, {
        ...idlePorts,
        open: () => ({ ok: false, line: 'permission denied' }),
      });
      const silent = await remoteSeatMigrate('HAND-06', target, {
        ...idlePorts,
        open: () => {
          helpers.add(target.address);
          return { ok: true, address: target.address, line: '' };
        },
      }, { waitMs: 0 });
      const edges = !denied.ok && denied.line.includes('permission denied')
        && !silent.ok && silent.line.includes('결과 없음') && helpers.size === 0
        && JSON.stringify(store.listWorkers()) === JSON.stringify(before);
      const lines = screen();
      const at = (part: string) => lines.findIndex(line => line.includes(part));
      const under = (owner: string, task: string) => at(owner) >= 0 && at(task) > at(owner) && lines[at(task)]?.includes('↳');
      // Loop rows render their canonical lead label (REVIEW), not the internal REVIEW-LOOP id.
      const nested = under('UX', 'Local task') && under('HAND-06', 'Remote task') && under('REVIEW', 'Loop task');
      const background = lines.filter(line => line.includes('Background')).length === 1 && lines.some(line => line.includes('2 subagents'));
      const noIds = !lines.some(line => /opaque-turn|remote-turn|absent-[ab]|HND-OPS|update-seat/.test(line));
      now += elsGhostPolicy().ghost_after_min * 60_000;
      store.touchWorker('Local task');
      const refreshed = manager.sidebarRows();
      const stale = refreshed.find(row => row.workerId === 'Remote task')?.state === 'stalled'
        && refreshed.find(row => row.workerId === 'Local task')?.state === 'working';
      now += loadSideWorkersPolicy().finishedGraceMs;
      const agedOut = !manager.sidebarRows().some(row => row.workerId === 'Remote task');
      const retained = store.listWorkers().length === before.length && store.getWorker('Remote task')?.actualState === 'working';
      const observed = { empty, missing, edges, denied, silent, nested, background, noIds, stale, agedOut, retained, lines: lines.filter(Boolean) };
      ctx.recorder.event('els-sidebar-owner-group', observed);
      return empty && missing.exitCode !== 0 && missing.message.includes('unknown worker') && edges && nested && background && noIds && stale && agedOut && retained
        ? { ok: true }
        : { ok: false, diff: JSON.stringify(observed) };
    } finally {
      manager.dispose();
      store.close();
    }
  },
}];
