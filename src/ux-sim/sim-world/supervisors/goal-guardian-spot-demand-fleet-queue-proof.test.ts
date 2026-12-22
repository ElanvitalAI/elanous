import { expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { capacityAskOf } from '../../../kit/fleet-conductor/index.js';
import { spotAskPath } from '../../../res-graphs/kpi-capacity.js';
import { loadFleetConductorPolicy, nodeHarvest, nodePlace, nodeRead, readLedger, type ConductorDeps, type GoalRow } from '../../../kit/fleet-conductor/graph-nodes.js';
import { repairDepth } from '../../../kit/fleet-conductor/spot-proof.js';
import { nodeFacts, readHandProof, type StageSlots } from '../../../res-graphs/spot-workers.js';
import { spotWorld } from '../fleet/guardian-spot-workers.js';

const policy = loadFleetConductorPolicy();
const repair = policy.board.kinds.find(k => k.repairsPr)!;
const row = (id: string, kind: string, at: string): GoalRow => ({
  id, kind, status: 'verified', at, priority: 'P0', world: 'supervisors', version: '0.4.20',
  title: id, done: id, why: id, goal: id, route: 'goal', attempts: 0, triedHosts: [], // source: R-TST16 · nodeRoute initializes new goals with zero attempts
});

test('supervisors/GOAL-GUARDIAN-SPOT-DEMAND-FLEET-QUEUE-PROOF · idle pregate, 20 repairs → warm, prove once, promote', async () => {
  const root = mkdtempSync(join(tmpdir(), 'repair-spot-'));
  const dir = join(root, 'seat', 'conductor');
  mkdirSync(dir, { recursive: true });
  let output: string | null = null;
  let stale = false;
  let slots = 1;
  const hands = (): string[] => Object.keys(w.registry).filter(h => (w.registry[h]!.roles as string[]).includes('hand'));
  const w = spotWorld(dir, {
    relayRoom: async () => ({ slots }), conductorDir: dir, launchHosts: hands, lease: async () => ({ ok: true, detail: 'leased' }),
    readBatch: () => output,
    stageSlots: (): StageSlots => stale
      ? { at: new Date(0).toISOString(), stages: { ratchet: { queueDepth: 30 } } }
      : ({ stages: { land: { localRoom: 1, cap: 1, queueDepth: 0, kpi: { waitPerSlot: 0 } } } }), // source: R-TST16 · GUARDIAN-SPOT-DEMAND-FLEET-QUEUE idle lane fixture
  });
  try {
    w.setPressure(false);
    const at = w.now.toISOString();
    const ledger = readLedger({ dir });
    const save = () => writeFileSync(join(dir, 'ledger.json'), JSON.stringify(ledger));
    for (let i = 1; i <= 20; i++) {
      const g = row(repair.prefix + i, repair.kind, at);
      ledger.goals[g.id] = g;
    }
    save();
    stale = true;
    slots = 0;
    await nodeFacts(w.deps());
    const plan = () => JSON.parse(readFileSync(join(w.root, 'spot-workers/facts.json'), 'utf8')).demand.plan;
    expect(plan()).toMatchObject([{ stage: 'impl', forecast: 20, servable: 0, workers: 0 }]);
    slots = 20;
    await nodeFacts(w.deps());
    expect(plan()).toMatchObject([{ stage: 'impl', forecast: 20, servable: 20, workers: 1 }]);
    stale = false;
    // r2 M3: DSP writes an impl ask while all 20 repairs still await proof.
    mkdirSync(join(w.root, 'kpi-capacity'), { recursive: true });
    const ask = capacityAskOf({ deficit: 1, freeHosts: 0, waiting: 20, hostSlots: [] }, policy, w.now);
    expect(ask).not.toBeNull();
    writeFileSync(spotAskPath(w.root), JSON.stringify({ at, ...ask, stage: 'impl', by: 'DSP' }));
    await w.walk('guardian-spot-workers');
    expect(Object.keys(w.registry)).toHaveLength(1);
    expect(plan()).toMatchObject([{ stage: 'impl', workers: 1 }]);
    const host = Object.keys(w.registry)[0]!;
    expect(hands()).toEqual([]);
    expect(w.events().filter(e => e.kind === 'hand-proof-request')).toMatchObject([{ host, repairs: 20 }]);
    const launches: string[][] = [];
    const d: ConductorDeps = { now: w.now, dir, runId: 'proof', policy, ports: {
      hosts: (_, placement) => placement ? placement.candidates.map(c => c.host) : hands(), preemptible: h => w.registry[h]?.preemptible === true, proofAllowed: h => h === host,
      boards: () => [], throughput: () => ({ lands: null, target: null }), boardList: () => [], boardSet: () => true,
      brain: async () => null, accountPin: () => ({ account: null, why: 'leased' }),
      launch: (h, _, goals) => { launches.push([h, ...goals.map(g => g.id)]); return { ok: true, detail: 'started' }; },
      readBatch: () => output, pregateStart: () => ({ ok: true, detail: '' }), pregatePoll: () => null,
      prView: () => null, prReady: () => true, mail: () => false,
    } };
    await nodeRead(d);
    expect(JSON.parse(readFileSync(join(dir, 'candidates.json'), 'utf8')).capacity.featureWant).toBe(1);
    nodePlace(d);
    expect(launches).toEqual([]); // repair PRs never go through an unauthenticated capsule
    for (const id of ['FIRST', 'SECOND']) ledger.goals[id] = row(id, policy.board.defaultKind, at);
    save();
    expect(nodePlace(d).outcome).toBe('placed');
    nodePlace(d);
    expect(launches).toEqual([[host, 'FIRST']]);
    expect(Object.values(readLedger(d).batches)).toMatchObject([{ host, executionPath: 'capsule', ship: true }]);
    w.tick(1);
    await nodeFacts(w.deps());
    expect(hands()).toEqual([]);
    output = JSON.stringify({ plan: { slots: { slots: 1 } }, envelopes: [
      { id: 'FIRST', state: 'done', summary: 'CHILD_RESULT FIRST pr=42 head=aaaaaaaaaaaa expect=green' },
    ] });
    nodeHarvest({ ...d, now: w.now });
    await nodeFacts(w.deps());
    expect(hands()).toEqual([host]);
    const family = w.deps().policy.offers.find(o => o.id === w.fleet().workers[0]!.offerId)!.imageFamily;
    expect(readHandProof(w.deps(), family)?.envelopes).toEqual([{ id: 'FIRST', state: 'done', pr: 42 }]);
    await nodeFacts(w.deps());
    expect(w.events().filter(e => e.kind === 'hand-proof-request')).toHaveLength(1);
    expect(nodePlace({ ...d, now: w.now }).outcome).toBe('placed');
    expect(launches.at(-1)).toEqual([host, 'SECOND']);
  } finally { w.restoreEnv(); rmSync(root, { recursive: true, force: true }); }
});

test('outstanding red rows and queued goals count once per PR, settled work does not count', () => {
  const g = row(repair.prefix + 7, repair.kind, new Date(0).toISOString());
  const red = { state: 'red' as const, pr: 7, version: null, world: null, cell: null, at: g.at, tried: [], requeues: 0 };
  const ledger = { batches: {}, goals: { [g.id]: g }, pregates: { 7: red, 8: { ...red, pr: 8 } } };
  expect(repairDepth(ledger, policy)).toBe(2);
  g.status = 'done';
  expect(repairDepth({ ...ledger, pregates: {} }, policy)).toBe(0);
});

test('lease refusal preserves demand and a mismatched capsule cannot confer hand', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'repair-proof-refused-'));
  let leased = false;
  const w = spotWorld(dir, {
    stageSlots: () => ({ stages: { impl: { queueDepth: 0 } } }),
    relayRoom: async () => ({ slots: 1 }), conductorDir: dir, lease: async () => ({ ok: leased, detail: 'lease' }),
    readBatch: () => JSON.stringify({ plan: { slots: { slots: 1 } }, envelopes: [
      { id: 'UNRELATED', state: 'done', summary: 'CHILD_RESULT UNRELATED pr=42 head=aaaaaaaaaaaa' },
    ] }),
  });
  try {
    w.setPressure(false);
    const g = row(repair.prefix + 7, repair.kind, w.now.toISOString());
    const ledger = readLedger({ dir });
    ledger.goals[g.id] = g;
    const save = () => writeFileSync(join(dir, 'ledger.json'), JSON.stringify(ledger));
    save();
    await w.walk('guardian-spot-workers');
    const host = Object.keys(w.registry)[0]!;
    expect(w.events().filter(e => e.kind === 'hand-proof-request')).toHaveLength(0);
    leased = true;
    w.tick(1);
    await nodeFacts(w.deps());
    const at = w.now.toISOString();
    expect(w.events().filter(e => e.kind === 'hand-proof-request')).toMatchObject([{ host, at }]);
    ledger.batches.probe = { host, id: 'probe', at, proofRequest: at, account: null, goals: ['EXPECTED'], state: 'harvested' };
    save();
    w.tick(1);
    await nodeFacts(w.deps());
    expect(w.registry[host]!.roles).not.toContain('hand');
    expect(w.events().filter(e => e.kind === 'hand-proof')).toMatchObject([{ ok: false }]);
    expect(w.events().filter(e => e.kind === 'hand-proof-request')).toHaveLength(2);
  } finally { w.restoreEnv(); rmSync(dir, { recursive: true, force: true }); }
});
