// Done when: after parent restart, an orphan child registry row is terminal, not working.
// Done when: the orphan's capsule worktree is reclaimed after recovery.
// Done when: a child belonging to a live parent and its worktree are preserved.
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { WorkerRegistryStore } from '../../../nexus/worker-registry/store.js';
import { createWorkerFleet, type FleetDriver } from '../../../worker/fleet.js';
import { createChildHarnessFleetDriver } from '../../../worker/fleet-child-harness.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'CHILD-HARNESS-BATCH-ORPHAN-SWEEP',
  title: 'Recover orphan child capsules and worktrees after parent restart',
  async run(ctx) {
    const root = ctx.universeRoot;
    const store = new WorkerRegistryStore(join(root, 'registry.sqlite'));
    let n = 0;
    // Fake device represents capsule processes and their isolated worktrees; fleet and registry are real.
    const device: FleetDriver = {
      id: 'child-harness',
      async spawn() {
        const ref = ++n === 1 ? 'orphan' : 'live';
        const dir = join(root, 'worktrees', ref);
        mkdirSync(dir, { recursive: true });
        writeFileSync(join(dir, 'work.txt'), ref);
        return { ref, registryId: `capsule:${ref}`, adopt: false };
      },
      async collect() { return { tail: 'working' }; },
      async stop() { return 'stopped'; },
    };
    try {
      const oldParent = createWorkerFleet({ store, drivers: [device] });
      const orphan = await oldParent.spawn({ target: 'child-harness', owner: 'sim', parent: 'dead-parent', goal: 'orphan' });
      const live = await oldParent.spawn({ target: 'child-harness', owner: 'sim', parent: 'live-parent', goal: 'live' });
      if (!orphan.ok || !live.ok) throw new Error(`fixture spawn refused: ${JSON.stringify([orphan, live])}`);
      ctx.recorder.step('parent-restart');
      // A fresh production driver/fleet represents the restarted parent: its in-process capsule map is empty.
      const restarted = createWorkerFleet({ store, drivers: [createChildHarnessFleetDriver()] });
      const attempt = await restarted.stop('capsule:orphan', 'parent restarted');
      const orphanState = store.getWorker('capsule:orphan')?.actualState;
      const liveState = store.getWorker('capsule:live')?.actualState;
      const orphanWorktree = existsSync(join(root, 'worktrees', 'orphan'));
      const liveWorktree = existsSync(join(root, 'worktrees', 'live'));
      ctx.recorder.event('restart-observed', { attempt, orphanState, liveState, orphanWorktree, liveWorktree });
      const checks = [
        { ok: orphanState === 'failed', reason: 'restart does not mark the orphan child registry row terminal', observed: String(orphanState) },
        { ok: orphanWorktree === false, reason: 'restart does not reclaim the orphan capsule worktree', observed: String(orphanWorktree) },
        { ok: liveState === 'working' && liveWorktree === true, reason: 'restart does not preserve the live child and worktree', observed: `${liveState}/${liveWorktree}` },
      ];
      for (const check of checks) ctx.recorder.event('done-when', { ...check });
      const failed = checks.find((check) => !check.ok);
      return failed ? { ok: false, reason: failed.reason, diff: `${failed.reason}; observed ${failed.observed}` } : { ok: true };
    } finally { store.close(); }
  },
}];
