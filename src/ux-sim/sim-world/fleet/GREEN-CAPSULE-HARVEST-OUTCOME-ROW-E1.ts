import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { nodeHarvest, nodePlace, ledgerPath, readLedger, loadFleetConductorPolicy, type GoalRow, type Ledger, type ConductorDeps, type ConductorPorts } from '../../../kit/fleet-conductor/graph-nodes.js';
import { GREEN_EVIDENCE_PERMISSION } from '../../../kit/failure-inbox/green-permission.js';
import { executionYield } from '../../../kit/fleet-conductor/execution-yield.js';
import { contractDocumentBlock } from '../../../kit/goal-contract/index.js';
import type { SimWorldScenario } from '../types.js';

const at = '2026-12-21T10:00:00.000Z';
const proof = { kind: 'sim' as const, ref: 'fleet/GREEN-CAPSULE-HARVEST-OUTCOME-ROW-E1', status: 'new' as const };
const text = contractDocumentBlock({ contract: 'goal-contract@1', goal: 'A', core: [{ id: 'C1', claim: 'Placement skips complete goals', security4: 'unknown', proof }], edges: [{ id: 'E1', case: 'completion is skipped', expect: 'pinned', proof }], universe: [{ id: 'U1', universe: 'test', event: 'place', proof }], sim: { device: 'fleet', status: 'exists' } });

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GREEN-CAPSULE-HARVEST-OUTCOME-ROW-E1', title: 'One run measures harvest outcomes and placement races',
  async run(ctx) {
    const failures: string[] = [];
    const check = (part: string, expected: unknown, actual: unknown) => {
      if (JSON.stringify(expected) !== JSON.stringify(actual)) failures.push(`${part}: expected ${JSON.stringify(expected)}, observed ${JSON.stringify(actual)}.`);
    };
    const runPart = (parts: string[], fn: () => void) => { try { fn(); } catch (error) { for (const part of parts) failures.push(`${part}: expected a completed measurement, observed ${String(error).replace(/[\r\n\u2028\u2029]+/g, ' ')}.`); } };
    const deps = (name: string, ports: ConductorPorts): ConductorDeps => {
      const dir = join(ctx.universeRoot, name, 'loop-agents', 'fleet-conductor'); mkdirSync(dir, { recursive: true });
      return { dir, now: new Date('2026-12-21T10:12:00.000Z'), ports, policy: loadFleetConductorPolicy(), runId: ctx.scenarioId };
    };
    const harvestLedger = (ids: string[]): Ledger => ({ goals: Object.fromEntries(ids.map(id => [id, { id, version: '0.4.24', priority: 'P0', title: id, kind: 'implement', world: 'fleet', done: GREEN_EVIDENCE_PERMISSION, route: 'goal', why: 'fixture', at, status: 'placed', batch: 'batch', attempts: 0, triedHosts: [] } satisfies GoalRow])), pregates: {}, batches: { batch: { id: 'batch', host: 'worker', goals: ids, at, state: 'placed', account: null, executionPath: 'capsule', hostClass: 'local', goalKinds: Object.fromEntries(ids.map(id => [id, 'implement'])) } } });
    const common = { hosts: () => ['worker'], prView: () => null, crossStatus: () => new Map(), mainSubjectsRead: () => [], boardList: () => [] };
    runPart(['lost-host'], () => {
      const d = deps('lost', { ...common, readBatch: () => ({ unreachable: 'synthetic host preempted before collect' }), goingAway: () => true } as unknown as ConductorPorts);
      writeFileSync(ledgerPath(d), JSON.stringify(harvestLedger(['LOST']))); nodeHarvest(d);
      const batch = readLedger(d).batches.batch!;
      check('lost-host', { state: 'lost', goal: 'LOST', class: 'lost', hasReason: true }, { state: batch.state, goal: batch.outcomes?.[0]?.goal, class: batch.outcomes?.[0]?.class, hasReason: !!batch.outcomes?.[0]?.reason });
    });
    runPart(['pr-output', 'evidence-output'], () => {
      const evidence = `CHILD_RESULT EVIDENCE pr=none test-green ${'a'.repeat(40)} 7 pass 0 fail`;
      const d = deps('harvest', { ...common, readBatch: () => JSON.stringify({ envelopes: [{ id: 'PR', state: 'done', summary: 'CHILD_RESULT PR pr=321 head=abcdef1' }, { id: 'EVIDENCE', state: 'done', testedGreen: true, summary: evidence }] }) } as unknown as ConductorPorts);
      writeFileSync(ledgerPath(d), JSON.stringify(harvestLedger(['PR', 'EVIDENCE']))); nodeHarvest(d);
      const batch = readLedger(d).batches.batch!;
      for (const [id, klass] of [['PR', 'pr'], ['EVIDENCE', 'closed-with-evidence']] as const) {
        const outcome = batch.outcomes?.find(row => row.goal === id);
        const outputs = executionYield([{ ...batch, goalKinds: { [id]: 'implement' } }], at).local.implement?.capsule.outputs ?? 0;
        check(id === 'PR' ? 'pr-output' : 'evidence-output', { class: klass, outputs: 1 }, { class: outcome?.class, outputs });
      }
    });
    for (const timing of ['before', 'between'] as const) runPart([`verified-${timing}`, `merged-${timing}`, `open-${timing}`], () => {
      const ids = ['VERIFIED-X', 'MERGED-X', 'OPEN-X'];
      const goals = Object.fromEntries(ids.map(id => [id, { id, version: '0.4.24', kind: 'implement', world: 'fleet', priority: 'P0', title: id, done: '', route: 'goal', why: '', status: 'verified', attempts: 2, at, triedHosts: [], files: ['src/kit/fleet-conductor/graph-nodes.ts', 'src/kit/fleet-conductor/graph-nodes.test.ts'], goal: text } satisfies GoalRow]));
      const ledger: Ledger = { goals, pregates: {}, batches: {} };
      const host = { hostname: 'synthetic-worker', totalRamMb: 65536, freeRamMb: 60000, cpus: 8, load1: 0 };
      let active = timing === 'before', completed = timing === 'before';
      const launches: string[] = [];
      const ports = { hosts: () => active ? [host.hostname] : [], batchHost: () => host, accountPin: () => ({ account: null, why: 'fixture' }), crossStatus: () => new Map(completed ? [['VERIFIED-X', 'verified']] : []), mainSubjectsRead: () => completed ? ['Implement MERGED-X (#4321)'] : [], boardList: () => [], prView: () => null, readBatch: () => null, launch: (_host: string, _id: string, work: Array<{ id: string }>) => { launches.push(...work.map(x => x.id)); return { ok: true, detail: 'accepted' }; } } as unknown as ConductorPorts;
      const d = deps(timing, ports); writeFileSync(ledgerPath(d), JSON.stringify(ledger));
      if (timing === 'between') { nodePlace(d); active = true; completed = true; }
      nodePlace(d);
      const after = readLedger(d);
      for (const [id, name] of [['VERIFIED-X', 'verified'], ['MERGED-X', 'merged']] as const) check(`${name}-${timing}`, { status: 'done', launched: false }, { status: after.goals[id]?.status, launched: launches.includes(id) });
      check(`open-${timing}`, 1, launches.filter(id => id === 'OPEN-X').length);
    });
    ctx.recorder.event('harvest-outcome-row-e1', { failures });
    return failures.length ? { ok: false as const, diff: failures.join('\u2028') } : { ok: true as const };
  },
}];
