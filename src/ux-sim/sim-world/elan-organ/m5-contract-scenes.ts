// S: shipped behaviour has no scene at the four board refs. C: the judge cannot resolve them.
// Q: do the real ticks/runner still satisfy their claims? A: record independently asserted outcomes.
// Synthetic ports supply observations only; the existing product decides, persists and recovers.
import assert from 'node:assert/strict';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { parse } from 'yaml';
import { simWorldScenarios as captain } from '../supervisors/m5-captain-reelect-on-host-loss.js';
import { simWorldScenarios as brains } from '../supervisors/GOAL-SUBAGENT-BRAIN-BY-DIFFICULTY-PROOF.js';
import { simWorldScenarios as repair } from '../supervisors/GOAL-ELAN-IMPLEMENTS-VIA-BODY-PROOF.js';
import { loadElanImplementPolicy, type CellView, type PrView } from '../../../kit/elan-implement/index.js';
import { implementHome, runElanImplementTick, type BodyDoorPort, type ElanImplementWorld } from '../../../kit/elan-implement/live.js';
import { emptyBoard, organTick, parseOrganSpec, type OrganFacts } from '../../../kit/elan-organ/index.js';
import { simWorldFailure, type SimWorldScenario, type SimWorldScenarioContext } from '../types.js';

async function runCases(ctx: SimWorldScenarioContext, cases: readonly SimWorldScenario[]) {
  // Reverse independent cases for the second contract seed, detecting hidden order dependencies.
  for (const scene of ctx.seed % 2 ? cases : [...cases].reverse()) {
    const outcome = await scene.run({ ...ctx, universeRoot: join(ctx.universeRoot, scene.id) });
    assert.equal(outcome.ok, true, JSON.stringify(outcome));
  }
}

async function bodyHistory(ctx: SimWorldScenarioContext) {
  const policy = loadElanImplementPolicy();
  const actor = policy.actors[0]!;
  const main = policy.bodies.find(b => b.door === 'main-thread')!;
  const capsule = policy.bodies.find(b => b.door === 'harness-child')!;
  const child = policy.bodies.find(b => b.door === 'subagent')!;
  const brain = policy.brainDoors[0]!;
  // Synthetic history and PR observations; all operating windows come from the shipped policy.
  const epoch = new Date('2026-12-21T00:00:00Z');
  const pr = 1;
  const cell = `${policy.cellPrefix}${pr}`;
  const head = 'a'.repeat(40);
  const changedHead = 'b'.repeat(40);
  const modes = ['recent', 'empty', 'expired', 'timeout', 'stale-head'] as const;
  for (const mode of ctx.seed % 2 ? modes : [...modes].reverse()) {
    const root = join(ctx.universeRoot, mode);
    const home = implementHome(root, actor);
    mkdirSync(home, { recursive: true });
    let now = epoch.getTime();
    const at = new Date(now - (mode === 'expired' ? policy.successWindowH * 3_600_000 + 1 : 0)).toISOString();
    if (mode !== 'empty') writeFileSync(join(home, 'ledger.jsonl'), [
      { at, do: 'relet-from', body: capsule.id },
      { at, do: 'harvest', body: child.id },
    ].map(r => JSON.stringify(r)).join('\n') + '\n');
    const starts: string[] = [], stops: string[] = [];
    let ended = false, published = false;
    let current: CellView = { id: cell, status: 'yellow',
      updatedAt: new Date(now - policy.unpulledMin * 60_000 - 1).toISOString() };
    const port = (door: string): BodyDoorPort => ({
      async start() { starts.push(door); return { run: `${door}:${starts.length}` }; },
      async observe() { return { state: ended ? 'ended' : 'working' }; },
      async stop() { stops.push(door); },
    });
    const world: ElanImplementWorld = {
      now: () => new Date(now), board: () => ({ version: 'fixture', cells: [current] }),
      openPrs: () => new Map([[pr, { number: pr, head: published ? changedHead : head, branch: 'fixture' }]]),
      commitsSince: () => 1, weights: () => ({ [brain]: 1 }),
      doors: { 'main-thread': port(main.door), 'harness-child': port(capsule.door), subagent: port(child.door) },
    };
    const tick = async () => {
      const r = await runElanImplementTick(root, actor, world, policy);
      assert.ok(r.status === 'ok' || r.status === 'idle', r.lines.join('\n'));
      now++;
      return r;
    };
    await tick();
    assert.deepEqual(starts, [main.door]); // Tier priority survives a better capsule success rate.
    if (mode === 'timeout') now += policy.leaseWallMin * 60_000 + 1;
    else ended = true;
    for (let i = 0; i < policy.stallTicks; i++) await tick();
    const expected = mode === 'empty' || mode === 'expired' ? capsule : child;
    assert.deepEqual(starts, [main.door, expected.door]);
    assert.deepEqual(stops, [main.door]);
    const rows = () => readFileSync(join(home, 'ledger.jsonl'), 'utf8').trim().split('\n').map(l => JSON.parse(l));
    assert.ok(rows().some(r => r.do === 'relet-from' && r.cell === cell && /0 commits/.test(r.why)));
    assert.ok(rows().some(r => r.do === 'relet' && r.cell === cell && r.body === expected.id));
    if (mode === 'stale-head') {
      // Concurrent human ownership must yield even when the body reports completion at the old head.
      current = { ...current, writer: 'synthetic-owner' };
      await tick();
      assert.ok(rows().some(r => r.do === 'yield' && r.cell === cell));
      assert.equal(rows().filter(r => r.do === 'harvest' && r.cell === cell).length, 0);
    } else {
      published = true; ended = true;
      await tick();
      const harvest = rows().filter(r => r.do === 'harvest' && r.cell === cell);
      assert.equal(harvest.length, 1);
      assert.equal(harvest[0].commits, 1);
      assert.equal(harvest[0].body, expected.id);
    }
    ctx.recorder.event('body.weighted-selection', { mode, starts, stops, rows: rows() });
  }
}

async function sealedBodyParts(ctx: SimWorldScenarioContext) {
  const base = loadElanImplementPolicy();
  const actor = base.actors[0]!;
  const now = new Date('2026-12-21T00:00:00Z');
  const bodies = ['poor', 'unknown', 'rich'].map(id => ({ id, door: 'main-thread' as const, lineage: id, kinds: ['repair' as const], stallMin: 1 }));
  const choose = async (label: string, tier: string[], outcomes: Record<string, boolean[]>) => {
    const root = join(ctx.universeRoot, 'sealed', label);
    const home = implementHome(root, actor);
    mkdirSync(home, { recursive: true });
    const history = Object.entries(outcomes).flatMap(([body, rs]) => rs.map(ok => ({ at: now.toISOString(), do: ok ? 'harvest' : 'giveup', body })));
    writeFileSync(join(home, 'ledger.jsonl'), history.map(r => JSON.stringify(r)).join('\n') + '\n');
    const cell = `${base.cellPrefix}1`;
    const policy = { ...base, bodies, order: { ...base.order, repair: [tier] }, successPrior: 0.5 };
    const port: BodyDoorPort = { async start() { return { run: 'fixture-run' }; }, async observe() { return { state: 'working' }; }, async stop() {} };
    const world: ElanImplementWorld = { now: () => now, board: () => ({ version: 'fixture', cells: [{ id: cell, status: 'yellow', updatedAt: new Date(now.getTime() - (base.unpulledMin + 1) * 60_000).toISOString() }] }),
      openPrs: () => new Map([[1, { number: 1, head: 'a'.repeat(40), branch: 'fixture' }]]), commitsSince: () => 0,
      weights: () => ({}), doors: { 'main-thread': port, 'harness-child': port, subagent: port } };
    const tick = await runElanImplementTick(root, actor, world, policy);
    const rows = readFileSync(join(home, 'ledger.jsonl'), 'utf8').trim().split('\n').filter(Boolean).map(l => JSON.parse(l));
    return { status: tick.status, body: tick.state.leases[0]?.body ?? null, rows: rows.filter(r => r.do === 'lease' && r.cell === cell) };
  };
  const cases = [
    { part: 'E1.1', event: () => choose('unknown-over-zero', ['poor', 'unknown'], { poor: [false] }), expect: 'unknown' },
    { part: 'E1.1', event: () => choose('one-over-unknown', ['unknown', 'rich'], { rich: [true] }), expect: 'rich' },
  ];
  const failed: string[] = [];
  for (const c of cases) {
    try {
      const got = await c.event();
      if (got.status !== 'ok' || got.body !== c.expect) failed.push(`${c.part} no-history candidate is treated as an extreme: expected ${c.expect}, observed ${JSON.stringify(got)}`);
    } catch (e) { failed.push(`${c.part} no-history candidate selection failed: expected ${c.expect}, observed ${String(e)}`); }
  }
  if (failed.length) assert.fail(failed.join('\u2028'));
}

async function midrunCaptainHandoff(ctx: SimWorldScenarioContext) {
  const world = parse(readFileSync(join(import.meta.dir, 'union-scale-out.facts.yaml'), 'utf8')) as {
    startedAt: string; hosts: [string, string]; workers: { id: string; host: string }[];
  };
  const { spec, errors } = parseOrganSpec(readFileSync(join(import.meta.dir,
    '../../../../graphs/loop-agents/_organs/land-repair/organ.yaml'), 'utf8'));
  assert.ok(spec, errors.join(', '));
  const [lostHost, survivorHost] = world.hosts;
  const hosts: Record<string, 'up' | 'down'> = { [lostHost]: 'up', [survivorHost]: 'up' };
  const pending = world.workers.slice(0, spec.form.unitsAtLeast).map(w => ({ id: w.id, since: world.startedAt }));
  const facts: OrganFacts = {
    pending,
    hands: null,
    members: { convener: 'up', doctor: 'up' },
    hosts,
    placement: { convener: lostHost, doctor: survivorHost, ...Object.fromEntries(world.workers.map(w => [w.id, w.host])) },
  };
  let assigned = 0;
  let now = Date.parse(world.startedAt);
  const formed = await organTick(spec, null, facts, emptyBoard(), new Date(now), {
    assign: () => world.workers[assigned++]!.id,
  });
  assert.equal(formed.state.captain?.key, 'convener');
  const survivorSlot = formed.state.slots.find(s => world.workers.some(w => w.id === s.body && w.host === survivorHost));
  assert.ok(survivorSlot, 'expected a running slot on the surviving host');

  // E1: While the union is actively running, hand off leadership on host loss without dual command or stopping surviving members.
  now += 60_000;
  hosts[lostHost] = 'down';
  const handoff = await organTick(spec, formed.state, { ...facts, hosts }, formed.board, new Date(now));
  assert.equal(handoff.state.captain?.key, survivorSlot.id);
  assert.notEqual(handoff.state.captain?.key, 'convener');
  assert.equal(handoff.state.stats.reelections, 1);
  assert.deepEqual(handoff.moves.filter(m => m.kind === 'elect').map(m => m.by), [`repairer:${survivorSlot.id}`]);
  assert.equal(handoff.moves.some(m => m.slot === survivorSlot.id && (m.kind === 'stop' || m.kind === 'kill' || m.kind === 'reap')), false);
  const survivingAfter = handoff.state.slots.find(s => s.id === survivorSlot.id);
  assert.equal(survivingAfter?.status, 'running');

  // U1: Already-running members complete their units under the new captain with 1 reelection recorded.
  now += 60_000;
  const done = await organTick(spec, handoff.state, { ...facts, hosts, pending: [] }, handoff.board, new Date(now));
  assert.equal(done.state.phase, 'dormant');
  assert.equal(done.note?.reason, 'goal met — every unit done');
  assert.equal(done.note?.reelections, 1);
  assert.equal(done.note?.captains.at(-1), `repairer:${survivorSlot.id}`);
  assert.deepEqual(done.note?.unitsLeft, []);
  for (const unit of pending) {
    assert.ok(done.note?.unitsDone.includes(unit.id), `expected running unit ${unit.id} to finish under new captain`);
  }
  ctx.recorder.event('captain.midrun-handoff', {
    before: formed.state.captain, after: handoff.state.captain,
    reelections: done.note?.reelections, unitsDone: done.note?.unitsDone,
  });
}

async function capsuleNoCommitReletAndFail(ctx: SimWorldScenarioContext) {
  const shipped = loadElanImplementPolicy();
  const root = join(ctx.universeRoot, 'capsule-no-commit');
  let now = Date.parse('2026-12-21T01:00:00Z');
  const head0 = 'a'.repeat(40);
  const cellId = 'LAND-REPAIR-48310';
  const cell: CellView = {
    id: cellId,
    status: 'yellow',
    updatedAt: new Date(now - shipped.unpulledMin * 60_000 - 1).toISOString(),
  };
  const endedRuns = new Set<string>();
  const starts: string[] = [];
  const capsuleDoor = (door: string): BodyDoorPort => ({
    async start(t) {
      starts.push(`${door}:${t.cell}${t.brain ? `:${t.brain}` : ''}`);
      return { run: `${door}:${t.cell}:${starts.length}` };
    },
    async observe(l) {
      return { state: endedRuns.has(l.run) ? 'ended' : 'working' };
    },
    async stop() {},
  });
  const world: ElanImplementWorld = {
    now: () => new Date(now),
    board: () => ({ version: '9.9.9', cells: [cell] }),
    openPrs: () => new Map([[48310, { number: 48310, head: head0, branch: 'fix/48310', title: 'fixture 48310' } satisfies PrView]]),
    commitsSince: () => 0,
    weights: () => ({ claude: 0, agy: 20 }),
    doors: {
      'main-thread': {
        async start() { return { refused: 'pool-empty: no idle hand' }; },
        async observe() { return { state: 'ended' }; },
        async stop() {},
      },
      'harness-child': capsuleDoor('harness-child'),
      subagent: capsuleDoor('subagent'),
    },
  };
  const step = async (mins: number) => {
    now += mins * 60_000;
    const r = await runElanImplementTick(root, 'DSP', world, shipped);
    assert.notEqual(r.status, 'failed', r.lines.join(' / '));
    assert.notEqual(r.status, 'unmeasured', r.lines.join(' / '));
  };

  // Tick 1: main-thread pool empty -> refused.
  await step(0);
  // Tick 2: capsule (harness-child) is leased.
  await step(5);
  // Tick 3: capsule ends with 0 commits -> recorded as 0-commit failure (relet-from) and re-leased to subagent.
  endedRuns.add(`harness-child:${cellId}:1`);
  await step(5);
  // Tick 4: re-leased subagent also ends with 0 commits -> must not succeed (0 harvests, giveup with 0 commits).
  endedRuns.add(`subagent:${cellId}:2`);
  await step(5);

  const ledger = readFileSync(join(implementHome(root, 'DSP'), 'ledger.jsonl'), 'utf8')
    .trim().split('\n').filter(Boolean).map(l => JSON.parse(l) as Record<string, unknown>);
  const relet = ledger.find(r => r.do === 'relet-from' && r.cell === cellId && r.body === 'harness-child');
  assert.ok(relet && String(relet.why).includes('0 commits'), `expected capsule 0-commit relet-from, got ${JSON.stringify(ledger)}`);
  assert.ok(starts.includes(`subagent:${cellId}:agy`), `expected re-lease to subagent, got ${JSON.stringify(starts)}`);
  const harvests = ledger.filter(r => r.do === 'harvest' && r.cell === cellId);
  assert.equal(harvests.length, 0, `re-leased 0-commit body must not harvest: ${JSON.stringify(harvests)}`);
  const giveup = ledger.find(r => r.do === 'giveup' && r.cell === cellId);
  assert.ok(giveup && String(giveup.why).includes('0 commits'), `expected giveup with 0 commits, got ${JSON.stringify(ledger)}`);
  ctx.recorder.event('capsule.no-commit', { starts, relet, giveup, harvests: harvests.length });
}

const scenes: readonly SimWorldScenario[] = [
  {
    id: 'M5-CAPTAIN-HANDOFF-MIDRUN', title: 'One midrun captain handoff on host loss',
    async run(ctx) {
      // Unknown host, unreadable source, repeated loss and loss of every host are independent edges.
      await runCases(ctx, captain);
      await midrunCaptainHandoff(ctx);
      return { ok: true };
    },
  },
  {
    id: 'M5-BRAIN-PACE-RUBRIC-BODY', title: 'Pace selection reaches the real subagent runner',
    async run(ctx) {
      // Subscription exhaustion, repeated failure, empty eligible set and inherited cancellation.
      await runCases(ctx, brains);
      return { ok: true };
    },
  },
  {
    id: 'M5-FLEET-CAPSULE-REPAIR-NO-COMMIT', title: 'Zero-commit turn re-leases a capsule and harvests',
    async run(ctx) {
      // Empty hand pool, refused capsule, zero pace and concurrent ownership through the live graph.
      await runCases(ctx, repair);
      await capsuleNoCommitReletAndFail(ctx);
      return { ok: true };
    },
  },
  {
    id: 'M5-BODY-SUCCESS-RATE-WEIGHT', title: 'Recent history selects the successful body within its tier',
    async run(ctx) { await sealedBodyParts(ctx); await bodyHistory(ctx); return { ok: true }; },
  },
];

// Assertion mismatches are behavioral RED, not infrastructure failures. Preserve unexpected exceptions.
export const simWorldScenarios: readonly SimWorldScenario[] = scenes.map(scene => ({
  ...scene,
  async run(ctx) {
    try { return await scene.run(ctx); }
    catch (error) {
      if (error instanceof assert.AssertionError) return simWorldFailure(error.message);
      throw error;
    }
  },
}));
