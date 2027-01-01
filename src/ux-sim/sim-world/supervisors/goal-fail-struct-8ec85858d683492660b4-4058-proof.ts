import { harvest } from '../fleet/dead-child-not-implemented.js';
import { readLedger } from '../../../kit/fleet-conductor/graph-nodes.js';
import { join } from 'node:path';
import { writeFileSync } from 'node:fs';
import { fleetFailures } from '../../../kit/fleet-conductor/doctor-triage.js';
import { queueGoalWrite, takeGoalQueue } from '../../../kit/fleet-conductor/goal-queue.js';
import type { SimWorldScenario } from '../types.js';

const summary = 'incomplete blocked · subagent incomplete or aborted: Relay requires checkpoint recovery: Error: handed over too often (compactions); a heavier body should continue · CAPSULE_KEPT MISSION-RUN-ONE-PER-GOAL-REST-HQ-ATOMIC-CLAIM-REST-U1 branch=capsule/f5ee61ab-33d head=71d25c9eb9ccef07c582914bb0cf531440fa5770 · turns 2 · session 1f4bb5f6-f8ab-4e3e-b325-1c91bfc19a86 · last reply: Relay requires checkpoint recovery: Error: handed over too often (compactions); a heavier body should continue';
export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-FAIL-STRUCT-8EC85858D683492660B4-4058-PROOF',
  title: 'Relay checkpoint exhaustion names its cause and returns the goal',
  async run(ctx) {
    // The conductor runs on HQ, not in the capsule launching this isolated world.
    const keys = ['FLEET_BATCH_WORK', 'ELANOUS_HARNESS_ENTRANCE', 'ELANOUS_CAPSULE_PROD_DISPATCH'] as const;
    const saved = keys.map(k => process.env[k]);
    let result: ReturnType<typeof harvest>;
    try {
      for (const k of keys) delete process.env[k];
      result = harvest(ctx, 'checkpoint', summary, false, 'subagent');
    } finally {
      keys.forEach((k, i) => { if (saved[i] === undefined) delete process.env[k]; else process.env[k] = saved[i]; });
    }
    const ledger = readLedger({ dir: join(ctx.universeRoot, 'state', 'checkpoint') });
    const outcome = ledger.batches.b?.outcomes?.[0];
    ctx.recorder.event('checkpoint-recovery', { goal: result.goal, cause: outcome?.cause ?? 'missing', class: outcome?.failureClass ?? 'missing' });
    if (outcome?.cause !== 'relay-checkpoint-exhausted') return { ok: false, reason: `wrong cause: ${outcome?.cause}`, diff: 'expected relay-checkpoint-exhausted' };
    if (result.goal !== 'verified/1') return { ok: false, reason: `goal not returned: ${result.goal}`, diff: 'expected verified/1' };
    // A failure harvested before the policy was repaired remains in the real ledger as unnamed.
    const dir = join(ctx.universeRoot, 'state', 'checkpoint');
    if (!outcome || !ledger.goals.g) return { ok: false, reason: 'missing outcome', diff: 'expected saved goal and outcome' };
    outcome.cause = 'unnamed';
    Object.assign(ledger.goals.g, { status: 'autopsy', host: 'pad-1', wait: { code: 'cause-unnamed', since: '2026-12-23T06:00:00.000Z', at: '2026-12-23T06:00:00.000Z', why: 'doctor' } });
    writeFileSync(join(dir, 'ledger.json'), JSON.stringify(ledger));
    const savedLedger = readLedger({ dir });
    const reading = fleetFailures(savedLedger.goals, savedLedger.batches, { now: Date.parse('2026-12-23T07:00:00.000Z'), windowMs: 86400000, settleMs: 0, waitMs: 0 });
    const failure = reading.open.find(f => f.goal === 'g');
    if (failure?.cause !== 'relay-checkpoint-exhausted' || failure.way !== 'partial' || failure.unknown) return { ok: false, reason: `old answer not diagnosed: ${failure?.cause}/${failure?.way}`, diff: 'expected relay-checkpoint-exhausted/partial' };
    queueGoalWrite(dir, { op: 'triage', at: '2026-12-23T07:00:00.000Z', id: 'g', batch: 'b', way: failure.way, cause: failure.cause, note: failure.reason, by: 'RUN-DOCTOR' });
    const taken = takeGoalQueue(dir, savedLedger.goals as Parameters<typeof takeGoalQueue>[1], 10);
    writeFileSync(join(dir, 'ledger.json'), JSON.stringify(savedLedger));
    taken.settle();
    const returned = readLedger({ dir }).goals.g;
    if (returned?.status !== 'verified' || returned.cls !== 'relay-checkpoint-exhausted') return { ok: false, reason: `old goal not returned: ${returned?.status}/${returned?.cls}`, diff: 'expected verified/relay-checkpoint-exhausted' };
    return { ok: true };
  },
}];
