import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { nodeHarvest, ledgerPath, readLedger, loadFleetConductorPolicy, type GoalRow, type Ledger, type ConductorDeps, type ConductorPorts } from '../../../kit/fleet-conductor/graph-nodes.js';
import { executionYield } from '../../../kit/fleet-conductor/execution-yield.js';
import type { SimWorldScenario } from '../types.js';
import { simWorldScenarios as existing } from './GOAL-CAPSULE-HARVEST-OUTCOME-ROW-PROOF.js';

const at = '2026-12-21T10:00:00.000Z';
export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GREEN-CAPSULE-HARVEST-OUTCOME-ROW-LOST',
  title: 'Harvest preserves mixed capsule outcomes and host loss',
  async run(ctx) {
    const dir = join(ctx.universeRoot, 'loop-agents', 'fleet-conductor'); mkdirSync(dir, { recursive: true });
    const ids = ['PR', 'EVIDENCE', 'EMPTY', 'MISSING'];
    const goals = Object.fromEntries(ids.map(id => [id, { id, version: '0.4.24', priority: 'P0', title: id, kind: 'implement', world: 'fleet', done: 'close with evidence without a PR', route: 'goal', why: 'fixture', at, status: 'placed', batch: 'batch', attempts: 0, triedHosts: [] } satisfies GoalRow]));
    const ledger: Ledger = { goals, pregates: {}, batches: { batch: { id: 'batch', host: 'worker', goals: ids, at, state: 'placed', account: null, executionPath: 'capsule', hostClass: 'local', goalKinds: Object.fromEntries(ids.map(id => [id, 'implement'])) } } };
    const evidence = `CHILD_RESULT EVIDENCE pr=none test-green ${'a'.repeat(40)} 7 pass 0 fail`;
    const ports = { hosts: () => ['worker'], readBatch: () => JSON.stringify({ envelopes: [
      { id: 'PR', state: 'done', summary: 'CHILD_RESULT PR pr=321 head=abcdef1', measurement: { driver: 'child-harness', minutes: 2, rss_mb: 32 } },
      { id: 'EVIDENCE', state: 'done', testedGreen: true, summary: evidence, measurement: { driver: 'subagent', minutes: 3, rss_mb: 128 } },
      { id: 'EMPTY', state: 'done', summary: '', measurement: { driver: 'child-harness', minutes: 4, rss_mb: 64 } },
    ] }), prView: () => null, crossStatus: () => new Map(), mainSubjectsRead: () => [], boardList: () => [] } as unknown as ConductorPorts;
    const d: ConductorDeps = { dir, now: new Date('2026-12-21T10:12:00.000Z'), ports, policy: loadFleetConductorPolicy(), runId: ctx.scenarioId };
    writeFileSync(ledgerPath(d), JSON.stringify(ledger)); nodeHarvest(d);
    const batch = readLedger(d).batches.batch!;
    const event = readFileSync(join(dir, 'events.jsonl'), 'utf8').trim().split('\n').map(s => JSON.parse(s)).find(e => e.kind === 'batch-harvested');
    const expected = [
      ['PR', 'pr', 'CHILD_RESULT PR pr=321 head=abcdef1', 2, 32, 'child-harness'],
      ['EVIDENCE', 'closed-with-evidence', evidence, 3, 128, 'subagent'],
      ['EMPTY', 'agent-fail', 'empty envelope summary (done)', 4, 64, 'child-harness'],
      ['MISSING', 'lost', 'batch finished without an envelope for this goal', 12, null, 'child-harness'],
    ];
    const project = (rows: typeof batch.outcomes) => rows?.map(r => [r.goal, r.class, r.reason, r.wallMin, r.peakRssMb, r.body]);
    const lost = existing.find(s => s.id === 'CAPSULE-HARVEST-HOST-LOST');
    const hostLost = lost && await lost.run({ ...ctx, universeRoot: join(ctx.universeRoot, 'host-lost') });
    const checks: Record<string, boolean> = { row: JSON.stringify(project(batch.outcomes)) === JSON.stringify(expected), event: JSON.stringify(project(event?.outcomes)) === JSON.stringify(expected), yield: executionYield([batch], at).local.implement?.capsule.outputs === 2 && executionYield([{ ...batch, goalKinds: { EVIDENCE: 'implement' } }], at).local.implement?.capsule.outputs === 1, hostLost: hostLost?.ok === true };
    ctx.recorder.event('green.harvest', { checks, row: project(batch.outcomes), event: project(event?.outcomes) });
    const failures = Object.keys(checks).filter(k => !checks[k]);
    return failures.length ? { ok: false as const, diff: failures.join(', ') } : { ok: true as const };
  },
}];
