import { expect, test } from 'bun:test';
import { createGoalContinue, DEFAULT_PLAN_CONTINUE_LIMIT, PLAN_CONTINUE_PROMPT, PLAN_NUDGE_PROMPT } from './goal-continue.js';
import type { StartTurnIfIdleOptions, StartTurnIfIdleResult } from './internal-turn.js';
import type { PlanWire, PlanWireStep } from '../../code-edit/plan-wire.js';

const harness = (extra: { planNudge?: boolean; planContinueLimit?: number } = {}) => {
  const opened: { text: string; origin?: string }[] = [];
  const events: { event: string; data: Record<string, unknown> }[] = [];
  const notices: string[] = [];
  const planOutcomes: unknown[] = [];
  const planArgs: PlanWire[] = [];
  const blocks: unknown[][] = [];
  const gc = createGoalContinue({
    onBlocked: (...args) => blocks.push(args),
    startTurnIfIdle: (text: string, opts: StartTurnIfIdleOptions): StartTurnIfIdleResult => {
      opened.push({ text, origin: opts.origin });
      return { opened: true, turnId: `t${opened.length}` } as StartTurnIfIdleResult;
    },
    isEnabled: () => true,
    notify: (line) => notices.push(line),
    log: (_c, event, data) => events.push({ event, data }),
    onPlanOutcome: (outcome, planWire) => { planOutcomes.push(outcome); planArgs.push(planWire); },
    seat: 'D',
    ...extra,
  });
  return { gc, opened, events, notices, planOutcomes, planArgs, blocks };
};
// A plan the turn touched: version moved past the turn start.
const plan = (steps: PlanWireStep[]): PlanWire => ({ version: 2, versionAtTurnStart: 1, steps });

// The D 09:28 screen, in Korean and English: the last turn announces steps as not executed and asks two questions the seat could answer itself.
const SCENES = {
  ko: ['  1~5단계는 아직 실행하지 않았습니다.', '  A 방식으로 갈까요, B 방식으로 갈까요? 설정 파일 위치도 정해 주실래요?'],
  en: ['  Steps 1-5 have not been run yet.', '  Should I use approach A or B? And where should the config file live?'],
} as const;

for (const [lang, lines] of Object.entries(SCENES)) {
  test(`open plan steps and no blocker continue — the questions do not stop the turn (${lang})`, () => {
    const h = harness();
    h.gc.noteTurnEnded({ lines, plan: plan([{ status: 'completed', step: 'step 0' }, { status: 'pending', step: 'steps 1-5' }]) });
    expect(h.gc.check()).toEqual({ opened: true, reason: 'plan-open' });
    expect(h.opened[0]).toEqual({ text: PLAN_CONTINUE_PROMPT, origin: 'goal-continue' });
    expect(h.events.at(-1)).toMatchObject({ event: 'turn.auto-continue', data: { opened: true, reason: 'plan-open' } });
  });

  test(`a blocked step with a reason stops and tells the person; nothing is opened (${lang})`, () => {
    const h = harness();
    h.gc.noteTurnEnded({ lines, plan: plan([{ status: 'pending', step: 'steps 1-5' }, { status: 'blocked', step: 'choose approach', reason: 'A or B needs the operator' }]) });
    expect(h.gc.check()).toEqual({ opened: false, reason: 'not-armed' });
    expect(h.opened).toEqual([]);
    expect(h.notices.at(-1)).toContain('A or B needs the operator');
    expect(h.planOutcomes.at(-1)).toMatchObject({ kind: 'blocked' });
  });
}

test('waiting keeps quiet with its wake, and a finished plan does not continue', () => {
  const waiting = harness();
  waiting.gc.noteTurnEnded({ lines: SCENES.en, plan: plan([{ status: 'completed', step: 'a' }, { status: 'waiting', step: 'gate', wake: { kind: 'pr', target: 'x' } }]) });
  expect(waiting.gc.check().opened).toBe(false);
  expect(waiting.notices.at(-1)).toContain('pr x');
  expect(waiting.planOutcomes.at(-1)).toMatchObject({ kind: 'waiting' });
  const done = harness();
  done.gc.noteTurnEnded({ lines: ['  Next step: archive the notes.'], plan: plan([{ status: 'completed', step: 'a' }, { status: 'completed', step: 'b' }]) });
  expect(done.gc.check().opened).toBe(false);
  expect(done.planOutcomes.at(-1)).toEqual({ kind: 'done' });
  // The host also gets the plan itself (its version and step count become the completion evidence).
  expect(done.planArgs.at(-1)).toMatchObject({ version: 2, steps: [{ status: 'completed' }, { status: 'completed' }] });
});

test('a completed plan cannot close when a declared artifact is missing', () => {
  const h = harness();
  h.gc.noteTurnEnded({ lines: ['done'], plan: plan([{ status: 'completed', step: 'write result', artifacts: ['/tmp/hand05-nonexistent-contract-1796004959'] }]) });
  expect(h.gc.check().opened).toBe(true);
  expect(h.opened[0]?.text).toContain('declared plan artifact is missing');
  expect(h.planOutcomes).toEqual([]);
});

test('a completed plan cannot close over an unresolved structured file write', () => {
  const failed = { role: 'tool', toolName: 'Write', toolArgs: { file_path: '/tmp/result' }, toolResult: { ok: false, error: 'disk full' } };
  const repaired = { role: 'tool', toolName: 'Write', toolArgs: { file_path: '/tmp/result' }, toolResult: { ok: true } };
  const done = plan([{ status: 'completed', step: 'write result' }]);
  const h = harness();
  h.gc.noteTurnEnded({ lines: ['done'], plan: done, rows: [failed] });
  expect(h.gc.check().opened).toBe(true);
  expect(h.opened[0]?.text).toContain('[artifact]');
  expect(h.planOutcomes).toEqual([]);
  const fixed = harness();
  fixed.gc.noteTurnEnded({ lines: ['done'], plan: done, rows: [failed, repaired] });
  expect(fixed.gc.check().opened).toBe(false);
  expect(fixed.planOutcomes.at(-1)).toEqual({ kind: 'done' });
});

test('plan continues are bounded, a person resets them, and an untouched plan never counts as progress', () => {
  const h = harness();
  const open = plan([{ status: 'pending', step: 'a' }]);
  for (let n = 1; n <= DEFAULT_PLAN_CONTINUE_LIMIT; n++) {
    h.gc.noteTurnEnded({ lines: ['…'], plan: open });
    expect(h.gc.check().opened).toBe(true);
  }
  h.gc.noteTurnEnded({ lines: ['…'], plan: open });
  expect(h.gc.check()).toEqual({ opened: false, reason: 'plan-limit' });
  expect(h.notices.at(-1)).toContain('a person is needed');
  h.gc.noteHumanTurn();
  h.gc.noteTurnEnded({ lines: ['…'], plan: open });
  expect(h.gc.check().opened).toBe(true);
  // The plan was not updated this turn (version unchanged): a structure gap, not "still open".
  const untouched = harness();
  untouched.gc.noteTurnEnded({ lines: ['  Thanks, that is all.'], plan: { version: 5, versionAtTurnStart: 5, steps: [{ status: 'pending', step: 'a' }] } });
  expect(untouched.gc.check().opened).toBe(false);
});

test('newly completed structured steps renew the stagnant budget beyond the old total cap', () => {
  const h = harness({ planContinueLimit: 2 });
  const steps = Array.from({ length: 14 }, (_, i) => ({ step: `step ${i}`, status: 'pending' as const }));
  for (let done = 0; done < steps.length; done++) {
    h.gc.noteTurnEnded({ lines: ['…'], plan: plan(steps.map((step, i) => ({ ...step, status: i < done ? 'completed' : 'pending' }))) });
    expect(h.gc.check()).toEqual({ opened: true, reason: 'plan-open' });
  }
  expect(h.opened.length).toBeGreaterThan(DEFAULT_PLAN_CONTINUE_LIMIT);
  expect(h.events.some((event) => event.data.reason === 'plan-progress')).toBe(true);
});

test('version bumps, changed plan labels, and re-completion cannot fake progress', () => {
  const h = harness({ planContinueLimit: 2 });
  const state = (a: PlanWireStep['status'], label = 'a') => plan([{ step: label, status: a }, { step: 'b', status: 'pending' }]);
  h.gc.noteTurnEnded({ lines: ['…'], plan: state('pending') }); expect(h.gc.check().opened).toBe(true);
  h.gc.noteTurnEnded({ lines: ['…'], plan: state('completed') }); expect(h.gc.check().opened).toBe(true);
  h.gc.noteTurnEnded({ lines: ['…'], plan: state('pending') }); expect(h.gc.check().opened).toBe(true);
  h.gc.noteTurnEnded({ lines: ['…'], plan: state('completed') }); expect(h.gc.check().reason).toBe('plan-limit');
  h.gc.noteHumanTurn();
  h.gc.noteTurnEnded({ lines: ['…'], plan: state('pending') }); expect(h.gc.check().opened).toBe(true);
  h.gc.noteTurnEnded({ lines: ['…'], plan: state('completed', 'renamed') }); expect(h.gc.check().opened).toBe(true);
  h.gc.noteTurnEnded({ lines: ['…'], plan: state('completed', 'renamed') }); expect(h.gc.check().reason).toBe('plan-limit');
});

test('no plan: ordinary chat is untouched; when the old rules would continue, one plan nudge comes first, then the old rules', () => {
  const plain = harness({ planNudge: true });
  plain.gc.noteTurnEnded({ lines: ['  Here is the answer.'] });
  expect(plain.gc.check()).toEqual({ opened: false, reason: 'not-armed' });
  const h = harness({ planNudge: true });
  const pledge = { lines: ['  I will run the remaining checks now.'] };
  h.gc.noteTurnEnded(pledge);
  expect(h.gc.check()).toEqual({ opened: true, reason: 'plan-nudge' });
  expect(h.opened[0]!.text).toBe(PLAN_NUDGE_PROMPT);
  // Still no plan after the nudge: back to the wording rules.
  h.gc.noteTurnEnded({ lines: ['  I will run the remaining checks now, really.'] });
  expect(h.gc.check().reason).toBe('pledge-without-result');
  // Without the switch the old behaviour is unchanged.
  const off = harness();
  off.gc.noteTurnEnded(pledge);
  expect(off.gc.check().reason).toBe('pledge-without-result');
});

test('plan versus wording is compared, never obeyed: a sentence-only pledge on a finished plan logs turn.outcome-mismatch and does not continue', () => {
  const h = harness();
  h.gc.noteTurnEnded({ lines: ['  I will run the remaining checks now.'], plan: plan([{ status: 'completed', step: 'a' }]) });
  expect(h.gc.check().opened).toBe(false);
  expect(h.events.find((e) => e.event === 'turn.outcome-mismatch')?.data).toMatchObject({ kind: 'spurious', seat: 'D' });
});

test('ELN-SEAT-TURN-PACING: a minimum-interval refusal keeps the arm and measures again once at retryAt; the run cap drops it', () => {
  const deferred: number[] = [];
  const fns: Array<() => void> = [];
  const results: StartTurnIfIdleResult[] = [
    { opened: false, reason: 'Cap', detail: 'pacing:min-interval', retryAt: 1_000_000 + 25_000 },
    { opened: true, turnId: 't2' },
  ];
  const gc = createGoalContinue({
    startTurnIfIdle: () => results.shift()!, isEnabled: () => true, now: () => 1_000_000,
    defer: (fn, ms) => { deferred.push(ms); fns.push(fn); }, log: () => {}, seat: 'D',
  });
  gc.noteTurnEnded({ lines: SCENES.en, plan: plan([{ status: 'pending', step: 'a' }]) });
  expect(gc.check()).toEqual({ opened: false, reason: 'Cap' });
  expect(deferred).toEqual([25_000]);
  fns[0]!();
  expect(results).toHaveLength(0); // the deferred check opened the turn
  const capped = createGoalContinue({
    startTurnIfIdle: () => ({ opened: false, reason: 'Cap', detail: 'pacing:run-cap 5/5' }), isEnabled: () => true,
    defer: (fn, ms) => { deferred.push(ms); fns.push(fn); }, log: () => {}, seat: 'D',
  });
  capped.noteTurnEnded({ lines: SCENES.en, plan: plan([{ status: 'pending', step: 'a' }]) });
  capped.check();
  expect(deferred).toHaveLength(1); // no retry armed — rest until an event or a person
  expect(capped.check()).toEqual({ opened: false, reason: 'not-armed' });
});

test('plan cap resumes once on successful artifact progress, then stops without new progress', () => {
  const h = harness({ planContinueLimit: 1 });
  const openPlan = plan([{ status: 'pending', step: 'build' }]);
  h.gc.noteTurnEnded({ lines: [], plan: openPlan });
  expect(h.gc.check()).toEqual({ opened: true, reason: 'plan-open' });
  h.gc.noteTurnEnded({ lines: [], plan: openPlan, rows: [{ role: 'tool', toolName: 'Edit', toolResult: { ok: true } }] });
  expect(h.gc.check()).toEqual({ opened: true, reason: 'plan-open' });
  h.gc.noteTurnEnded({ lines: [], plan: openPlan });
  expect(h.gc.check()).toEqual({ opened: false, reason: 'plan-limit' });
});

test('failed edits and successful mail do not waive the plan cap', () => {
  const h = harness({ planContinueLimit: 1 });
  const openPlan = plan([{ status: 'pending', step: 'build' }]);
  h.gc.noteTurnEnded({ lines: [], plan: openPlan });
  expect(h.gc.check().opened).toBe(true);
  h.gc.noteTurnEnded({ lines: [], plan: openPlan, rows: [
    { role: 'tool', toolName: 'Edit', toolResult: { ok: false } },
    { role: 'tool', toolName: 'MsgPost', toolResult: { ok: true } },
  ] });
  expect(h.gc.check()).toEqual({ opened: false, reason: 'plan-limit' });
});

test('progress across a ten-turn window resumes once, then routes stagnation to the steward', () => {
  const h = harness();
  const openPlan = plan([{ status: 'pending', step: 'build' }]);
  for (let n = 0; n < DEFAULT_PLAN_CONTINUE_LIMIT; n++) {
    h.gc.noteTurnEnded({ lines: [], plan: openPlan, rows: n === 5 ? [{ role: 'tool', toolName: 'Edit', toolResult: { ok: true } }] : [] });
    expect(h.gc.check().opened).toBe(true);
  }
  h.gc.noteTurnEnded({ lines: [], plan: openPlan });
  expect(h.gc.check()).toEqual({ opened: true, reason: 'plan-open' });
  expect(h.blocks).toHaveLength(0);
  for (let n = 1; n < DEFAULT_PLAN_CONTINUE_LIMIT; n++) {
    h.gc.noteTurnEnded({ lines: [], plan: openPlan });
    expect(h.gc.check().opened).toBe(true);
  }
  h.gc.noteTurnEnded({ lines: [], plan: openPlan });
  expect(h.gc.check()).toEqual({ opened: false, reason: 'plan-limit' });
  expect(h.blocks).toHaveLength(1);
  expect(h.blocks[0]).toEqual(['HUMAN_DECISION', 'plan-limit', expect.stringContaining('10/10'), 'plan-limit']);
});

test('large artifact progress among many rows resumes the plan cap once, then the cap still stops stagnation', () => {
  const openPlan = plan([{ status: 'pending', step: 'build' }]);
  const h = harness({ planContinueLimit: 1 });
  h.gc.noteTurnEnded({ lines: [], plan: openPlan });
  expect(h.gc.check()).toEqual({ opened: true, reason: 'plan-open' });

  const rows = Array.from({ length: 4096 }, () => ({ role: 'tool', toolName: 'Read', toolResult: { ok: true } }));
  rows.push({ role: 'tool', toolName: 'Edit', toolResult: { ok: true, output: 'artifact-data'.repeat(100_000) } } as typeof rows[number]);
  h.gc.noteTurnEnded({ lines: [], plan: openPlan, rows });
  expect(h.gc.check()).toEqual({ opened: true, reason: 'plan-open' });
  expect(h.blocks).toHaveLength(0);
  h.gc.noteTurnEnded({ lines: [], plan: openPlan });
  expect(h.gc.check()).toEqual({ opened: false, reason: 'plan-limit' });
  expect(h.blocks).toHaveLength(1);

  const noArtifact = harness({ planContinueLimit: 1 });
  noArtifact.gc.noteTurnEnded({ lines: [], plan: openPlan });
  expect(noArtifact.gc.check()).toEqual({ opened: true, reason: 'plan-open' });
  noArtifact.gc.noteTurnEnded({ lines: [], plan: openPlan, rows: rows.slice(0, -1) });
  expect(noArtifact.gc.check()).toEqual({ opened: false, reason: 'plan-limit' });
});

test('plan cap policy may be disabled even when an artifact changed', () => {
  const old = process.env.ELANOUS_TUI_PLAN_CAP_AUTO_RESUME;
  process.env.ELANOUS_TUI_PLAN_CAP_AUTO_RESUME = '0';
  try {
    const h = harness({ planContinueLimit: 1 });
    const openPlan = plan([{ status: 'pending', step: 'build' }]);
    h.gc.noteTurnEnded({ lines: [], plan: openPlan });
    expect(h.gc.check().opened).toBe(true);
    h.gc.noteTurnEnded({ lines: [], plan: openPlan, rows: [{ role: 'tool', toolName: 'Edit', toolResult: { ok: true } }] });
    expect(h.gc.check()).toEqual({ opened: false, reason: 'plan-limit' });
  } finally {
    if (old === undefined) delete process.env.ELANOUS_TUI_PLAN_CAP_AUTO_RESUME;
    else process.env.ELANOUS_TUI_PLAN_CAP_AUTO_RESUME = old;
  }
});
