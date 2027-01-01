// The generic TC capsule road was retired. Preserve the original retry proof on
// the shared scale dispatcher using security-review work, which still has a door.
import { join } from 'node:path';
import { lintAgentDir } from '../../../loop-agent/v3/agent-yaml.js';
import { scaleDispatchAndExecute } from '../../../loop-agent/v3/scale-dispatch.js';
import { loadScaleState } from '../../../kit/loop-scale-out/index.js';
import { WorkerRegistryStore } from '../../../nexus/worker-registry/store.js';
import type { SimWorldScenario } from '../types.js';

export const legacyDispatchRetry: SimWorldScenario = {
  id: 'GOAL-REPAIR-48655-PROOF',
  title: 'A saved security-review lease resumes once after interruption',
  async run(ctx) {
    const graphs = join(import.meta.dir, '../../../../graphs');
    const agent = lintAgentDir(join(graphs, 'loop-agents/review-loop'), { triggersDir: join(graphs, 'triggers') }).compiled;
    if (!agent?.scale) throw new Error('Missing review scale policy');
    const now = Date.parse('2026-12-22T07:00:00Z');
    const stamp = new Date(now).toISOString();
    const registry = new WorkerRegistryStore(join(ctx.universeRoot, 'retry-workers.sqlite'), () => new Date(now));
    const started: string[] = [];
    const input = (at: number, crash = false) => ({ agent, registry, nowMs: at, pickAt: stamp, now: () => at,
      incoming: () => [{ id: 'PR#123@abcdef0', cell: 'PR#123', head: 'abcdef0', kind: 'security-review' as const, pr: 123, enqueuedAtMs: now, estDurationMs: 1000, estCostUsd: 0 }],
      hosts: () => [{ name: 'review-host', healthy: true, freeSlots: 1 }], budgetGate: { authorize: () => ({ ok: true as const }) },
      supplyLanes: () => null, kindCaps: () => ({}), postCard: () => {},
      runner: { run: async ({ invocation }: { invocation: { args: readonly string[] } }) => { started.push(invocation.args.join(' ')); return { ok: true, exitCode: 0, summary: 'review started' }; } },
      signSink: { signerId: 'REVIEW-LOOP', sign: () => {} },
      ...(crash ? { afterLeaseSave: () => { throw new Error('interrupted after save'); } } : {}),
    });
    try {
      let interrupted = false;
      try { await scaleDispatchAndExecute(input(now, true)); } catch (e) { interrupted = String(e).includes('interrupted after save'); }
      const saved = loadScaleState(registry, agent.id);
      const resumed = await scaleDispatchAndExecute(input(now + 30_000));
      const replay = await scaleDispatchAndExecute(input(now + 40_000));
      ctx.recorder.event('review.retry', { interrupted, saved: saved?.lastDispatchPick, resumed: resumed.assignedShard, replay: replay.assignedShard, started });
      if (!interrupted || saved?.lastDispatchPick?.at !== stamp || resumed.assignedShard !== 'PR#123@abcdef0'
          || replay.assignedShard !== 'PR#123@abcdef0' || replay.executed.length !== 0 || started.length !== 1 || !started[0]?.includes('review 123'))
        return { ok: false, diff: `Saved review lease did not resume once: ${JSON.stringify({ interrupted, saved, resumed, replay, started })}` };
      return { ok: true };
    } finally { registry.close(); }
  },
};
