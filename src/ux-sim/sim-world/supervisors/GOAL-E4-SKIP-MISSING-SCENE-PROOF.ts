import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { requestScene } from '../../../kit/jud-loop-e4/scene-missing.js';
import { createLiveCapsuleDoorRunner, readCapsuleReceipts } from '../../../kit/loop-scale-out/capsule-executor.js';
import { loadScaleState } from '../../../kit/loop-scale-out/index.js';
import { capsuleHealth } from '../../../kit/pipeline/index.js';
import { loadPipelineContract } from '../../../kit/pipeline/live.js';
import { lintAgentDir } from '../../../loop-agent/v3/agent-yaml.js';
import { capsuleBreakerProbe, judgeQueueItems, scaleDispatchAndExecute } from '../../../loop-agent/v3/scale-dispatch.js';
import { openMsgStore } from '../../../msg/msg-store.js';
import { WorkerRegistryStore } from '../../../nexus/worker-registry/store.js';
import type { SimWorldScenario } from '../types.js';

export async function exercise(root: string, seed: number, target?: { cell: string; head: string; path: string }) {
  const graphs = resolve(import.meta.dir, '../../../../graphs');
  const agent = lintAgentDir(join(graphs, 'loop-agents/judge-butler'), { triggersDir: join(graphs, 'triggers') }).compiled!;
  const window = loadPipelineContract()!.capsule.successWindow;
  const min = agent.policies.capsule_success_ratio_min!;
  const ledgerPath = join(root, 'receipts.jsonl');
  const path = target?.path ?? 'src/ux-sim/sim-world/supervisors/absent.test.ts';
  const cell = target?.cell ?? `SYNTH-E4-${seed}`;
  let now = Date.parse('2026-12-19T00:00:00Z');
  const since = new Date(now).toISOString();
  const step = (agent.scale!.parkMin! + 1) * 60_000;
  const probe = () => capsuleBreakerProbe(ledgerPath, min, agent.scale!.parkMin!, now);
  mkdirSync(join(root, 'src/ux-sim/sim-world/supervisors'), { recursive: true });
  // A full, closed window with room for three more failures. The fourth replaces a success and opens the real breaker.
  const margin = 3;
  const failures = window - Math.ceil(window * min) - margin;
  writeFileSync(ledgerPath, Array.from({ length: window }, (_, i) => JSON.stringify({
    v: 1, capsuleId: `prior-${i}`, finishedAt: since, doorOutcome: { ok: i < margin + 1 || i >= margin + 1 + failures },
  })).join('\n') + '\n');
  const runner = createLiveCapsuleDoorRunner({ cwd: root });
  let runs = 0;
  let signs = 0;
  const mail = openMsgStore(join(root, 'mail.sqlite'));
  async function tick(head: string, diagnostic: string) {
    now += step;
    const registry = new WorkerRegistryStore(join(root, 'registry.sqlite'));
    try {
      const result = await scaleDispatchAndExecute({
        agent, registry, nowMs: now, ledgerPath, reconcile: true, breakerProbe: probe,
        hosts: () => [{ name: `sim-${seed}`, healthy: true, freeSlots: 1 }],
        incoming: () => judgeQueueItems({ scaleQueue: [{ cell, since, reason: 'missing', evidenceCommandPresent: true }] }, now, 1, head),
        supplyLanes: () => null, kindCaps: () => ({}), postCard() {}, budgetGate: { authorize: () => ({ ok: true }) },
        signSink: { signerId: agent.address, sign() { signs++; } },
        scenes: { present: p => existsSync(join(root, p)), supply: row => requestScene(mail, agent.address, row) },
        runner: { run(ctx) {
          runs++;
          const args = ['-e', `console.error(${JSON.stringify(diagnostic)}); process.exit(1)`];
          return runner.run({ ...ctx, invocation: { ...ctx.invocation, command: process.execPath, args } });
        } },
      });
      if (loadScaleState(registry, agent.id)!.active.length) throw new Error('Orphan lease');
      return result;
    } finally { registry.close(); }
  }
  try {
    const firstHead = target?.head ?? 'a'.repeat(40);
    for (let i = 0; i < 5; i++) await tick(firstHead, `Test filter "./${path}" had no matches in --cwd="."\nother line\nlast line`);
    if (target) {
      const expected = `[scene-missing] ${target.cell}@${target.head} — supply and register ${target.path} as a hand cell. E4 resumes when the scene appears or the head changes.`;
      if (mail.list('TC')[0]?.body !== expected) throw new Error('Incorrect scene supply request');
    }
    const rows = readCapsuleReceipts(ledgerPath).slice(window);
    const first = { runs, breakerOpen: probe() !== null, supply: mail.list('TC').length, receipts: rows.length,
      verdict: rows[0]?.doorOutcome.verdict, counted: capsuleHealth(rows, window).window, signs };
    const second = await tick('b'.repeat(40), `ENOENT: no such file or directory, open '${path}'`);
    writeFileSync(join(root, path), '// supplied');
    const reopened = await tick('b'.repeat(40), 'Assertion failed');
    return { first, newHead: second.executed[0]?.commitReason, supplied: reopened.executed[0]?.commitReason, supply: mail.list('TC').length };
  } finally { mail.close(); }
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-E4-SKIP-MISSING-SCENE-PROOF', title: 'Missing E4 scene requests supply once across dispatcher restarts',
  async run(ctx) {
    const result = await exercise(join(ctx.universeRoot, `e4-missing-${ctx.seed}-${ctx.engine}`), ctx.seed);
    ctx.recorder.event('e4.scene-missing', result);
    const f = result.first;
    return f.runs === 1 && !f.breakerOpen && f.supply === 1 && f.receipts === 1 && f.verdict === 'scene-missing'
      && !f.counted && !f.signs && result.newHead === 'scene-missing' && result.supplied === 'door-failed' && result.supply === 2
      ? { ok: true } : { ok: false, reason: 'E4 scene routing', diff: JSON.stringify(result) };
  },
}];
