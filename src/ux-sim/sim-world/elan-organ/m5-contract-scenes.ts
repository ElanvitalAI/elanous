// S: shipped behaviour has no scene at the four board refs. C: the judge cannot resolve them.
// Q: do the real ticks/runner still satisfy their claims? A: record independently asserted outcomes.
// Synthetic ports supply observations only; the existing product decides, persists and recovers.
import assert from 'node:assert/strict';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { simWorldScenarios as captain } from '../supervisors/m5-captain-reelect-on-host-loss.js';
import { simWorldScenarios as brains } from '../supervisors/GOAL-SUBAGENT-BRAIN-BY-DIFFICULTY-PROOF.js';
import { simWorldScenarios as repair } from '../supervisors/GOAL-ELAN-IMPLEMENTS-VIA-BODY-PROOF.js';
import { loadElanImplementPolicy, type CellView } from '../../../kit/elan-implement/index.js';
import { implementHome, runElanImplementTick, type BodyDoorPort, type ElanImplementWorld } from '../../../kit/elan-implement/live.js';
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

const scenes: readonly SimWorldScenario[] = [
  {
    id: 'M5-CAPTAIN-HANDOFF-MIDRUN', title: 'One midrun captain handoff on host loss',
    async run(ctx) {
      // Unknown host, unreadable source, repeated loss and loss of every host are independent edges.
      await runCases(ctx, captain);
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
      return { ok: true };
    },
  },
  {
    id: 'M5-BODY-SUCCESS-RATE-WEIGHT', title: 'Recent history selects the successful body within its tier',
    async run(ctx) { await bodyHistory(ctx); return { ok: true }; },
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
