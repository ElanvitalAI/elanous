import { join } from 'node:path';
import { createCapsuleSpectatorManager } from '../../../els/capsule-spectator.js';
import { parsePaneRows } from '../../../els/attach-view.js';
import { layoutSpaceList, withCommands } from '../../../els/space-tabs-view.js';
import { workerGroupKey } from '../../../els/side-workers.js';
import { WorkerRegistryStore } from '../../../nexus/worker-registry/store.js';
import { readSubagentUxFromStore } from '../../../nexus/worker-registry/subagent-ux.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'ELS-SIDEBAR-GHOST-RUNS',
    title: 'ELS sidebar stalls and hides orphaned runs',
    async run(ctx) {
      const now = Date.parse('2026-12-07T12:00:00Z');
      let clock = now;
      const store = new WorkerRegistryStore(join(ctx.universeRoot, 'workers.sqlite'), () => new Date(clock));
      const listed = {
        workspaces: [{ id: 'ws', name: 'Work' }],
        panes: [
          { pane: 'live-pty', address: 'ws/tab/live-pty', workspace: 'Work', title: 'PTY parent', state: 'idle', kind: 'eln', pid: 101 },
          { pane: 'exited-pty', address: 'ws/tab/exited-pty', workspace: 'Work', title: 'Exited parent', state: 'exited', pid: 102 },
        ],
      };
      const unexpected = (): never => { throw new Error('The list must be read-only'); };
      const manager = createCapsuleSpectatorManager({
        store,
        now: () => now,
        core: {
          list: () => ({ exitCode: 0, message: JSON.stringify(listed) }),
          openVirtual: unexpected, closeVirtual: unexpected, patchVirtual: unexpected, newPane: unexpected,
        },
      });
      const add = (id: string, minutesAgo: number, parent?: string, kind: 'inline-agent' | 'pane-agent' | 'elan' | 'cli' = 'inline-agent') => {
        clock = now - minutesAgo * 60_000;
        store.registerWorker({ id, goal: id, kind, parent });
        store.setActualState(id, 'working');
      };
      try {
        add('heartbeat-parent', 60, undefined, 'cli');
        add('recent-with-heartbeat', 1, 'heartbeat-parent');
        add('quiet-with-heartbeat', 30 * 60, 'heartbeat-parent');
        add('quiet-with-pty', 30 * 60, 'worker-live-pty');
        add('recent-with-pty', 1, 'live-pty');
        add('future-clock', -3, 'gone');
        add('legacy-no-signal', 20);
        add('exited-parent-child', 20, 'worker-exited-pty', 'elan');
        for (let i = 0; i < 18; i++) add(`stale-${i}`, 20, 'gone', 'pane-agent');
        for (let i = 0; i < 35; i++) add(`old-${i}`, 30 * 60, 'gone');
        clock = now;
        store.touchWorker('heartbeat-parent');

        // The production ls wire and ELS side list share the same registry, including rows which appear in both feeds.
        const capsules = manager.sidebarRows();
        const json = JSON.stringify({ ...listed, capsules });
        const folds = new Map(['gone', '', 'worker-exited-pty', 'heartbeat-parent'].map((id) => [workerGroupKey(id), false]));
        const sidebar = layoutSpaceList(withCommands(parsePaneRows(json), json), 'live-pty', 85, 100,
          undefined, 0, [], undefined, 'status', undefined, undefined, folds, false, undefined, undefined,
          undefined, undefined, readSubagentUxFromStore(store, { nowMs: now }));
        const lines = sidebar.lines.map((line) => line.replace(/\x1b\[[0-9;?]*[A-Za-z]/gu, '').trim());
        const running = capsules.filter((row) => row.workerId !== 'heartbeat-parent' && row.state === 'working').map((row) => row.workerId).sort();
        const stalledLines = sidebar.lines.filter((line) => line.includes('\x1b[33m') && line.includes('parent gone'));
        const hidden = lines.filter((line) => line === '35 stalled hidden').length;
        const expectedRunning = ['future-clock', 'quiet-with-heartbeat', 'quiet-with-pty', 'recent-with-heartbeat', 'recent-with-pty'];
        const visibleOnce = expectedRunning.every((id) => lines.filter((line) => line.includes(id)).length === 1);
        const legacyStalled = stalledLines.some((line) => line.includes('legacy-no-signal'));
        const exitedStalled = stalledLines.some((line) => line.includes('exited-parent-child'));
        const stages = [
          manager.renderView('recent-with-pty')?.includes('stage: unknown'),
          manager.renderView('legacy-no-signal')?.includes('stage: stalled'),
        ];
        const oldVisible = lines.some((line) => /\bold-\d/u.test(line));
        const observed = { running, stalled: stalledLines.length, hiddenSummaryLines: hidden, visibleOnce, legacyStalled, exitedStalled, oldVisible, stages };
        ctx.recorder.event('els.sidebar.ghost-runs', observed);
        if (JSON.stringify(running) !== JSON.stringify(expectedRunning) || stalledLines.length !== 20
          || hidden !== 1 || !visibleOnce || !legacyStalled || !exitedStalled || oldVisible || stages.some((ok) => !ok)) {
          return { ok: false, diff: JSON.stringify(observed) };
        }
        return { ok: true };
      } finally {
        manager.dispose();
        store.close();
      }
    },
  },
];
