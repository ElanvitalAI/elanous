import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { loadFleetBatchPolicy } from '../../../worker/fleet-batch.js';
import { preflightBatchGoal, preflightBatchPlacement } from '../../../worker/fleet-batch-preflight.js';
import { loadFleetConductorPolicy, nodePlace, nodeHarvest, nodeAutopsy, nodeCards, readLedger, type ConductorPorts, type BatchGoalRow } from '../../../kit/fleet-conductor/graph-nodes.js';
import { GREEN_EVIDENCE_PERMISSION } from '../../../kit/failure-inbox/green-permission.js';
import { executionYield } from '../../../kit/fleet-conductor/execution-yield.js';
import type { SimWorldScenario } from '../types.js';

const proof = { kind: 'sim', ref: 'fleet/X', status: 'new' };
const goal = 'No shadow mode.\n## CONTRACT\n```yaml\n' + JSON.stringify({
  contract: 'goal-contract@1', sim: { device: 'fleet', status: 'exists' },
  core: [{ id: 'C1', claim: 'Launch a capsule', security4: 'none', proof }],
  edges: [{ id: 'E1', case: 'Unknown worker', expect: 'fixed', proof }],
  universe: [{ id: 'U1', universe: 'test', event: 'Synthetic launch', proof }],
}) + '\n```';

const placement: SimWorldScenario = {
  id: 'CAPSULE-PREFLIGHT-AT-PLACEMENT',
  title: 'Capsule preflight protects placement, attempts and yield',
  async run(ctx) {
    const now = new Date('2026-12-21T00:00:00Z');
    const policy = loadFleetConductorPolicy();
    const batchPolicy = loadFleetBatchPolicy();
    const results = [];
    for (const id of ['UNKNOWN', 'LINT', 'VALID']) {
      const dir = join(ctx.universeRoot, id, 'state', 'fleet-conductor');
      mkdirSync(dir, { recursive: true });
      const files = id === 'LINT' ? ['src/foo.ts'] : ['src/foo.ts', 'src/foo.test.ts'];
      const row = { id, goal, files, version: '0.4.24', kind: 'implement', world: 'ops', priority: 'P0', title: id,
        done: 'Launch', route: 'goal', why: '', status: 'verified', attempts: 1, at: now.toISOString(), triedHosts: [] };
      writeFileSync(join(dir, 'ledger.json'), JSON.stringify({ goals: { [id]: row }, batches: {}, pregates: {} }));
      const launches: string[] = [];
      const cards: string[] = [];
      const host = { hostname: 'hand-a', totalRamMb: 65536, freeRamMb: 60000, cpus: 8, load1: 0 };
      const facts = { hosts: [{ host: 'hq' }, { host: 'hand-a' }] };
      const hqs = id === 'UNKNOWN' ? ['hand-a'] : ['hq'];
      const ports = {
        hosts: () => ['hand-a'], preemptible: () => false,
        capsulePreflight: (_host: string, rows: BatchGoalRow[]) => ({
          goals: Object.fromEntries(rows.flatMap(r => {
            const { error } = preflightBatchGoal(r, process.cwd(), now);
            return error ? [[r.id, error]] : [];
          })),
          placement: preflightBatchPlacement(host, facts, hqs, batchPolicy),
        }),
        accountPin: () => ({ account: null, why: '' }),
        launch: (_host: string, _batch: string, rows: BatchGoalRow[]) => { launches.push(...rows.map(r => r.id)); return { ok: true, detail: '' }; },
        mail: (_key: string, _from: string, _to: string, body: string) => { cards.push(body); return true; },
        readBatch: () => JSON.stringify({ plan: { slots: { slots: 1 } }, envelopes: [
          { id, state: 'refused', summary: 'HQ identity unknown — refuse_local_on_hq requires a verified host' },
        ] }),
      } as unknown as ConductorPorts;
      const d = { dir, now, policy, ports, runId: id };
      nodePlace(d);
      const rewritten = id === 'LINT' && readLedger(d).goals[id]?.status === 'routed';
      if (rewritten) {   // a refused text is written anew once; the same refusal of the new text is a card
        const l = readLedger(d);
        l.goals[id] = { ...l.goals[id]!, goal, status: 'verified' };
        writeFileSync(join(dir, 'ledger.json'), JSON.stringify(l));
        nodePlace({ ...d, now: new Date(+now + 60_000) });
      }
      nodeCards(d);
      if (id === 'VALID') { nodeHarvest(d); nodeAutopsy(d); }
      const ledger = readLedger(d);
      const g = ledger.goals[id]!;
      const batches = Object.values(ledger.batches);
      results.push({ launches, batches: batches.length, status: g.status, attempts: g.attempts,
        lint: cards.some(body => body.includes('goal lint (test-file): code goal declares no *.test.* file') && body.includes('src/foo.ts')),
        ...(id === 'LINT' ? { rewritten } : {}),
        ...(id === 'VALID' ? { outcome: batches[0]?.outcomes?.[0]?.class,
          goals: executionYield(batches, '').local.implement?.capsule.goals ?? 0 } : {}) });
    }
    // Worker output can contain a no-input preflight refusal alongside a completed goal; harvesting it must requeue
    // the refused goal without cooling down the host, so a healthy pending goal places on the same host immediately.
    const mixedDir = join(ctx.universeRoot, 'mixed', 'state', 'fleet-conductor');
    mkdirSync(mixedDir, { recursive: true });
    const row = (id: string, batch: string | undefined, status: 'placed' | 'verified' = 'placed',
      files = ['src/foo.ts', 'src/foo.test.ts'], priority = 'P0') => ({
      id, goal, files, version: '0.4.24', kind: 'implement', world: 'ops', priority, title: id,
      done: GREEN_EVIDENCE_PERMISSION, route: 'goal', why: '', status, attempts: 1, at: now.toISOString(), triedHosts: [],
      ...(batch ? { batch } : {}),
    });
    const batch = (id: string, goals: string[], host = 'hand-a') => ({ id, host, goals, at: now.toISOString(), state: 'placed', account: null,
      executionPath: 'capsule', hostClass: 'local', goalKinds: Object.fromEntries(goals.map(id => [id, 'implement'])) });
    writeFileSync(join(mixedDir, 'ledger.json'), JSON.stringify({
      goals: {
        NOINPUT: row('NOINPUT', 'mixed', 'placed', ['src/foo.ts', 'src/foo.test.ts'], 'P1'),
        OK: row('OK', 'mixed'),
        UNKNOWN: row('UNKNOWN', 'unreadable'),
        NEXT: row('NEXT', undefined, 'verified', ['src/bar.ts', 'src/bar.test.ts'], 'P0'),
      },
      batches: { mixed: batch('mixed', ['NOINPUT', 'OK']), unreadable: batch('unreadable', ['UNKNOWN'], 'hand-b') }, pregates: {},
    }));
    const nextLaunches: string[] = [];
    const mixedPorts = {
      hosts: () => ['hand-a'], preemptible: () => false,
      accountPin: () => ({ account: null, why: '' }),
      launch: (_host: string, _batch: string, rows: BatchGoalRow[]) => { nextLaunches.push(...rows.map(r => r.id)); return { ok: true, detail: '' }; },
      readBatch: (_host: string, id: string) => id === 'unreadable' ? null : JSON.stringify({ plan: { slots: { slots: 1 } }, envelopes: [
        { id: 'NOINPUT', state: 'refused', refusal: 'no-input', summary: 'the goal has no contract' },
        { id: 'OK', state: 'done', testedGreen: true, summary: `CHILD_RESULT OK pr=none test-green ${'a'.repeat(40)} 1 pass 0 fail` },
      ] }),
      mail: () => true,
    } as unknown as ConductorPorts;
    const mixedDeps = { dir: mixedDir, now, policy, ports: mixedPorts, runId: 'mixed' };
    nodeHarvest(mixedDeps);
    const mixed = readLedger(mixedDeps);
    nodePlace(mixedDeps);
    const afterPlace = readLedger(mixedDeps);
    const observed = { refused: [mixed.goals.NOINPUT?.status, mixed.goals.NOINPUT?.cls, mixed.goals.NOINPUT?.attempts],
      completed: mixed.goals.OK?.status, outcome: mixed.batches.mixed?.outcomes?.find(o => o.goal === 'NOINPUT')?.class,
      yieldGoals: executionYield([mixed.batches.mixed!], '').local.implement?.capsule.goals,
      unreadable: [mixed.batches.unreadable?.state, mixed.goals.UNKNOWN?.status],
      hostHeld: Boolean(mixed.hostHolds?.['hand-a']),
      nextPlaced: [nextLaunches.includes('NEXT'), afterPlace.goals.NEXT?.status, afterPlace.goals.NEXT?.host] };
    const want = { refused: ['verified', 'infra', 1], completed: 'done', outcome: 'preflight', yieldGoals: 1,
      unreadable: ['placed', 'placed'], hostHeld: false, nextPlaced: [true, 'placed', 'hand-a'] };
    if (JSON.stringify(observed) !== JSON.stringify(want)) return { ok: false, reason: 'mixed worker preflight', diff: JSON.stringify({ observed, want }) };
    ctx.recorder.event('capsule-preflight', { results, observed });
    const expected = [
      { launches: [], batches: 0, status: 'verified', attempts: 1, lint: false },
      { launches: [], batches: 0, status: 'carded', attempts: 1, lint: true, rewritten: true },
      { launches: ['VALID'], batches: 1, status: 'verified', attempts: 1, lint: false, outcome: 'preflight', goals: 0 },
    ];
    return JSON.stringify(results) === JSON.stringify(expected) ? { ok: true }
      : { ok: false, reason: 'capsule preflight', diff: JSON.stringify(results) };
  },
};

export const simWorldScenarios: readonly SimWorldScenario[] = [placement,
  { ...placement, id: 'GOAL-LAND-REPAIR-50172-PROOF' },
];
