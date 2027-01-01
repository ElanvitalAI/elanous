// FLEET-OUTCOME-STOP — Stop only failing hosts and brains from harvested outcomes while healthy fleet members continue.
// Real: `nodePlace`, `loadFleetConductorPolicy`, `OpsValueStore`, `fleet-conductor.yaml#outcome_stop_on`.
// Synthetic: fake host/brain/launch ports and harvested batch ledger in `ctx.universeRoot`.
import assert from 'node:assert/strict';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  loadFleetConductorPolicy,
  nodePlace,
  readLedger,
  type ConductorDeps,
  type ConductorPorts,
  type GoalRow,
  type Ledger,
} from '../../../kit/fleet-conductor/graph-nodes.js';
import { OpsValueStore } from '../../../kit/ops-values/store.js';
import type { SimWorldScenario } from '../types.js';

const T0 = Date.parse('2026-12-29T00:00:00Z');

function setOutcomeStopOn(root: string, value: 0 | 1): void {
  const store = OpsValueStore.open(root)!;
  try {
    store.set('fleet-conductor.yaml#outcome_stop_on', value, 'OP', 'scene', null, new Date(T0).toISOString());
  } finally {
    store.close();
  }
}

interface WorldOpts {
  readonly root: string;
  readonly on?: boolean;
  readonly hosts?: readonly string[];
  readonly hostBatchesMax?: number;
  readonly onlyCodex?: boolean;
  readonly batches?: Ledger['batches'];
  readonly goals?: Ledger['goals'];
}

function makeWorld(opts: WorldOpts) {
  const root = opts.root;
  const dir = join(root, 'loop-agents', 'fleet-conductor');
  mkdirSync(dir, { recursive: true });
  const policy = loadFleetConductorPolicy();
  if (opts.on !== undefined) setOutcomeStopOn(root, opts.on ? 1 : 0);

  const hosts = opts.hosts ?? ['h1', 'h2', 'h3'];
  const launched: Array<{ host: string; batch: string; goals: string[]; brain?: string }> = [];

  const goal = (id: string): GoalRow => ({
    id,
    title: id,
    kind: 'implement',
    priority: 'P0',
    version: 'sim',
    world: 'land',
    route: 'goal',
    goal: `Do ${id}\n\n## CONTRACT\n\`\`\`yaml\n{\n  "contract": "goal-contract@1",\n  "core": [{ "id": "C1", "claim": "Works", "security4": "none", "proof": { "kind": "unit", "ref": "test/x.test.ts", "status": "new" } }],\n  "edges": [{ "id": "E1", "case": "Empty", "expect": "pinned", "proof": { "kind": "unit", "ref": "test/x.test.ts", "status": "new" } }],\n  "universe": [{ "id": "U1", "universe": "test", "event": "Runs", "proof": { "kind": "unit", "ref": "test/x.test.ts", "status": "new" } }]\n}\n\`\`\`\n`,
    why: '',
    done: '',
    status: 'verified',
    at: new Date(T0).toISOString(),
    attempts: 0,
    triedHosts: [],
    files: [`${id}.ts`],
  });

  const goals: Ledger['goals'] = opts.goals ?? Object.fromEntries(
    Array.from({ length: 12 }, (_, i) => [`G-${i + 1}`, goal(`G-${i + 1}`)]),
  );

  const save = (l: Ledger) => writeFileSync(join(dir, 'ledger.json'), JSON.stringify(l));
  save({ goals, batches: opts.batches ?? {}, pregates: {} });
  writeFileSync(
    join(dir, 'execution.json'),
    JSON.stringify({ run: 'scene', limited: {}, paths: { local: { implement: 'capsule' }, spot: {} } }),
  );

  const ports = {
    hosts: () => [...hosts],
    resourceRoom: () => ({ left: 2, slots: 6 }),
    accountPin: (_host: string, spread?: { readonly full?: readonly string[] }) => {
      const full = new Set(spread?.full ?? []);
      if (!full.has('codex')) {
        return { account: null, why: 'codex', brain: { route: 'codex', payer: 'codex' } };
      }
      if (!opts.onlyCodex && !full.has('claude')) {
        return { account: null, why: 'claude', brain: { route: 'claude', payer: 'claude' } };
      }
      return { account: null, why: 'all brains stopped', wait: 'all brains stopped' };
    },
    launch: (host: string, batch: string, batchGoals: ReadonlyArray<{ id: string }>) => {
      const l = readLedger({ dir });
      const b = l.batches[batch];
      const brain = b?.brain?.payer ?? b?.brain?.route;
      launched.push({ host, batch, goals: batchGoals.map(g => g.id), ...(brain ? { brain } : {}) });
      return { ok: true, detail: 'ok' };
    },
  } as unknown as ConductorPorts;

  const d = (min = 0, runId = `run-${min}`): ConductorDeps => ({
    dir,
    now: new Date(T0 + min * 60_000),
    runId,
    ports,
    policy: {
      ...policy,
      yield: { ...policy.yield, explorationShare: 0 },
      placement: { ...policy.placement, hostBatchesMax: opts.hostBatchesMax ?? 3 },
    },
  });

  const events = (): Array<Record<string, unknown>> =>
    readFileSync(join(dir, 'events.jsonl'), 'utf8')
      .trim()
      .split('\n')
      .filter(Boolean)
      .map(line => JSON.parse(line) as Record<string, unknown>);

  return { dir, d, goal, launched, save, events };
}

function harvestedBatch(
  id: string,
  host: string,
  payer: string,
  atMin: number,
  outcomes: Array<{ goal: string; class: string; failureClass?: string; cause?: string }>,
): Ledger['batches'][string] {
  const iso = new Date(T0 + atMin * 60_000).toISOString();
  return {
    id,
    host,
    goals: outcomes.map(o => o.goal),
    at: iso,
    finishedAt: iso,
    state: 'harvested',
    account: null,
    executionPath: 'capsule',
    brain: { route: payer, payer },
    outcomes: outcomes.map(o => ({
      goal: o.goal,
      class: o.class as never,
      reason: o.class === 'pr' ? 'pr opened' : 'failed',
      wallMin: null, peakRssMb: null, body: 'child-harness' as const,
      ...(o.failureClass ? { failureClass: o.failureClass } : {}),
      ...(o.cause ? { cause: o.cause } : {}),
    })),
  };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'FLEET-OUTCOME-STOP',
    title: 'Stop only failing hosts and brains from harvested outcomes while healthy fleet members continue',
    async run(ctx) {
      const root = ctx.universeRoot;

      // C1-HOST + U1: 3 hosts, 2 brains. h1 has 4/5 bad in last hour -> h1 stops, h2 and h3 continue.
      const c1Host = makeWorld({
        root: join(root, 'c1-host'),
        on: true,
        hostBatchesMax: 1,
        batches: {
          b1: harvestedBatch('b1', 'h1', 'claude', -20, [
            { goal: 'p1', class: 'failed' },
            { goal: 'p2', class: 'failed' },
            { goal: 'p3', class: 'failed' },
            { goal: 'p4', class: 'failed' },
            { goal: 'p5', class: 'pr' },
          ]),
          b2: harvestedBatch('b2', 'h2', 'claude', -20, [
            { goal: 'q1', class: 'pr' },
            { goal: 'q2', class: 'pr' },
            { goal: 'q3', class: 'pr' },
            { goal: 'q4', class: 'pr' },
            { goal: 'q5', class: 'pr' },
          ]),
          b3: harvestedBatch('b3', 'h3', 'codex', -20, [
            { goal: 'r1', class: 'pr' },
            { goal: 'r2', class: 'pr' },
            { goal: 'r3', class: 'pr' },
            { goal: 'r4', class: 'pr' },
            { goal: 'r5', class: 'pr' },
          ]),
        },
      });
      nodePlace(c1Host.d(0));
      const c1Hosts = c1Host.launched.map(x => x.host);
      assert.equal(c1Hosts.includes('h1'), false, `C1-HOST: h1 should be stopped, got ${JSON.stringify(c1Hosts)}`);
      assert.equal(c1Hosts.includes('h2'), true, `C1-HOST: h2 should continue, got ${JSON.stringify(c1Hosts)}`);
      assert.equal(c1Hosts.includes('h3'), true, `C1-HOST: h3 should continue, got ${JSON.stringify(c1Hosts)}`);

      // Both the outcome stop and main's operator-hold notice must survive the same placement and reread.
      const combined = makeWorld({ root: join(root, 'combined'), on: true, hostBatchesMax: 1, batches: {
        bad: harvestedBatch('bad', 'h1', 'claude', -20, [
          { goal: 'a', class: 'failed' }, { goal: 'b', class: 'failed' },
          { goal: 'c', class: 'failed' }, { goal: 'd', class: 'failed' }, { goal: 'e', class: 'pr' },
        ]),
      } });
      const combinedLedger = readLedger(combined.d());
      combinedLedger.operatorHostHolds = { h2: { at: '2026-12-29T00:00:00.000Z', until: '2026-12-29T02:00:00.000Z', why: 'maintenance', by: 'OP' } };
      combined.save(combinedLedger);
      nodePlace(combined.d());
      const combinedRead = readLedger(combined.d());
      assert.ok(combinedRead.outcomeStops?.hosts?.h1?.stoppedAt, 'outcome stop survives ledger reread');
      assert.ok(combinedRead.operatorHostHoldReports?.h2, 'operator hold report survives ledger reread');
      assert.equal(combined.launched.some(x => x.host === 'h1' || x.host === 'h2'), false, 'both held hosts are excluded');
      assert.ok(combined.launched.some(x => x.host === 'h3'), 'healthy host remains available');
      nodePlace(combined.d(1));
      assert.equal(combined.events().filter(e => e.kind === 'operator-host-hold-unreleased' && e.host === 'h2').length, 1, 'hold reported only once across ticks');

      // C1-BRAIN: codex has 4/5 bad across healthy hosts -> codex stops, claude continues; if only codex exists, nothing launches on codex.
      const brainBatches = {
        b1: harvestedBatch('b1', 'h1', 'codex', -20, [
          { goal: 'x1', class: 'failed' },
          { goal: 'x2', class: 'failed' },
        ]),
        b2: harvestedBatch('b2', 'h2', 'codex', -15, [
          { goal: 'x3', class: 'failed' },
          { goal: 'x4', class: 'failed' },
          { goal: 'x5', class: 'pr' },
        ]),
        b3: harvestedBatch('b3', 'h3', 'claude', -10, [
          { goal: 'y1', class: 'pr' },
          { goal: 'y2', class: 'pr' },
          { goal: 'y3', class: 'pr' },
          { goal: 'y4', class: 'pr' },
          { goal: 'y5', class: 'pr' },
        ]),
      };
      const c1Brain = makeWorld({ root: join(root, 'c1-brain'), on: true, hostBatchesMax: 1, batches: brainBatches });
      nodePlace(c1Brain.d(0));
      const c1BrainLedger = readLedger(c1Brain.d(0));
      const c1BrainPayers = c1Brain.launched.map(x => c1BrainLedger.batches[x.batch]?.brain?.payer);
      assert.ok(c1Brain.launched.length > 0, 'C1-BRAIN: healthy brain claude should take batches');
      assert.equal(
        c1BrainPayers.every(p => p === 'claude'),
        true,
        `C1-BRAIN: codex should take no batch, got ${JSON.stringify(c1BrainPayers)}`,
      );

      const c1BrainOnly = makeWorld({
        root: join(root, 'c1-brain-only'),
        on: true,
        hostBatchesMax: 1,
        onlyCodex: true,
        batches: brainBatches,
      });
      nodePlace(c1BrainOnly.d(0));
      assert.equal(c1BrainOnly.launched.length, 0, 'C1-BRAIN-ONLY: stopped brain should not take a batch even alone');

      const fullEvents = c1BrainOnly.events().filter(e => e.kind === 'subagent-brain-full');
      assert.ok(fullEvents.length > 0, 'stopped-only brain produces a full-brain event');
      assert.deepEqual(fullEvents[0].full, ['codex'], 'event reports the combined stopped-brain list');

      // C2: After cooldown (15m), 1 trial batch goes out on h1; while active, no 2nd batch; 2 good results in a row lift the stop.
      const c2 = makeWorld({
        root: join(root, 'c2'),
        on: true,
        hosts: ['h1'],
        hostBatchesMax: 3,
        batches: {
          b1: harvestedBatch('b1', 'h1', 'claude', -20, [
            { goal: 'p1', class: 'failed' },
            { goal: 'p2', class: 'failed' },
            { goal: 'p3', class: 'failed' },
            { goal: 'p4', class: 'failed' },
            { goal: 'p5', class: 'pr' },
          ]),
        },
      });
      nodePlace(c2.d(0, 'c2-stop'));
      assert.equal(c2.launched.length, 0, 'C2: h1 stopped before cooldown');

      // After 15 min cooldown: exactly 1 trial batch goes out (despite hostBatchesMax=3 and 6 goals).
      nodePlace(c2.d(15, 'c2-trial-1'));
      assert.equal(c2.launched.length, 1, `C2: expected 1 trial batch after cooldown, got ${c2.launched.length}`);

      // While that trial batch is still placed, no second batch goes out.
      nodePlace(c2.d(16, 'c2-trial-busy'));
      assert.equal(c2.launched.length, 1, 'C2: no 2nd batch while 1st trial batch is active');

      // Mark 1st trial batch as good (pr) and run 2nd trial batch.
      const l1 = readLedger(c2.d(17));
      const trial1 = Object.values(l1.batches).find(b => b.state === 'placed')!;
      trial1.state = 'harvested';
      trial1.finishedAt = new Date(T0 + 17 * 60_000).toISOString();
      trial1.outcomes = trial1.goals.map(id => ({ goal: id, class: 'pr', reason: 'pr opened', wallMin: null, peakRssMb: null, body: 'child-harness' }));
      c2.save(l1);

      nodePlace(c2.d(33, 'c2-trial-2'));
      assert.equal(c2.launched.length, 2, `C2: expected 2nd trial batch, got ${c2.launched.length}`);
      assert.ok(readLedger(c2.d(33)).outcomeStops?.hosts?.h1?.stoppedAt, 'C2: 1 good result must not lift stop yet');

      // Mark 2nd trial batch as good (pr) -> 2 good results in a row lift the stop -> remaining goals fill all slots!
      const l2 = readLedger(c2.d(34));
      const trial2 = Object.values(l2.batches).find(b => b.state === 'placed')!;
      trial2.state = 'harvested';
      trial2.finishedAt = new Date(T0 + 34 * 60_000).toISOString();
      trial2.outcomes = trial2.goals.map(id => ({ goal: id, class: 'pr', reason: 'pr opened', wallMin: null, peakRssMb: null, body: 'child-harness' }));
      c2.save(l2);

      nodePlace(c2.d(35, 'c2-reopen'));
      const l3 = readLedger(c2.d(35));
      assert.equal(l3.outcomeStops?.hosts?.h1?.stoppedAt, undefined, 'C2: 2 consecutive good results should lift stop');
      assert.ok(c2.launched.length >= 4, `C2: after lift, h1 should take multiple batches (got ${c2.launched.length})`);
      assert.ok(
        c2.events().some(e => e.kind === 'outcome-stop' && e.action === 'lifted' && e.target === 'h1'),
        'C2: lifted event should be recorded',
      );

      // E1: < 5 results, exactly half bad, too-large goals, > 1 hour old stop nothing.
      const e1Cases: Array<[string, Ledger['batches']]> = [
        ['lt5', { b1: harvestedBatch('b1', 'h1', 'claude', -10, [{ goal: 'a1', class: 'failed' }, { goal: 'a2', class: 'failed' }, { goal: 'a3', class: 'failed' }, { goal: 'a4', class: 'failed' }]) }],
        ['half', { b1: harvestedBatch('b1', 'h1', 'claude', -10, [{ goal: 'a1', class: 'failed' }, { goal: 'a2', class: 'failed' }, { goal: 'a3', class: 'failed' }, { goal: 'a4', class: 'pr' }, { goal: 'a5', class: 'pr' }, { goal: 'a6', class: 'pr' }]) }],
        ['too-large', { b1: harvestedBatch('b1', 'h1', 'claude', -10, [{ goal: 'a1', class: 'timeout' }, { goal: 'a2', class: 'failed', failureClass: 'wallclock' }, { goal: 'a3', class: 'failed', cause: 'body-time-limit' }, { goal: 'a4', class: 'failed', cause: 'turn-count-limit' }, { goal: 'a5', class: 'failed', cause: 'turn-time-limit' }]) }],
        ['stale', { b1: harvestedBatch('b1', 'h1', 'claude', -65, [{ goal: 'a1', class: 'failed' }, { goal: 'a2', class: 'failed' }, { goal: 'a3', class: 'failed' }, { goal: 'a4', class: 'failed' }, { goal: 'a5', class: 'failed' }]) }],
      ];
      for (const [name, batches] of e1Cases) {
        const w = makeWorld({ root: join(root, `e1-${name}`), on: true, hosts: ['h1'], hostBatchesMax: 1, batches });
        nodePlace(w.d(0));
        assert.equal(w.launched.length, 3, `E1 (${name}): should not stop h1 (got ${w.launched.length})`);
      }

      // E2: Switched off (outcome_stop_on = 0): placement unchanged, l.outcomeStops not written, only event written.
      const e2 = makeWorld({
        root: join(root, 'e2-off'),
        on: false,
        hosts: ['h1'],
        hostBatchesMax: 1,
        batches: {
          b1: harvestedBatch('b1', 'h1', 'claude', -20, [
            { goal: 'p1', class: 'failed' },
            { goal: 'p2', class: 'failed' },
            { goal: 'p3', class: 'failed' },
            { goal: 'p4', class: 'failed' },
            { goal: 'p5', class: 'pr' },
          ]),
        },
      });
      nodePlace(e2.d(0));
      assert.equal(e2.launched.length, 3, 'E2: placement must be unchanged when outcome_stop_on = 0');
      assert.equal(readLedger(e2.d(0)).outcomeStops, undefined, 'E2: l.outcomeStops must not be persisted when off');
      assert.ok(
        e2.events().some(e => e.kind === 'outcome-stop' && e.enabled === false && e.target === 'h1' && e.action === 'stopped'),
        'E2: outcome-stop event must still be written when off',
      );

      ctx.recorder.event('fleet-outcome-stop-verified', {
        c1Host: c1Hosts,
        c1Brain: c1BrainPayers,
        c2Batches: c2.launched.length,
        e1Cases: e1Cases.map(([n]) => n),
        e2Events: e2.events().filter(e => e.kind === 'outcome-stop').length,
      });

      return { ok: true };
    },
  },
];
