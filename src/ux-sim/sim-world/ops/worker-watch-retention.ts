// WORKER-WATCH-RETENTION — Prune only old finished worker_watch rows while keeping active workers, max seq, and reader results
import { join } from 'node:path';
import { resetOpsValuesMemo, setOpsValue } from '../../../kit/ops-values/live.js';
import { bindWorkerRegistryFront } from '../../../nexus/worker-registry/api.js';
import { WorkerRegistryStore } from '../../../nexus/worker-registry/store.js';
import { readSubagentUxFromStore } from '../../../nexus/worker-registry/subagent-ux.js';
import { createWorkerSelectorSupervisor } from '../../../worker/selector-supervisor.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'WORKER-WATCH-RETENTION',
    title: 'Prune only old finished worker_watch rows while keeping active workers, max seq, and reader results',
    async run(ctx) {
      const stateRoot = join(ctx.universeRoot, 'state');
      const dbPath = join(ctx.universeRoot, 'nexus', 'worker-registry.sqlite');
      resetOpsValuesMemo();

      const setRes = await setOpsValue(
        { key: 'els-worker-ledger.yaml#watch_keep_hours', value: 2, by: 'OP', why: 'sim retention' },
        { stateRoot },
      );
      if (!setRes.ok) {
        return simWorldFailure(`setOpsValue failed: ${setRes.error ?? 'unknown'}`, 'ops-values write failed');
      }

      let nowMs = Date.parse('2026-12-22T00:00:00.000Z');
      const store = new WorkerRegistryStore(dbPath, () => new Date(nowMs));
      try {
        // 5 rows for finished-old (2 registrations + 1 output + 2 stopped)
        store.registerWorker({ id: 'finished-old', kind: 'cli', goal: 'old', owner: 'op' });
        store.appendEvent({ workerId: 'finished-old', type: 'output', detail: 'step' });
        store.deleteWorker('finished-old');
        nowMs += 60_000;
        store.registerWorker({ id: 'finished-old', kind: 'cli', goal: 'old-2', owner: 'op' });
        store.deleteWorker('finished-old');

        // 4 rows for active workers (parent + child)
        nowMs += 60_000;
        store.registerWorker({ id: 'active-parent', kind: 'cli', goal: 'parent', owner: 'op', paneId: 'p1', eventId: 'e1' });
        store.registerWorker({ id: 'active-child', kind: 'inline-agent', goal: 'child', owner: 'op', parent: 'active-parent', eventId: 'e2' });
        store.appendEvent({ workerId: 'active-child', type: 'tool', eventId: 'tool:1:Read:start' });
        store.setActualState('active-child', 'idle');

        // 2 rows for finished-recent within 2h window
        nowMs = Date.parse('2026-12-22T03:30:00.000Z');
        store.registerWorker({ id: 'finished-recent', kind: 'cli', goal: 'recent', owner: 'op' });
        store.deleteWorker('finished-recent');

        nowMs = Date.parse('2026-12-22T04:00:00.000Z');
        const stateSinceBefore = store.stateSince('active-child', 'idle');
        const capsuleBefore = JSON.stringify(store.capsuleEvents('active-child', 10));
        const revBefore = store.currentRevision();
        const supervisor = createWorkerSelectorSupervisor({ store, now: () => new Date(nowMs) });
        const supBefore = JSON.stringify(supervisor.watchEvents(9));

        const freshBefore = new WorkerRegistryStore(dbPath, () => new Date(nowMs));
        const uxBefore = JSON.stringify(readSubagentUxFromStore(freshBefore, { nowMs }).allGroups);
        freshBefore.close();

        const deleted = store.pruneWatch({ stateRoot });
        const remaining = (store.db.query('SELECT COUNT(*) AS c FROM worker_watch').get() as { c: number }).c;
        const liveRows = store.db.query('SELECT worker_id, seq FROM worker_watch ORDER BY seq').all() as { worker_id: string; seq: number }[];
        const archivedRows = store.db.query('SELECT worker_id, seq FROM worker_watch_archive ORDER BY seq').all() as { worker_id: string; seq: number }[];
        ctx.recorder.event('worker_watch.pruned', { deleted, remaining, revBefore, revAfter: store.currentRevision() });

        if (JSON.stringify(liveRows) !== JSON.stringify([
          { worker_id: 'active-parent', seq: 6 },
          { worker_id: 'active-child', seq: 7 },
          { worker_id: 'active-child', seq: 8 },
          { worker_id: 'active-child', seq: 9 },
          { worker_id: 'finished-recent', seq: 10 },
          { worker_id: 'finished-recent', seq: 11 },
        ])) {
          return simWorldFailure(`worker_watch rows=${JSON.stringify(liveRows)} expected active-parent/active-child/finished-recent with seq 6..11`, 'wrong live worker rows');
        }
        if (JSON.stringify(archivedRows) !== JSON.stringify([
          { worker_id: 'finished-old', seq: 1 },
          { worker_id: 'finished-old', seq: 2 },
          { worker_id: 'finished-old', seq: 3 },
          { worker_id: 'finished-old', seq: 4 },
          { worker_id: 'finished-old', seq: 5 },
        ])) {
          return simWorldFailure(`worker_watch_archive rows=${JSON.stringify(archivedRows)} expected only finished-old seq 1..5`, 'wrong archived worker rows');
        }

        if (deleted !== 5) return simWorldFailure(`deleted=${deleted} expected 5`, 'wrong prune count');
        if (remaining !== 6) return simWorldFailure(`remaining=${remaining} expected 6`, 'wrong remaining count');
        if (store.currentRevision() !== 11 || revBefore !== 11) {
          return simWorldFailure(`revision=${store.currentRevision()} expected 11`, 'revision changed');
        }
        if (store.stateSince('active-child', 'idle') !== stateSinceBefore) {
          return simWorldFailure('stateSince changed after prune', 'stateSince mismatch');
        }
        if (JSON.stringify(store.capsuleEvents('active-child', 10)) !== capsuleBefore) {
          return simWorldFailure('capsuleEvents changed after prune', 'capsuleEvents mismatch');
        }
        if (JSON.stringify(supervisor.watchEvents(9)) !== supBefore) {
          return simWorldFailure('selector-supervisor watchEvents changed after prune', 'supervisor mismatch');
        }

        const freshAfter = new WorkerRegistryStore(dbPath, () => new Date(nowMs));
        const uxAfter = JSON.stringify(readSubagentUxFromStore(freshAfter, { nowMs }).allGroups);
        freshAfter.close();
        if (uxAfter !== uxBefore) {
          return simWorldFailure('subagent-ux first read changed after prune', 'subagent-ux mismatch');
        }

        // SSE reconnect from MAX(seq)
        const reader = bindWorkerRegistryFront(store).sseFromLastEventId('11').getReader();
        try {
          store.appendEvent({ workerId: 'active-child', type: 'output', detail: 'sse-ok' });
          const frame = new TextDecoder().decode((await reader.read()).value);
          if (!frame.includes('sse-ok')) {
            return simWorldFailure(`SSE reconnect missed event: ${frame}`, 'sse reconnect failed');
          }
        } finally {
          await reader.cancel();
        }

        // Re-registration preserves generation count (2 pruned + 1 = 3)
        const next = store.registerWorker({ id: 'finished-old', kind: 'cli', goal: 'third', owner: 'op' });
        if (next.generation !== 3) {
          return simWorldFailure(`generation=${next.generation} expected 3`, 'generation count lost');
        }

        // E1 boundary: when the highest seq itself belongs to an expired finished worker, pruneWatch keeps it so MAX(seq) never drops
        const boundaryDb = new WorkerRegistryStore(join(ctx.universeRoot, 'nexus', 'worker-registry-boundary.sqlite'), () => new Date(nowMs));
        try {
          nowMs = Date.parse('2026-12-22T00:00:00.000Z');
          boundaryDb.registerWorker({ id: 'active-keep', kind: 'cli', goal: 'live', owner: 'op' });
          boundaryDb.registerWorker({ id: 'expired-tail', kind: 'cli', goal: 'tail', owner: 'op' });
          boundaryDb.deleteWorker('expired-tail');
          const boundaryRevBefore = boundaryDb.currentRevision();
          nowMs = Date.parse('2026-12-22T04:00:00.000Z');
          const boundaryDeleted = boundaryDb.pruneWatch({ stateRoot });
          if (boundaryDeleted !== 1) {
            return simWorldFailure(`boundaryDeleted=${boundaryDeleted} expected 1`, 'boundary prune count wrong');
          }
          if (boundaryDb.currentRevision() !== boundaryRevBefore) {
            return simWorldFailure(`boundary revision=${boundaryDb.currentRevision()} expected ${boundaryRevBefore}`, 'max seq dropped');
          }
          const boundaryLiveRows = boundaryDb.db.query('SELECT worker_id, seq FROM worker_watch ORDER BY seq').all() as { worker_id: string; seq: number }[];
          const boundaryArchivedRows = boundaryDb.db.query('SELECT worker_id, seq FROM worker_watch_archive ORDER BY seq').all() as { worker_id: string; seq: number }[];
          if (JSON.stringify(boundaryLiveRows) !== JSON.stringify([
            { worker_id: 'active-keep', seq: 1 },
            { worker_id: 'expired-tail', seq: 3 },
          ])) {
            return simWorldFailure(`boundary worker_watch rows=${JSON.stringify(boundaryLiveRows)} expected active-keep seq 1 and expired-tail MAX seq 3`, 'boundary live rows wrong');
          }
          if (JSON.stringify(boundaryArchivedRows) !== JSON.stringify([
            { worker_id: 'expired-tail', seq: 2 },
          ])) {
            return simWorldFailure(`boundary worker_watch_archive rows=${JSON.stringify(boundaryArchivedRows)} expected expired-tail non-max seq 2`, 'boundary archived rows wrong');
          }
          if (!boundaryDb.getWorker('active-keep')) {
            return simWorldFailure('active-keep missing after boundary prune', 'active worker lost');
          }
        } finally {
          boundaryDb.close();
        }

        ctx.recorder.event('simkit.metric', { tasks: 1, completed: 1, hints: 0, calls: 1, timeMs: 1 });
        return { ok: true };
      } finally {
        store.close();
        resetOpsValuesMemo();
      }
    },
  },
];
