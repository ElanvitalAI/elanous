import { deepStrictEqual, ok } from 'node:assert/strict';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { appendKnob, knobPath, loadElanLedgerPolicy } from '../../../kit/elan-ledger/index.js';
import { loadTickBudgetPolicy } from '../../../kit/loop-tick-budget/index.js';
import { emptyReviewLoopState, writeReviewLoopState } from '../../../kit/review-loop/index.js';
import { runLockedTick } from '../../../kit/tick-lock/locked-tick.js';
import { cardsRoot, loadCard } from '../../../loop-agent/card.js';
import { agentHome, fileAgentMemory } from '../../../loop-agent/memory.js';
import { createReviewLoopBody, liveReviewLoopDeps, type ReviewLoopDeps } from '../../../loop-agent/v3/review-loop-kind.js';
import { supervisorTick } from '../../../loop-agent/v3/supervisor.js';
import type { TickReport } from '../../../loop-agent/runtime-types.js';
import type { SimWorldScenario } from '../types.js';

function fixture(stateRoot: string, mode: 'expired' | 'fast' | 'event', seed: number) {
  const root = cardsRoot() + '/';
  const card = loadCard('review-loop', root);
  const env = { stateRoot, card };
  const home = agentHome(stateRoot, card.id);
  const memory = fileAgentMemory(stateRoot, card.id, card.supervisor);
  const at = new Date('2026-12-14T10:34:22Z').toISOString();
  let clock = Date.parse(at);
  let expireObservation = mode === 'expired';
  const { budgetMs, startMinPerTick } = loadTickBudgetPolicy(card.id);
  const waits = Array.from({ length: 8 }, (_, i) => {
    const pr = 51000 + seed + i;
    const head = pr.toString(16).padStart(40, 'a');
    return { at, pr, head, event: 'decision', cls: 'review-required' };
  });
  const finished = { pr: 50999, head: 'b'.repeat(40) };
  const carried = { pr: 50998, head: 'c'.repeat(40) };
  const started: number[] = [];
  const operations: string[] = [];
  const live = liveReviewLoopDeps(env, {
    slotRoot: join(stateRoot, 'review-slots'),
    reviewCap: () => 8,
    now: () => clock,
    resolveRepo: () => ({ root: null, slug: null }),
    runGh: args => {
      deepStrictEqual(args.slice(0, 2), ['pr', 'view']);
      return { ok: true, stdout: JSON.stringify({ headRefName: 'fixture/review-start', commits: [] }) };
    },
    spawnReview: (args, opts) => {
      deepStrictEqual(args.slice(0, 2), ['self', 'review']);
      deepStrictEqual(opts.detached, true);
      const pr = Number(args[2]);
      started.push(pr);
      operations.push('start');
      return { pid: pr, unref: () => {} };
    },
  });
  if (mode === 'event') {
    const land = join(stateRoot, 'land-graph');
    mkdirSync(land, { recursive: true });
    writeFileSync(join(land, 'ledger.jsonl'), waits.map(row => JSON.stringify(row)).join('\n') + '\n');
  } else {
    const state = emptyReviewLoopState();
    const completed = mode === 'expired' ? [finished, carried] : [finished];
    for (const run of completed) {
      state.runs.push({ ...run, startedAt: at, reviewer: 'terra', pid: null, token: 'finished-slot', attempt: 1, log: '' });
    }
    ok(writeReviewLoopState(home, state));
    appendKnob(knobPath(stateRoot, 'GUARDIAN', loadElanLedgerPolicy()), [{
      kind: 'knob', id: 'review-start-fixture', elan: 'GUARDIAN', knob: 'review-loop.max_per_tick',
      from: 8, to: mode === 'expired' ? 10 : 9, clamp: [1, 16], reason: 'fixture',
      verify_at: at, revert_if: 'review_waiting > 0', status: 'kept', at,
    }]);
  }
  const deps: ReviewLoopDeps = {
    nowMs: () => clock,
    landRows: mode === 'event' ? live.landRows : () => waits,
    landQueueP0: () => new Set(),
    authorFamilies: live.authorFamilies!,
    decide: pr => ({ pr, primary: 'terra', reviewer: 'terra', order: ['terra'], fallback: [], blocked: {},
      claudeAccount: null, env: {}, slot: 0, total: 1, fingerprint: '', line: 'fixture reviewer available' }),
    freeSlots: (reclaimStale = true) => {
      if (expireObservation || (reclaimStale && mode === 'event')) clock += budgetMs;
      return live.freeSlots(reclaimStale);
    },
    result: pr => (pr === finished.pr || pr === carried.pr) ? { reviewer: 'terra', verdict: 'PASS', security: [], mustFix: [], shouldFix: [] } : null,
    alive: pid => started.includes(pid),
    logTail: () => '',
    start: live.start,
    stop: () => true,
    heartbeat: live.heartbeat,
    release(token, outcome) {
      operations.push('reclaim');
      if (expireObservation) clock += budgetMs;
      live.release(token, outcome);
    },
    writeTriage: () => { throw new Error('unexpected triage'); },
    post: () => null,
  };
  const tick = async (now = new Date(clock)): Promise<TickReport> => {
    const body = createReviewLoopBody(env, deps);
    const parked = await runLockedTick(home, async () => {
      const { report, def } = await supervisorTick(card, body, {
        memory, post: () => null, beat: () => {}, speak: () => {}, llm: null,
      }, now, root);
      deepStrictEqual(def.refused, undefined);
      deepStrictEqual(report.error, undefined);
      deepStrictEqual(report.failed, []);
      return report;
    }, () => now);
    ok(!('skipped' in parked));
    const row = JSON.parse(readFileSync(join(home, 'last-tick.json'), 'utf8')) as TickReport;
    deepStrictEqual(row, parked);
    return row;
  };
  return { tick, started, operations, memory, startMinPerTick, elapsedMs: () => clock - Date.parse(at), resume: () => { expireObservation = false; } };
}

export const simWorldScenarios: SimWorldScenario[] = [
  {
    id: 'REVIEW-LOOP-START-STARVED-SUPERVISORS',
    title: 'After the deadline protected starts run first, one settle spends the settle reserve and the next carries over',
    async run({ universeRoot, seed }) {
      const f = fixture(universeRoot, 'expired', seed);
      const late = await f.tick();
      deepStrictEqual([late.planned, late.acted.length, f.started.length], [10, 3, 2]);
      ok(f.startMinPerTick !== undefined && f.started.length >= f.startMinPerTick);
      deepStrictEqual(f.operations, ['start', 'start', 'reclaim']);
      ok(late.deferred?.some(line => line.includes('settle:50998@cccccccccccc')));
      deepStrictEqual(late.phaseMs, { observe: 120_000, budgetWaits: 0, plan: 0, start: 0, reclaim: 120_000 });
      deepStrictEqual(f.elapsedMs(), 240_000);
      deepStrictEqual(f.memory.readState().marks?.['review-loop:maintenance'], '["settle","50998@cccccccccccc"]');
      f.resume();
      const resumed = await f.tick();
      deepStrictEqual(resumed.acted.slice(-1), ['settle:50998@cccccccccccc']);
      deepStrictEqual(f.operations, ['start', 'start', 'reclaim', ...Array(6).fill('start'), 'reclaim']);
      deepStrictEqual(f.memory.readState().marks?.['review-loop:maintenance'], undefined);
      return { ok: true };
    },
  },
  {
    id: 'REVIEW-LOOP-START-STARVED-EDGES',
    title: 'With room on the clock, eight starts precede normal maintenance',
    async run({ universeRoot, seed }) {
      const f = fixture(universeRoot, 'fast', seed);
      const row = await f.tick();
      deepStrictEqual([row.planned, row.acted.length, f.started.length], [9, 9, 8]);
      deepStrictEqual(f.operations, [...Array(8).fill('start'), 'reclaim']);
      deepStrictEqual(row.phaseMs, { observe: 0, budgetWaits: 0, plan: 0, start: 0, reclaim: 0 });
      deepStrictEqual(row.deferred, undefined);
      return { ok: true };
    },
  },
  {
    id: 'REVIEW-LOOP-START-STARVED-EVENT',
    title: 'Eight land-ledger events reach detached spawn without an inline stale-slot sweep',
    async run({ universeRoot, seed }) {
      const f = fixture(universeRoot, 'event', seed);
      const row = await f.tick();
      deepStrictEqual([row.planned, row.acted.length, f.started.length], [8, 8, 8]);
      deepStrictEqual(row.deferred, undefined);
      return { ok: true };
    },
  },
];
