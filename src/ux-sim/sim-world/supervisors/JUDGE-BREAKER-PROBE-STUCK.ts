import { mkdirSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { createLiveCapsuleDoorRunner, readCapsuleReceipts } from '../../../kit/loop-scale-out/capsule-executor.js';
import { capsuleHealth } from '../../../kit/pipeline/index.js';
import { loadPipelineContract } from '../../../kit/pipeline/live.js';
import { lintAgentDir } from '../../../loop-agent/v3/agent-yaml.js';
import { capsuleBreakerProbe, judgeQueueItems, scaleDispatchAndExecute } from '../../../loop-agent/v3/scale-dispatch.js';
import { WorkerRegistryStore } from '../../../nexus/worker-registry/store.js';
import type { SimWorldScenario } from '../types.js';

/** 출처: 12-22 06:57–09:54Z — the breaker was open and every wake's one probe went to CLEAR-FU-49169, whose scene does not exist.
 *  That answer is not counted, so the breaker could not close while eleven other cells waited behind it. */
async function exercise(root: string, seed: number, others: boolean) {
  const graphs = resolve(import.meta.dir, '../../../../graphs');
  const agent = lintAgentDir(join(graphs, 'loop-agents/judge-butler'), { triggersDir: join(graphs, 'triggers') }).compiled!;
  const window = loadPipelineContract()!.capsule.successWindow, min = agent.policies.capsule_success_ratio_min!;
  mkdirSync(root, { recursive: true });
  const ledgerPath = join(root, 'receipts.jsonl'), sceneless = `NO-SCENE-${seed}`, ready = `HAS-SCENE-${seed}`;
  let now = Date.parse('2026-12-22T00:00:00Z');
  const since = new Date(now).toISOString(), step = (agent.scale!.parkMin! / 4) * 60_000; // inside the cool-down: only a counted answer can close it
  const failing = window - Math.ceil(window * min) + 1;
  writeFileSync(ledgerPath, Array.from({ length: window }, (_, i) => JSON.stringify({
    v: 1, capsuleId: `prior-${i}`, finishedAt: since, doorOutcome: { ok: i < window - failing },
  })).join('\n') + '\n');
  const probe = () => capsuleBreakerProbe(ledgerPath, min, agent.scale!.parkMin!, now);
  const live = createLiveCapsuleDoorRunner({ cwd: root }), asked: string[] = [], cells = [sceneless, ...(others ? [ready] : [])];
  const tick = async (head: string, incoming: readonly string[]) => {
    now += step;
    const registry = new WorkerRegistryStore(join(root, 'registry.sqlite'));
    try {
      await scaleDispatchAndExecute({
        agent, registry, nowMs: now, ledgerPath, reconcile: true, breakerProbe: probe,
        hosts: () => [{ name: `sim-${seed}`, healthy: true, freeSlots: 4 }],
        incoming: () => judgeQueueItems({ scaleQueue: incoming.map(cell => ({ cell, since, reason: 'missing', evidenceCommandPresent: true })) }, now, 1, head),
        supplyLanes: () => null, kindCaps: () => ({}), postCard() {}, budgetGate: { authorize: () => ({ ok: true }) },
        signSink: { signerId: agent.address, sign() {} }, scenes: { present: () => false, supply() {} },
        runner: { run(ctx) {
          const cell = ctx.lease.item.cell; asked.push(cell);
          const script = cell === sceneless ? `console.error('Test filter "./src/ux-sim/sim-world/supervisors/absent.test.ts" had no matches in --cwd="."'); process.exit(1)` : '';
          return live.run({ ...ctx, invocation: { ...ctx.invocation, command: process.execPath, args: ['-e', script] } });
        } },
      });
    } finally { registry.close(); }
  };
  const open = probe() !== null;
  await tick('a'.repeat(40), [sceneless]); // the breaker learns this cell has no scene
  await tick('b'.repeat(40), cells);       // an install later the same cell is first in line again
  await tick('c'.repeat(40), cells);
  const counted = readCapsuleReceipts(ledgerPath).slice(window).filter(r => r.doorOutcome.verdict !== 'scene-missing').length;
  return { open, second: asked[1]?.replace(`-${seed}`, ''), counted: counted > 0, streak: capsuleHealth(readCapsuleReceipts(ledgerPath) as never, window).failStreak > 0, stillOpen: probe() !== null };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'JUDGE-BREAKER-PROBE-STUCK', title: 'An open breaker probes a cell that can answer, not one whose scene is known to be missing',
  async run(ctx) {
    const base = join(ctx.universeRoot, `breaker-${ctx.seed}-${ctx.engine}`);
    const observed = { mixed: await exercise(join(base, 'mixed'), ctx.seed, true), alone: await exercise(join(base, 'alone'), ctx.seed, false) };
    ctx.recorder.event('breaker-probe', observed);
    const expected = {
      mixed: { open: true, second: 'HAS-SCENE', counted: true, streak: false, stillOpen: false },
      alone: { open: true, second: 'NO-SCENE', counted: false, streak: true, stillOpen: true },
    };
    return JSON.stringify(observed) === JSON.stringify(expected) ? { ok: true } : { ok: false, reason: 'breaker probe', diff: `expected ${JSON.stringify(expected)}, got ${JSON.stringify(observed)}` };
  },
}];
