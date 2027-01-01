import { deepStrictEqual } from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { appendKnob, knobPath, loadElanLedgerPolicy } from '../../../kit/elan-ledger/index.js';
import { emptyReviewLoopState, runKey, writeReviewLoopState } from '../../../kit/review-loop/index.js';
import { withElanOrgans } from '../../../kit/elan-resident/index.js';
import { loadTickBudgetPolicy } from '../../../kit/loop-tick-budget/index.js';
import { resetOpsValuesMemo, setOpsValue } from '../../../kit/ops-values/live.js';
import { phaseLedgerPath } from '../../../kit/op-phase/live.js';
import { stageSlotsSnapshotPath } from '../../../kit/stage-slots/live.js';
import { cardsRoot, loadCard } from '../../../loop-agent/card.js';
import { agentHome, fileAgentMemory } from '../../../loop-agent/memory.js';
import { withPolicies } from '../../../loop-agent/policy-context.js';
import { createReviewLoopBody, liveReviewLoopDeps, type ReviewLoopDeps } from '../../../loop-agent/v3/review-loop-kind.js';
import { supervisorDef, supervisorTick } from '../../../loop-agent/v3/supervisor.js';
import type { SimWorldScenario } from '../types.js';

export async function runReviewCeilingTick(stateRoot: string, options: {
  slots: number; waits?: number; knob?: number; event?: boolean; completed?: number; expireAfterStart?: boolean;
  slowAuthor?: boolean; recovery?: boolean; details?: boolean; full?: boolean; hostRoom?: number; priority?: boolean; phase?: 'ACCEL' | 'MAINT';
  priorityCase?: 'unreadable' | 'disabled' | 'normal';
}) {
  const now = new Date('2026-12-14T00:00:00Z');
  const at = now.toISOString();
  // Keep the checkout's agent YAML and suppress the operating phase ledger in supervisorTick, unless the scene writes its own.
  const root = cardsRoot() + (options.phase ? '' : '/');
  if (options.phase) {
    mkdirSync(dirname(phaseLedgerPath(stateRoot)), { recursive: true });
    writeFileSync(phaseLedgerPath(stateRoot), JSON.stringify({ v: 1, type: 'desired', id: 'phase-fixture', at, by: 'OP', phase: options.phase,
      targets: {}, budgets: {}, why: 'fixture', until: null, expiresAt: null, decision: 'approved' }) + '\n');
  }
  const card = loadCard('review-loop', root);
  const env = { stateRoot, card };
  const rows = Array.from({ length: options.waits ?? 10 }, (_, index) => {
    const pr = 51000 + index;
    return { pr, head: pr.toString(16).padStart(40, 'a'), at, event: 'decision', cls: 'review-required' };
  });
  const decisionLedger = join(stateRoot, 'land-graph', 'ledger.jsonl');
  if (options.event) {
    mkdirSync(dirname(decisionLedger), { recursive: true });
    writeFileSync(decisionLedger, rows.map(row => JSON.stringify(row)).join('\n') + '\n');
  }
  const snapshot = stageSlotsSnapshotPath(stateRoot);
  mkdirSync(dirname(snapshot), { recursive: true });
  writeFileSync(snapshot, JSON.stringify({ at, stages: { review: { cap: options.slots } } }));
  if (options.knob !== undefined) {
    appendKnob(knobPath(stateRoot, 'GUARDIAN', loadElanLedgerPolicy()), [{
      kind: 'knob', id: 'review-tick-fixture', elan: 'GUARDIAN', knob: 'review-loop.max_per_tick',
      from: 8, to: options.knob, clamp: [1, 100], reason: 'fixture',
      verify_at: at, revert_if: 'review_waiting > 0', status: 'kept', at,
    }]);
  }

  const completedFrom = options.slowAuthor ? 1 : 0;
  const completed = new Set(rows.slice(completedFrom, completedFrom + (options.completed ?? 0)).map(row => row.pr));
  let clock = now.getTime();
  const started: number[] = [];
  let authorFailures = 0;
  let observedFacts: readonly string[] = [];
  const slots = liveReviewLoopDeps(env, {
    // be4954c7c1 bounds snapshot caps to policy ceiling (8); these cases supply their own capacity.
    // At or below that ceiling the snapshot itself is read, so a tick that ignores it still turns these cases red.
    ...(options.slots > 8 ? { reviewCap: () => options.slots } : {}),
    slotRoot: join(stateRoot, 'review-slots'),
    now: () => now.getTime(),
    resolveRepo: () => ({ root: null, slug: null }),
    spawnReview: (args, spawnOptions) => {
      deepStrictEqual(args.slice(0, 2), ['self', 'review']);
      deepStrictEqual(spawnOptions.detached, true);
      const pr = Number(args[2]);
      started.push(pr);
      if (options.expireAfterStart) clock += loadTickBudgetPolicy(card.id).budgetMs;
      return { pid: pr, unref: () => {} };
    },
  });
  if (options.recovery) {
    const state = emptyReviewLoopState();
    state.retryFailedAt = {};
    for (const row of rows) {
      const key = runKey(row.pr, row.head);
      state.retries[key] = 2;
      state.retryFailedAt[key] = at;
    }
    deepStrictEqual(writeReviewLoopState(agentHome(stateRoot, card.id), state), true);
  }
  const deps: ReviewLoopDeps = {
    nowMs: () => clock,
    landRows: options.event ? slots.landRows : () => rows,
    landQueueP0: () => options.priorityCase === 'unreadable' ? null : new Set(options.priority ? [51025] : []),
    mustToday: () => new Set(options.priority ? [51024] : options.priorityCase && options.priorityCase !== 'normal' ? [51002] : []),
    ...(options.hostRoom !== undefined ? { hostRoom: () => options.hostRoom! } : {}),
    decide: pr => ({ pr, primary: 'terra', reviewer: 'terra', order: ['terra'], fallback: [], blocked: {},
      claudeAccount: null, env: {}, slot: 0, total: 1, fingerprint: '', line: 'fixture reviewer available' }),
    ...(options.slowAuthor ? { authorFamilies: (pr: number) => {
      if (pr !== rows[0]?.pr) return [];
      authorFailures += 1;
      clock += loadTickBudgetPolicy(card.id).budgetMs;
      return null;
    } } : {}),
    freeSlots: options.full ? () => 0 : slots.freeSlots,
    result: pr => completed.has(pr) ? { reviewer: 'terra', verdict: 'PASS', security: [], mustFix: [], shouldFix: [] } : null,
    alive: pid => started.includes(pid),
    logTail: () => '',
    start: slots.start,
    release: slots.release,
    heartbeat: slots.heartbeat,
    stop: () => true,
    writeTriage: () => { throw new Error('unexpected triage'); },
    post: () => null,
  };
  const memory = fileAgentMemory(stateRoot, card.id, card.supervisor);
  const tick = async (at: Date) => {
    const realBody = createReviewLoopBody(env, deps);
    const body = { ...realBody, async observe(ctx: Parameters<typeof realBody.observe>[0]) {
      const observation = options.priorityCase ? await withPolicies({ ...supervisorDef(card, root).policies,
        priority_p0_first: options.priorityCase === 'disabled' ? 0 : 1,
        priority_train_asks_first: options.priorityCase === 'disabled' ? 0 : 1,
      }, async () => realBody.observe(ctx)) : await realBody.observe(ctx);
      observedFacts = observation.facts ?? [];
      return observation;
    } };
    const spec = options.recovery ? supervisorDef(card, root).elan : null;
    if (options.recovery && !spec?.brain) throw new Error('missing review brain spec');
    // Isolate the candidate ceiling by allowing the fixture brain to select its entire review table.
    const tickBody = spec?.brain ? withElanOrgans(body, { ...spec, brain: { ...spec.brain, picksMax: rows.length } }, {
      agentId: card.id, existence: card.goal,
      stageContract: () => ({ rows: [], breaches: ['fixture: review stage is stalled'], line: 'review stage stalled' }),
      brain: () => ({
        async complete(_system, user) {
          const table = user.split('## 고를 수 있는 것\n')[1] ?? '';
          const picks = [...table.matchAll(/^- review (\S+) — /gm)].map(([, target]) => ({ action: 'review', target }));
          return { model: 'fixture', text: JSON.stringify({ picks }) };
        },
      }),
    }) : body;
    return supervisorTick(card, tickBody, {
      memory, post: () => null, beat: () => {}, speak: () => {}, llm: null,
    }, at, root);
  };
  const saved = { ELANOUS_STATE_DIR: process.env.ELANOUS_STATE_DIR, ELANOUS_STATE_DIR_SOURCE: process.env.ELANOUS_STATE_DIR_SOURCE, ELANOUS_PHASE_OFF: process.env.ELANOUS_PHASE_OFF };
  if (options.phase) { process.env.ELANOUS_STATE_DIR = stateRoot; process.env.ELANOUS_STATE_DIR_SOURCE = 'explicit'; delete process.env.ELANOUS_PHASE_OFF; }
  const { def, report } = await tick(now).finally(() => {
    for (const [key, value] of Object.entries(saved)) if (value === undefined) delete process.env[key]; else process.env[key] = value;
  });
  deepStrictEqual(def.refused, undefined);
  deepStrictEqual(report.error, undefined);
  deepStrictEqual(report.failed, [], JSON.stringify(memory.cases().filter(c => c.kind === 'act-failed')));
  if (options.slowAuthor) {
    clock += 15 * 60_000; // A delayed wake beyond the author miss TTL still gets a turn.
    const followup = await tick(new Date(clock));
    deepStrictEqual(followup.report.error, undefined);
    deepStrictEqual(followup.report.failed, []);
    const actions = [...report.acted, ...followup.report.acted];
    deepStrictEqual(actions.sort(), ['review:51002@aaaaaaaaaaaa', 'settle:51001@aaaaaaaaaaaa']);
    deepStrictEqual(started, [51002]);
    deepStrictEqual(authorFailures, 1);
    return { started: started.length, acted: actions.length,
      subjects: followup.report.subjects, waiting: followup.report.kpi };
  }
  if (options.recovery) deepStrictEqual(report.planned, started.length);
  if (options.details) return { started: started.length, acted: report.acted.length, subjects: report.subjects, waiting: report.kpi, starts: started, actions: report.acted, facts: observedFacts };
  return { started: started.length, acted: report.acted.length, subjects: report.subjects, waiting: report.kpi };
}

export const simWorldScenarios: SimWorldScenario[] = [
  {
    id: 'REVIEW-LOOP-TICK-CEILING',
    title: 'One tick sees ten waits and starts eight reviews at the stage-slots default',
    async run({ universeRoot }) {
      const tick = await runReviewCeilingTick(join(universeRoot, 'default'), { slots: 8 });
      deepStrictEqual(tick, { started: 8, acted: 8, subjects: 10, waiting: 2 });
      return { ok: true };
    },
  },
  {
    id: 'REVIEW-LOOP-TICK-CEILING-EDGES',
    title: 'Guardian values, YAML range, available slots, and the tick deadline bound actions',
    async run({ universeRoot }) {
      const tick = async (name: string, options: Parameters<typeof runReviewCeilingTick>[1], started: number, acted = started) => {
        const result = await runReviewCeilingTick(join(universeRoot, name), options);
        deepStrictEqual([result.started, result.acted], [started, acted], name);
      };
      await tick('ledger', { slots: 8, knob: 5 }, 5);
      await tick('upper', { slots: 20, waits: 20, knob: 100 }, 16);
      await tick('lower', { slots: 8, knob: -5 }, 1);
      await tick('slots', { slots: 2, knob: 5 }, 2);
      await tick('fallback', { slots: 10 }, 8);
      await tick('mixed', { slots: 8, knob: 5, completed: 2 }, 5, 7);
      await tick('recovery', { slots: 8, recovery: true }, 8);
      await tick('slow-author', { slots: 8, waits: 3, slowAuthor: true, completed: 1 }, 1, 2);
      // loop-tick-budget.yaml `start_min_per_tick`: these starts go through even when the time is spent; not one more does.
      await tick('deadline', { slots: 8, expireAfterStart: true }, loadTickBudgetPolicy('review-loop').startMinPerTick ?? 1);
      return { ok: true };
    },
  },
  {
    id: 'REVIEW-LOOP-TICK-CEILING-PHASE',
    title: 'The phase ledger sets how many reviews one supervisor tick starts: 12 in ACCEL, 4 in MAINT; an owner may set 16 for a while',
    async run({ universeRoot }) {
      for (const [phase, started] of [['ACCEL', 12], ['MAINT', 4]] as const) {
        const tick = await runReviewCeilingTick(join(universeRoot, phase), { slots: 20, waits: 20, phase });
        deepStrictEqual([tick.started, tick.waiting], [started, 20 - started], phase);
      }
      // The owner's number for a while: it raises ACCEL, and a phase that brakes keeps its own.
      for (const [phase, value, started] of [['ACCEL', 16, 16], ['ACCEL', 0, 12], ['MAINT', 16, 4]] as const) {
        const root = join(universeRoot, `${phase}-set-${value}`);
        const said = await setOpsValue({ key: 'review-starts.yaml#per_round', value, by: 'OP', why: 'scene' }, { stateRoot: root });
        deepStrictEqual(said.ok, true, JSON.stringify(said));
        resetOpsValuesMemo();
        const tick = await runReviewCeilingTick(root, { slots: 20, waits: 20, phase }).finally(resetOpsValuesMemo);
        deepStrictEqual(tick.started, started, `${phase} with ${value} set`);
      }
      return { ok: true };
    },
  },
  {
    id: 'REVIEW-LOOP-TICK-CEILING-EVENT',
    title: 'Ten review-required land-ledger events reach the supervisor tick and start eight reviews',
    async run({ universeRoot }) {
      const tick = await runReviewCeilingTick(join(universeRoot, 'events'), { slots: 8, event: true });
      deepStrictEqual(tick, { started: 8, acted: 8, subjects: 10, waiting: 2 });
      return { ok: true };
    },
  },
];
