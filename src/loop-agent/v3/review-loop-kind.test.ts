// REVIEW-LOOP-CLEAR-STALE — the review loop's settle also clears same-head results no run of this loop owns (a scale-out capsule ·
// a hand's `eln self review` · a run lost across a restart) and that carry no settle record. Synthetic doors · literal expectations
// (OPS-RULES 11) · the REAL result reader / triage writer over a temp review-results dir · LLM 0 · no network.
import { afterEach, describe, expect, test } from 'bun:test';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawn } from 'node:child_process';
import { loadCard } from '../card.js';
import { agentHome, fileAgentMemory } from '../memory.js';
import { tickAgent } from '../runtime.js';
import { withPolicies } from '../policy-context.js';
import type { AgentBody, BodyCtx, Observation } from '../runtime.js';
import { createReviewLoopBody, liveReviewLoopDeps, readReviewResultView, triagePath, writeTriageFile, type ReviewLoopDeps } from './review-loop-kind.js';
import { loadTickBudgetPolicy } from '../../kit/loop-tick-budget/index.js';
import { ReviewSlotLedger } from '../../agent-substrate/review-runner-guard.js';
import { emptyReviewLoopState, planReviewTick, readReviewLoopState, runKey, withReviewLoopStateLock, writeReviewLoopState, type ReviewLoopPolicy } from '../../kit/review-loop/index.js';
import { fileReviewLedgerStore } from '../../kit/stage-ledger/review.js';
import { decideReviewer, loadReviewMixPolicy, reviewerModel, type ReviewDecision } from '../../kit/review-mix/index.js';
import { livePrHeadRetrySpent, liveReviewFailureBlocks } from '../../kit/review-mix/live.js';
import { readCoreLoopBeat } from '../../kit/watchdog-plane/index.js';

const policies = loadCard('review-loop').policies;
const now = new Date('2027-01-04T01:00:00Z');
const headOf = (pr: number, gen = 'ab') => `${pr.toString(16).padStart(8, '0')}${gen.repeat(16)}`;
const k = (pr: number, head: string) => `${pr}@${head.slice(0, 12)}`;
const dirs: string[] = [];
afterEach(() => { for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true }); });

function world(waits: Array<{ pr: number; head: string }>, o: { throwFor?: number; freeSlots?: number; unreadableLedger?: boolean; refuseStart?: boolean; nowMs?: () => number } = {}) {
  // Mission TMPDIR can sit under the operational root, where the test write guard blocks stage-ledger writes.
  const root = mkdtempSync(join('/tmp', 'review-loop-clear-stale-')); dirs.push(root);
  const stateRoot = join(root, 'state'); const results = join(root, 'review-results'); mkdirSync(results, { recursive: true });
  const rows = waits.map((w, i) => ({ at: new Date(now.getTime() - (10 - i) * 60_000).toISOString(), pr: w.pr, head: w.head, event: 'decision', cls: 'review-required' }));
  const started: number[] = []; const triaged: string[] = [];
  const dec = (pr: number): ReviewDecision => ({ pr, primary: 'terra', reviewer: null, order: ['terra'], fallback: [], blocked: {}, claudeAccount: null, env: {}, slot: 0, total: 1, fingerprint: '', line: '' });
  const deps: ReviewLoopDeps = {
    ...(o.nowMs ? { nowMs: o.nowMs } : {}),
    landRows: () => o.unreadableLedger ? null : rows,
    decide: dec,
    freeSlots: () => o.freeSlots ?? 4,
    result: (pr, head) => { if (pr === o.throwFor) throw new Error('corrupt review result (synthetic)'); return readReviewResultView(results, pr, head); },
    alive: () => false,
    logTail: () => '',
    start: pr => {
      if (o.refuseStart) return { ok: false, why: 'synthetic slot refusal' };
      // The ledger deduplicates results by slot token. Each new attempt owns a fresh slot.
      const token = started.includes(pr) ? `t${pr}-${started.length}` : `t${pr}`;
      started.push(pr);
      return { ok: true, token, pid: 7000 + started.length };
    },
    release: () => {},
    heartbeat: () => {},
    stop: () => true,
    writeTriage: (pr, head, row) => { triaged.push(k(pr, head)); return writeTriageFile(results, pr, head, row, 'loop:review-loop'); },
    post: () => null,
  };
  const card = loadCard('review-loop');
  const home = agentHome(stateRoot, 'review-loop');
  const body: AgentBody = createReviewLoopBody({ stateRoot, card }, deps);
  // a saved ACP review as `eln self review` writes it (the requested route ⊕ the responder's own model id · kit/resource-facts)
  const model = reviewerModel('claude-acp', loadReviewMixPolicy());
  const save = (pr: number, head: string, verdict: string, extra: Record<string, unknown> = {}) =>
    writeFileSync(join(results, `pr-${pr}-${head.slice(0, 12)}.json`), JSON.stringify({ reviewed: true, verdict, headCommit: head, reviewer: 'claude-acp', model, respondedModel: `claude-${model}`, mustFix: ['이름 바꾸기'], shouldFix: [], ...extra }));
  const tick = (at = now, beforeActions?: () => void) => withPolicies(policies, async () => {
    const ctx = { now: at, card } as unknown as BodyCtx;
    const obs = await body.observe(ctx) as Observation;
    const planned = body.plan(obs, ctx);
    beforeActions?.();
    const lines: string[] = [];
    for (const p of planned) lines.push((await body.actions[p.action]!.run(p.target ?? '', { ...ctx, obs, by: 'test' })).line);
    return { obs, planned: planned.map(p => `${p.action}:${p.target}`), lines };
  });
  return { tick, save, results, home, started, triaged, body, card, stateRoot, deps, state: () => readReviewLoopState(home) };
}

test('repeated host placement refusals become a durable terminal failure', async () => {
  const w = world([]);
  const pr = 66560; const head = headOf(pr);
  w.deps.logTail = () => JSON.stringify({ refusal: 'review-placement-unavailable', failureReason: 'mshq: review cap 0' });
  // source: 내부 문서 `SIMKIT` — this replay uses the shipped same_head_run_max of 3
  for (let attempt = 0; attempt < 3; attempt++) {
    const at = new Date(now.getTime() + attempt * 31 * 60_000);
    const state = w.state();
    state.runs.push({ pr, head, reviewer: 'terra', token: `token-${attempt}`, pid: 9000 + attempt, startedAt: at.toISOString(), attempt, log: `refusal-${attempt}`, fleet: true, fleetHost: 'mshq' });
    expect(writeReviewLoopState(w.home, state)).toBe(true);
    await w.tick(at);
  }
  const rows = w.state().fleetRefusals ?? [];
  expect(rows).toHaveLength(1);
  expect(rows[0]).toMatchObject({ pr, head, host: 'mshq', attempts: 3, terminal: true, reason: 'mshq: review cap 0' });
  expect(w.state().runs).toEqual([]);
});

test('a thrown land ledger read does not prevent an independent judge review', async () => {
  const w = world([]);
  const pr = 50814; const head = headOf(pr);
  w.deps.landRows = () => { throw new Error('land ledger unavailable'); };
  w.deps.judgeRequests = () => [{ pr, head, since: now.toISOString(), scope: 'core' }];
  const { obs } = await w.tick();
  expect(w.started).toEqual([50814]);
  expect(obs.kpi).toBeNull();
  expect(obs.facts.join(' ')).toContain('land-graph ledger unreadable');
});

test('an older observation cannot overwrite a newer review KPI', async () => {
  const w = world([]);
  const s = emptyReviewLoopState();
  s.kpi = { review_waiting: 7, running: 0, cap: 4, at: '2027-01-04T01:02:00.000Z', split: { supply: 7, blocked: 0, supplySince: [] } };
  expect(writeReviewLoopState(w.home, s)).toBe(true);
  await w.tick();
  expect(w.state().kpi?.at).toBe('2027-01-04T01:02:00.000Z');
  expect(w.state().kpi?.split?.supply).toBe(7);
});

describe('REVIEW-DISPATCH-SINGLE-DOOR', () => {
  const pr = 51420;
  const head = headOf(pr);
  const receipt = { pr, head, since: now.toISOString() };

  test('P0 receipt queues once under the loop seat before the mix selects the reviewer', async () => {
    const w = world([]);
    w.deps.p0GreenWaits = () => [receipt];
    const store = fileReviewLedgerStore(w.stateRoot);
    const policy = { ...loadReviewMixPolicy(), mix: { terra: 0, 'claude-acp': 0, 'gemini-acp': 0, 'agy-claude': 0, grok: 1 } };
    w.deps.decide = n => {
      const read = store.read();
      if (!read.ok) throw new Error(read.error);
      expect(read.rows.map(r => [r.phase, r.subject, r.actor])).toEqual([['request', `${pr}@${head}`, w.card.address.toUpperCase()]]);
      return decideReviewer({ pr: n, policy, signals: null });
    };
    await w.tick();
    expect(w.started).toEqual([pr]);
    const read = store.read();
    if (!read.ok) throw new Error(read.error);
    expect(read.rows.map(r => r.meta?.state)).toEqual(['requested', 'assigned', 'running']);
    expect(read.rows.at(-1)?.meta?.reviewer).toBe('grok');
    expect(new Set(read.rows.map(r => r.id)).size).toBe(1);
  });

  test('unwritable queue defers dispatch until the next tick', async () => {
    const w = world([]);
    w.deps.p0GreenWaits = () => [receipt];
    mkdirSync(w.stateRoot, { recursive: true });
    const obstacle = join(w.stateRoot, 'stage-ledger');
    writeFileSync(obstacle, 'blocked');
    const { obs } = await w.tick();
    expect(w.started).toEqual([]);
    expect(obs.facts.join(' ')).toContain('리뷰 큐 등록 실패');
    rmSync(obstacle);
    await w.tick();
    expect(w.started).toEqual([pr]);
  });

  test('a waived wait with no eligible reviewer cannot force a recovery start', async () => {
    const w = world([{ pr, head }]);
    const state = w.state();
    state.waived.push(k(pr, head));
    writeReviewLoopState(w.home, state);
    const decide = w.deps.decide;
    w.deps.decide = n => ({ ...decide(n), order: [] });
    const { obs } = await w.tick();
    const choices = (obs as { elan?: { organChoices?: Array<{ action: string }> } }).elan?.organChoices ?? [];
    expect(choices.some(c => c.action === 'review')).toBe(false);
    expect(w.started).toEqual([]);
  });
});

test('legacy stall hold starts a bounded timer without erasing the failure', async () => {
  const pr = 51419; const head = headOf(pr); const key = k(pr, head);
  const other = 51418; const otherHead = headOf(other);
  const w = world([{ pr, head }, { pr: other, head: otherHead }]);
  const seed = w.state(); seed.stalls = { [key]: 3 }; seed.incidents = [`review-loop:stalled:${key}`];
  expect(writeReviewLoopState(w.home, seed)).toBe(true);
  await w.tick();
  expect(w.state().stallAt?.[key]).toBe(now.toISOString());
  expect(w.started).toEqual([other]);
  await w.tick(new Date(now.getTime() + 24 * 60 * 60_000));
  expect(w.started).toContain(pr);
  expect(w.state().stalls?.[key]).toBe(3);
  expect(w.state().incidents).toContain(`review-loop:stalled:${key}`);
});

describe('stalled review ownership and dispatch', () => {
  const pr = 51420;
  const head = headOf(pr);
  const key = k(pr, head);
  const later = new Date(now.getTime() + 16 * 60_000);

  test('failed signal and delayed exit keep the slot until a later tick confirms death', async () => {
    const w = world([{ pr, head }]);
    const released: Array<string | null> = [];
    const beats: Array<string | null> = [];
    let live = true;
    const stops: number[] = [];
    w.deps.alive = () => live;
    w.deps.stop = pid => { stops.push(pid); return stops.length > 1; };
    w.deps.release = token => { released.push(token); };
    w.deps.heartbeat = token => { beats.push(token); };
    await w.tick();
    for (const offset of [0, 1]) {
      beats.length = 0;
      const tick = await w.tick(new Date(later.getTime() + offset * 60_000));
      expect(tick.lines.join()).toContain('종료 미확인');
      expect(beats).toContain(`t${pr}`);
      expect(w.state().runs.map(r => r.pid)).toEqual([7001]);
      expect(released).toEqual([]);
      expect(w.state().stalls?.[key]).toBeUndefined();
      expect(w.state().headRuns?.[key]).toBeUndefined();
    }
    live = false;
    await w.tick(new Date(later.getTime() + 2 * 60_000));
    expect(stops).toEqual([7001, 7001]);
    expect(w.started).toEqual([pr]);
    expect(released).toEqual([`t${pr}`]);
    expect(w.state().runs).toEqual([]);
    expect(w.state().stalls?.[key]).toBe(1);
    expect(w.state().headRuns?.[key]?.n).toBe(1);
  });

  test('a late verdict while termination is pending keeps the slot through exit without charging a timeout', async () => {
    const w = world([{ pr, head }]);
    let live = true;
    let stops = 0;
    let releases = 0;
    w.deps.alive = () => live;
    w.deps.stop = () => { stops++; return true; };
    w.deps.release = () => { releases++; };
    await w.tick();
    await w.tick(later);
    w.save(pr, head, 'pass');
    await w.tick(new Date(later.getTime() + 60_000));
    expect(stops).toBe(1);
    expect(releases).toBe(0);
    expect(w.state().runs).toHaveLength(1);
    live = false;
    await w.tick(new Date(later.getTime() + 2 * 60_000));
    expect(releases).toBe(1);
    expect(w.state().settled[key]?.verdict).toBe('pass');
    expect(w.state().stalls?.[key]).toBeUndefined();
    expect(w.state().headRuns?.[key]).toBeUndefined();
  });

  test('a head another hand finished during the tick is not reviewed a second time', async () => {
    const w = world([{ pr, head }], { freeSlots: 1 });
    await withPolicies(policies, async () => {
      const ctx = { now, card: w.card } as unknown as BodyCtx, body = createReviewLoopBody(w, w.deps);
      const obs = await body.observe(ctx) as Observation;
      expect(body.plan(obs, ctx).some(a => a.action === 'review')).toBe(true);
      w.save(pr, head, 'fail');
      expect((await body.actions.review!.run(key, { ...ctx, obs, by: 'test' })).line).toContain('이 틱 도중에 결과가 나왔다 (fail)');
      expect(w.started).toEqual([]);
    });
  });

  for (const recovery of [false, true]) test(`crossed ticks cannot duplicate a start or bypass the last stall (recovery=${recovery})`, async () => {
    const w = world([{ pr, head }], { freeSlots: recovery ? 0 : 1 });
    const seed = w.state();
    seed.stalls = { [key]: 2 };
    writeReviewLoopState(w.home, seed);
    let live = true;
    w.deps.alive = () => live;
    w.deps.stop = () => { live = false; return true; };
    const start = w.deps.start;
    w.deps.start = (...args) => {
      expect(() => withReviewLoopStateLock(w.home, () => {}, { waitMs: 0 })).toThrow('state lock busy');
      return start(...args);
    };
    await withPolicies(policies, async () => {
      const ctx = { now, card: w.card } as unknown as BodyCtx;
      const stale = createReviewLoopBody(w, w.deps);
      const obs = await stale.observe(ctx) as Observation;
      stale.plan(obs, ctx);
      const act = () => stale.actions.review!.run(key, { ...ctx, obs, by: 'test' });
      w.deps.freeSlots = () => 1;
      await w.tick();
      expect((await act()).line).toContain('이미 리뷰 진행 중');
      await w.tick(later);
      expect(w.state().stalls?.[key]).toBe(3);
      expect(w.state().headRuns?.[key]?.n).toBe(1);
      expect((await act()).line).toContain('stall limit');
      expect(w.started).toEqual([pr]);
      expect(w.state().runs).toEqual([]);
    });
  });

  test('recovery keeps a live stall, then charges its diff once and holds a new head with that diff', async () => {
    const next = headOf(pr, 'cd');
    const id = 'f'.repeat(64);
    const diff = `${pr}@id:${id}`;
    const w = world([{ pr, head: next }], { freeSlots: 0 });
    w.deps.identityKey = () => id;
    w.deps.sameIdentity = () => true;
    let live = true;
    let signals = 0;
    const released: Array<string | null> = [];
    w.deps.alive = () => live;
    w.deps.stop = () => { if (++signals === 2) live = false; return true; };
    w.deps.release = token => { released.push(token); };
    await withPolicies(policies, async () => {
      const ctx = { now: later, card: w.card } as unknown as BodyCtx;
      const obs = await w.body.observe(ctx) as Observation;
      w.body.plan(obs, ctx);
      // Another tick published a run after this recovery choice was offered.
      const state = w.state();
      state.headRuns = { [diff]: { n: 2, at: now.toISOString() } };
      state.runs.push({ pr, head, runKey: diff, reviewer: 'terra', token: 'old', pid: 42, log: 'old.log', startedAt: now.toISOString(), attempt: 1 });
      writeReviewLoopState(w.home, state);
      w.deps.freeSlots = () => 1;
      const act = () => w.body.actions.review!.run(diff, { ...ctx, obs, by: 'test' });
      await act();
      expect(w.state().runs.map(r => r.token)).toEqual(['old']);
      expect(released).toEqual([]);
      expect(w.state().headRuns?.[diff]?.n).toBe(2);
      expect((await act()).line).toContain('같은 head 결과 없는 실행 상한');
    });
    expect(released).toEqual(['old']);
    expect(w.state().stalls).toEqual({ [key]: 1 });
    expect(w.state().headRuns?.[diff]?.n).toBe(3);
    const tick = await w.tick(later);
    expect(tick.obs.facts.join()).toContain('같은 head 결과 없는 실행 3회');
    expect(w.started).toEqual([]);
  });
});

test('the deadline after planning cannot starve eight planned reviews', async () => {
  const w = world(Array.from({ length: 8 }, (_, i) => ({ pr: 51000 + i, head: headOf(51000 + i) })));
  const budgetMs = loadTickBudgetPolicy(w.card.id).budgetMs;
  let clock = now.getTime();
  const deps: ReviewLoopDeps = {
    ...w.deps,
    nowMs: () => clock,
    freeSlots: () => 8,
  };
  const body = createReviewLoopBody(w, deps);
  const report = await tickAgent(w.card, { ...body, plan: (obs, ctx) => {
    const planned = body.plan(obs, ctx);
    clock += budgetMs;
    return planned;
  } }, {
    memory: fileAgentMemory(w.stateRoot, w.card.id, w.card.supervisor), post: () => null, beat: () => {}, llm: null,
  }, now);
  expect({ planned: report.planned, started: w.started.length, deferred: report.deferred?.length ?? 0 }).toEqual({
    planned: 8, started: 2, deferred: 6,
  });
  expect(report.acted).toHaveLength(2);
  expect(report.acted).toContain('review:51000@0000c738abab');
  expect(report.deferred?.every(line => line.endsWith('리뷰 시작 예산 소진 — 다음 틱'))).toBe(true);
});

test('cold author cache cannot starve starts after observation exhausts the budget', async () => {
  const w = world(Array.from({ length: 8 }, (_, i) => ({ pr: 51000 + i, head: headOf(51000 + i) })));
  const policy = loadTickBudgetPolicy(w.card.id);
  let clock = now.getTime();
  const deps: ReviewLoopDeps = {
    ...w.deps,
    nowMs: () => clock,
    freeSlots: () => { clock += policy.budgetMs; return 8; },
    authorFamilies: () => ['fixture-family'],
    decide: (pr, families) => {
      const pick = w.deps.decide(pr);
      return families?.includes('fixture-family')
        ? { ...pick, primary: 'gemini-acp', reviewer: 'gemini-acp', order: ['gemini-acp'] }
        : pick;
    },
  };
  const report = await tickAgent(w.card, createReviewLoopBody(w, deps), {
    memory: fileAgentMemory(w.stateRoot, w.card.id, w.card.supervisor), post: () => null, beat: () => {}, llm: null,
  }, now);
  expect(report.planned).toBe(8);
  expect(w.started).toEqual([51000, 51001]);
  expect(w.state().runs.map(run => run.reviewer)).toEqual(['gemini-acp', 'gemini-acp']);
});

test('author lookup receives only the pre-start budget', async () => {
  const pr = 51000;
  const w = world([{ pr, head: headOf(pr) }]);
  let clock = now.getTime();
  const timeouts: Array<number | undefined> = [];
  const deps: ReviewLoopDeps = {
    ...w.deps,
    nowMs: () => clock,
    authorFamilies: (_pr, _head, _repo, timeoutMs) => {
      timeouts.push(timeoutMs);
      clock += timeoutMs ?? 0;
      return ['fixture-family'];
    },
  };
  const report = await tickAgent(w.card, createReviewLoopBody(w, deps), {
    memory: fileAgentMemory(w.stateRoot, w.card.id, w.card.supervisor), post: () => null, beat: () => {}, llm: null,
  }, now);
  expect(timeouts).toEqual([105_000]);
  expect(w.started).toEqual([51000]);
  expect(report.phaseMs?.budgetWaits).toBe(105_000);
  expect(report.deferred).toBeUndefined();
});

test('missing land ledger is unreadable rather than an empty queue', () => {
  const root = mkdtempSync(join(tmpdir(), 'review-loop-missing-ledger-')); dirs.push(root);
  const deps = liveReviewLoopDeps({ stateRoot: root, card: loadCard('review-loop') });
  expect(deps.landRows()).toBeNull();
});

test('unreadable ledger is recorded in tick observation', async () => {
  const w = world([], { unreadableLedger: true });
  const { obs } = await w.tick();
  expect(obs.unreadable).toContain('land-graph ledger unreadable');
  expect(w.started).toEqual([]);
});

test('review watchdog beat counts both ledger and P0 receipt waits', async () => {
  const w = world([{ pr: 44822, head: 'a'.repeat(40) }]);
  const body = createReviewLoopBody({ stateRoot: w.stateRoot, card: w.card }, {
    ...w.deps,
    p0GreenWaits: () => [{ pr: 44823, head: 'b'.repeat(40), since: '2027-01-04T00:55:00.000Z' }],
  });

  await withPolicies(policies, async () => body.observe({ now, card: w.card } as BodyCtx));

  expect(readCoreLoopBeat(w.stateRoot, 'review-loop')).toMatchObject({
    loop: 'review-loop',
    at: '2027-01-04T01:00:00.000Z',
    ok: true,
    saw: 2,
  });
});

test('retry-exhausted wait remains visible after its incident has been recorded', async () => {
  const pr = 51101; const head = headOf(pr); const key = k(pr, head);
  const w = world([{ pr, head }]);
  const state = w.state();
  state.retries[key] = 2;
  state.retryFailedAt = { [key]: now.toISOString() };
  state.incidents.push(key);
  writeReviewLoopState(w.home, state);
  const { obs, planned } = await w.tick();
  expect(planned).toEqual([]);
  // REVIEW-WAITING-KPI-DEAD-ROWS (#44423): a retry-exhausted head is a dead row, not review_waiting — it stays visible in the facts
  expect(obs.kpi).toBe(0);
  expect(obs.facts.some(line => line.includes(`#${pr}`) && line.includes('결과 없는 리뷰 2회'))).toBe(true);
  expect(obs.incidents ?? []).toEqual([]);
});

test('a refused start leaves its reason in the action result', async () => {
  const pr = 51100;
  const w = world([{ pr, head: headOf(pr) }], { refuseStart: true });
  const tick = await w.tick();
  expect(w.started).toEqual([]);
  expect(tick.lines.some(line => line.includes('synthetic slot refusal'))).toBe(true);
});

test('a tick persists a refused review and its reason in the case ledger', async () => {
  const pr = 51102;
  const w = world([{ pr, head: headOf(pr) }], { refuseStart: true });
  const memory = fileAgentMemory(w.stateRoot, w.card.id, w.card.supervisor);
  await tickAgent(w.card, w.body, { memory, post: () => null, beat: () => {}, speak: () => {}, llm: null }, now, { policies });
  const cases = readFileSync(join(w.home, 'cases.jsonl'), 'utf8').trim().split('\n').map(line => JSON.parse(line));
  expect(cases.some(row => row.kind === 'act' && row.subject.includes(String(pr)) && row.why.includes('synthetic slot refusal'))).toBe(true);
  expect(w.started).toEqual([]);
});

test('five waiting PRs with no free slot stay visible with a rejection reason', async () => {
  const waits = [51111, 51112, 51113, 51114, 51115].map(pr => ({ pr, head: headOf(pr) }));
  const w = world(waits, { freeSlots: 0 });
  const { obs, planned } = await w.tick();
  expect(planned).toEqual([]);
  expect(w.started).toEqual([]);
  expect(obs.subjects.map(s => s.summary)).toEqual(waits.map(wait => `#${wait.pr} @${wait.head.slice(0, 12)} 미발사: 빈 슬롯 0`));
});
test('same ledger records five waiting targets after over-cap notes have already been sent', async () => {
  const waits = [51301, 51302, 51303, 51304, 51305].map(pr => ({ pr, head: headOf(pr) }));
  const w = world(waits);
  const state = w.state();
  state.overCapNoted = waits.map(x => k(x.pr, x.head));
  writeReviewLoopState(w.home, state);
  const body = createReviewLoopBody({ stateRoot: w.stateRoot, card: w.card }, { ...w.deps, overCap: () => 'synthetic over cap' });
  const memory = fileAgentMemory(w.stateRoot, w.card.id, w.card.supervisor);
  await tickAgent(w.card, body, { memory, post: () => null, beat: () => {}, speak: () => {}, llm: null }, now, { policies });
  const cases = readFileSync(join(w.home, 'cases.jsonl'), 'utf8').trim().split('\n').map(line => JSON.parse(line));
  const tick = cases.find(row => row.kind === 'tick');
  expect(tick.why).toContain('대상 5');
  expect(tick.why).toContain('행동 0/0');
  expect(w.state().kpi?.review_waiting).toBe(5);
});

test('synthetic waiting one tick records one target and one action', async () => {
  const pr = 51311; const w = world([{ pr, head: headOf(pr) }]);
  const body = createReviewLoopBody({ stateRoot: w.stateRoot, card: w.card }, { ...w.deps, overCap: () => 'synthetic over cap' });
  const memory = fileAgentMemory(w.stateRoot, w.card.id, w.card.supervisor);
  await tickAgent(w.card, body, { memory, post: () => 1, beat: () => {}, speak: () => {}, llm: null }, now, { policies });
  const cases = readFileSync(join(w.home, 'cases.jsonl'), 'utf8').trim().split('\n').map(line => JSON.parse(line));
  const tick = cases.find(row => row.kind === 'tick');
  expect(w.state().kpi?.review_waiting).toBe(1);
  expect(tick.why).toContain('대상 1');
  expect(tick.why).toContain('행동 1/1');
});

test('five waiting PRs dispatch in one tick with twelve free slots', async () => {
  const waits = [51101, 51102, 51103, 51104, 51105].map(pr => ({ pr, head: headOf(pr) }));
  const w = world(waits, { freeSlots: 12 });
  const tick = await w.tick();
  expect(w.started).toEqual(waits.map(w => w.pr));
  expect(tick.planned).toEqual(waits.map(w => `review:${k(w.pr, w.head)}`));
});

test('runtime dispatches five waiting PRs with twelve free slots', async () => {
  const waits = [51201, 51202, 51203, 51204, 51205].map(pr => ({ pr, head: headOf(pr) }));
  const w = world(waits, { freeSlots: 12 });
  const memory = fileAgentMemory(w.stateRoot, w.card.id, w.card.supervisor);
  await tickAgent(w.card, w.body, { memory, post: () => null, beat: () => {}, speak: () => {}, llm: null }, now, { policies });
  expect(w.started).toEqual(waits.map(w => w.pr));
});

describe('review loop settle — same-head older results without a settle record (REVIEW-LOOP-CLEAR-STALE)', () => {
  test('(a) a same-head FAIL result no run owns → settled on the next tick · triage file written (clear · no security) · no new review', async () => {
    const pr = 51001; const head = headOf(pr);
    const w = world([{ pr, head }]);
    w.save(pr, head, 'FAIL');
    const t = await w.tick();
    expect(t.planned).toEqual([`settle:${k(pr, head)}`]);
    expect(w.started).toEqual([]);
    expect(w.triaged).toEqual([k(pr, head)]);
    expect(JSON.parse(readFileSync(triagePath(w.results, pr, head), 'utf8')).verdict).toBe('clear');
    const row = w.state().settled[k(pr, head)]!;
    expect([row.verdict, row.disposition, row.reviewer, row.rejected.length]).toEqual(['FAIL', 'clear', 'claude-acp', 1]);
    expect(t.lines[0]).toContain('같은 head 옛 결과 정리');
    expect(readFileSync(join(w.home, 'verdicts.jsonl'), 'utf8').trim().split('\n').length).toBe(1);
    expect(t.obs.kpi).toBe(0);
  });

  test('a settle runs on its own reserve after the tick budget is spent · the next one is checkpointed once that is spent too', async () => {
    const prs = [51001, 51002];
    const w = world([]);
    const state = w.state();
    for (const pr of prs) {
      w.save(pr, headOf(pr), 'PASS');
      state.runs.push({ pr, head: headOf(pr), reviewer: 'terra', startedAt: now.toISOString(), pid: null, token: `slot-${pr}`, log: '', attempt: 1 });
    }
    writeReviewLoopState(w.home, state);
    const { budgetMs, settleReserveMs } = loadTickBudgetPolicy(w.card.id);
    expect(settleReserveMs).toBeGreaterThan(0);
    let clock = now.getTime();
    const released: string[] = [];
    const deps: ReviewLoopDeps = {
      ...w.deps,
      nowMs: () => clock,
      freeSlots: () => { clock = now.getTime() + budgetMs; return 8; },
      release: token => { released.push(token!); clock += settleReserveMs!; },
    };
    const memory = fileAgentMemory(w.stateRoot, w.card.id, w.card.supervisor);
    const report = await tickAgent(w.card, createReviewLoopBody(w, deps), {
      memory, post: () => null, beat: () => {}, llm: null,
    }, now);
    expect(released).toEqual(['slot-51001']);
    expect(report.deferred?.[0]).toContain('리뷰 정리 예산 소진 — 다음 틱');
    expect(memory.readState().marks?.['review-loop:maintenance']).toContain('51002@');
    expect(w.state().settled[k(51001, headOf(51001))]?.verdict).toBe('PASS');
    expect(w.state().settled[k(51002, headOf(51002))]).toBeUndefined();
  });

  test('(a2) a same-head PASS result → settled with no triage file (the land graph clears PASS itself) · security finding → author card', async () => {
    const a = 51011; const b = 51012; const ha = headOf(a); const hb = headOf(b);
    const w = world([{ pr: a, head: ha }, { pr: b, head: hb }]);
    w.save(a, ha, 'PASS', { mustFix: [] });
    w.save(b, hb, 'FAIL', { securityFindings: [{ securityClass: 'secrets', text: '토큰이 로그에 남음' }] });
    await w.tick();
    const s = w.state();
    expect([s.settled[k(a, ha)]?.disposition, s.settled[k(b, hb)]?.disposition]).toEqual(['clear', 'author-card']);
    expect(w.triaged).toEqual([]);
    expect(existsSync(triagePath(w.results, a, ha))).toBe(false);
  });

  test('(b) already settled → not settled again (no verdict row · no triage) on this tick nor the next', async () => {
    const pr = 51021; const head = headOf(pr);
    const w = world([{ pr, head }]);
    w.save(pr, head, 'FAIL');
    const first = await w.tick();
    const second = await w.tick();
    expect([first.planned, second.planned]).toEqual([[`settle:${k(pr, head)}`], []]);
    expect(w.triaged).toEqual([k(pr, head)]);
    expect(readFileSync(join(w.home, 'verdicts.jsonl'), 'utf8').trim().split('\n').length).toBe(1);
    // a settle record written by someone else before this tick → the loop leaves it alone
    const pr2 = 51022; const head2 = headOf(pr2);
    const w2 = world([{ pr: pr2, head: head2 }]);
    w2.save(pr2, head2, 'FAIL');
    const st = emptyReviewLoopState();
    st.settled[k(pr2, head2)] = { at: '2027-01-04T00:00:00Z', pr: pr2, head: head2, reviewer: 'terra', verdict: 'FAIL', disposition: 'clear', must: [], edge: [], rejected: [] };
    writeReviewLoopState(w2.home, st);
    expect((await w2.tick()).planned).toEqual([]);
    expect(w2.triaged).toEqual([]);
  });

  test('(c) a result of an OLD head is never settled onto the new head → the new head is reviewed', async () => {
    const pr = 51031; const oldHead = headOf(pr, 'cd'); const newHead = headOf(pr, 'ef');
    const w = world([{ pr, head: newHead }]);
    w.save(pr, oldHead, 'FAIL');
    // a file under the new head's name that carries the old headCommit (a copied / renamed file) is not the new head's result either
    writeFileSync(join(w.results, `pr-${pr}-${newHead.slice(0, 12)}.json`), JSON.stringify({ reviewed: true, verdict: 'PASS', headCommit: oldHead, reviewer: 'terra' }));
    const t = await w.tick();
    expect(t.planned).toEqual([`review:${k(pr, newHead)}`]);
    expect(w.state().settled).toEqual({});
    expect(w.triaged).toEqual([]);
    expect(w.started).toEqual([pr]);
  });

  test('(d) an unreadable result (reader throws) → kept unsettled with the reason · no review over it · no crash · KPI counts it', async () => {
    const bad = 51041; const ok = 51042; const hb = headOf(bad); const ho = headOf(ok);
    const w = world([{ pr: bad, head: hb }, { pr: ok, head: ho }], { throwFor: bad });
    w.save(bad, hb, 'FAIL'); w.save(ok, ho, 'FAIL');
    const t = await w.tick();
    expect(t.planned).toEqual([`settle:${k(ok, ho)}`]);
    expect(w.state().settled[k(bad, hb)]).toBeUndefined();
    expect(w.started).toEqual([]);
    expect(t.obs.facts.some(f => f.includes(`리뷰 결과 읽기 실패 → 정리·재리뷰 보류: #${bad} @${hb.slice(0, 12)} (corrupt review result (synthetic))`))).toBe(true);
    expect(t.obs.kpi).toBe(1);
    // A garbled existing result is held, not mistaken for a missing result.
    const g = 51043; const hg = headOf(g);
    const w2 = world([{ pr: g, head: hg }]);
    writeFileSync(join(w2.results, `pr-${g}-${hg.slice(0, 12)}.json`), '{"reviewed": tru');
    const unreadable = await w2.tick();
    expect(unreadable.planned).toEqual([]);
    expect(unreadable.obs.facts.join(' ')).toContain('리뷰 결과 읽기 실패');
    rmSync(join(w2.results, `pr-${g}-${hg.slice(0, 12)}.json`));
    expect((await w2.tick()).planned).toEqual([`review:${k(g, hg)}`]);
  });
});

test('live admission releases failed log opens and retains spawned pid when command record fails', () => {
  const root = mkdtempSync(join(tmpdir(), 'review-loop-admission-')); dirs.push(root);
  const previous = process.env.ELANOUS_REVIEW_SLOT_ROOT;
  process.env.ELANOUS_REVIEW_SLOT_ROOT = join(root, 'slots');
  try {
    let spawns = 0;
    const deps = liveReviewLoopDeps({ stateRoot: join(root, 'state'), card: loadCard('review-loop') }, {
      reviewCap: () => 1,
      resolveRepo: () => ({ root: null, slug: null }),
      spawnReview: () => { spawns++; return { pid: 987654, unref: () => {} }; },
    });
    const failed = deps.start(51001, headOf(51001), 'terra', join(root, 'missing', 'review.log'));
    expect(failed.ok).toBe(false);
    expect(deps.freeSlots()).toBe(1);
    expect(spawns).toBe(0);
    const log = join(root, 'review.log');
    mkdirSync(`${log}.cmd`); // Force EISDIR only after the detached child exists.
    const started = deps.start(51001, headOf(51001), 'terra', log);
    expect(started.ok).toBe(true);
    if (!started.ok) throw new Error('expected child to remain tracked');
    expect(started.pid).toBe(987654);
    expect(started.token).toBeTruthy();
    expect(deps.freeSlots()).toBe(0);
    expect(deps.start(51002, headOf(51002), 'terra', join(root, 'other.log'))).toEqual({ ok: false, why: 'slot cap-full' });
    expect(spawns).toBe(1);
    deps.release(started.token, { test: true });
    expect(deps.freeSlots()).toBe(1);
  } finally {
    if (previous === undefined) delete process.env.ELANOUS_REVIEW_SLOT_ROOT;
    else process.env.ELANOUS_REVIEW_SLOT_ROOT = previous;
  }
});

test('tick persists the live run even when its command record cannot be written', async () => {
  const pr = 51200; const head = headOf(pr); const w = world([{ pr, head }]);
  const previous = process.env.ELANOUS_REVIEW_SLOT_ROOT;
  process.env.ELANOUS_REVIEW_SLOT_ROOT = join(w.stateRoot, 'slots');
  try {
    const live = liveReviewLoopDeps({ stateRoot: w.stateRoot, card: w.card }, {
      reviewCap: () => 1, resolveRepo: () => ({ root: null, slug: null }),
      spawnReview: () => ({ pid: 987655, unref: () => {} }),
    });
    w.deps.start = live.start.bind(live);
    const log = join(w.home, 'runs', `${k(pr, head).replace('@', '-')}-${now.getTime()}.log`);
    mkdirSync(`${log}.cmd`, { recursive: true });
    const tick = await w.tick();
    expect(tick.lines.some(line => line.includes('pid 987655'))).toBe(true);
    const run = w.state().runs[0]!;
    expect([run.pr, run.head, run.pid, run.log]).toEqual([pr, head, 987655, log]);
    expect(run.token).toBeTruthy();
    expect(live.freeSlots()).toBe(0);
    live.release(run.token, { test: true });
  } finally {
    if (previous === undefined) delete process.env.ELANOUS_REVIEW_SLOT_ROOT;
    else process.env.ELANOUS_REVIEW_SLOT_ROOT = previous;
  }
});

test('two separate ticks racing on one shared slot launch at most one review', async () => {
  const root = mkdtempSync(join(tmpdir(), 'review-loop-process-race-')); dirs.push(root);
  const moduleRoot = import.meta.dir;
  const script = join(root, 'tick.ts');
  writeFileSync(script, `
    import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
    import { join } from 'node:path';
    import { loadCard } from ${JSON.stringify(join(moduleRoot, '../card.ts'))};
    import { withPolicies } from ${JSON.stringify(join(moduleRoot, '../policy-context.ts'))};
    import { createReviewLoopBody, liveReviewLoopDeps } from ${JSON.stringify(join(moduleRoot, 'review-loop-kind.ts'))};
    const [root, id] = process.argv.slice(2); const pr = 52000 + Number(id);
    const head = String(pr).padStart(8, '0') + 'ab'.repeat(16);
    const stateRoot = join(root, 'state-' + id); const card = loadCard('review-loop');
    const live = liveReviewLoopDeps({stateRoot, card}, {reviewCap: () => 1, resolveRepo: () => ({root:null, slug:null}), spawnReview: () => ({pid: process.pid, unref: () => {}})});
    const deps = {...live, landRows: () => [{at:'2027-01-04T00:00:00Z',pr,head,event:'decision',cls:'review-required'}],
      decide: () => ({pr, primary:'terra', reviewer:null, order:['terra'], fallback:[], blocked:{}, claudeAccount:null, env:{}, slot:0, total:1, fingerprint:'', line:''}),
      judgeRequests: () => [], authorFamilies: () => [], result: () => null};
    const body = createReviewLoopBody({stateRoot, card}, deps);
    await withPolicies(${JSON.stringify(policies)}, async () => {
      const ctx = {now:new Date('2027-01-04T01:00:00Z'),card};
      const obs = await body.observe(ctx); const planned = body.plan(obs,ctx);
      writeFileSync(join(root, 'ready-' + id), JSON.stringify({free:live.freeSlots(), planned}));
      while (!existsSync(join(root, 'go'))) await Bun.sleep(5);
      const results = []; for (const p of planned) results.push(await body.actions[p.action].run(p.target ?? '', {...ctx,obs,by:'test'}));
      writeFileSync(join(root, 'result-' + id), JSON.stringify(results));
      while (!existsSync(join(root, 'done'))) await Bun.sleep(5);
    });
  `);
  const children = ['1', '2'].map(id => spawn(process.execPath, [script, root, id], {
    env: { ...process.env, ELANOUS_REVIEW_SLOT_ROOT: join(root, 'slots') }, stdio: ['ignore', 'ignore', 'pipe'],
  }));
  let errors = ''; for (const child of children) child.stderr!.on('data', chunk => { errors += String(chunk); });
  const waitFor = async (names: string[]) => {
    const deadline = Date.now() + 10_000;
    while (!names.every(name => existsSync(join(root, name)))) {
      if (Date.now() > deadline || children.some(c => c.exitCode !== null)) throw new Error(`children failed or timed out: ${errors}`);
      await Bun.sleep(10);
    }
  };
  try {
    await waitFor(['ready-1', 'ready-2']);
    for (const id of ['1', '2']) {
      const ready = JSON.parse(readFileSync(join(root, `ready-${id}`), 'utf8'));
      expect(ready.free).toBe(1);
      expect(ready.planned.map((p: { action: string }) => p.action)).toEqual(['review']);
    }
    writeFileSync(join(root, 'go'), '');
    await waitFor(['result-1', 'result-2']);
    const results = ['1', '2'].map(id => JSON.parse(readFileSync(join(root, `result-${id}`), 'utf8'))[0]);
    expect(results.filter(r => r.line.includes('pid '))).toHaveLength(1);
    expect(results.filter(r => /slot (cap-full|ledger-busy)/.test(r.line))).toHaveLength(1);
  } finally {
    writeFileSync(join(root, 'done'), '');
    await Promise.all(children.map(child => new Promise<void>(resolve => {
      if (child.exitCode !== null) return resolve();
      child.once('exit', () => resolve());
      setTimeout(() => { child.kill(); resolve(); }, 1000).unref();
    })));
  }
}, 20_000);

test('settling a successful fallback clears only the actual reviewer overload streak', async () => {
  const pr = 43690; // 출처: #43690 · fallback attribution regression.
  const head = headOf(pr);
  const w = world([{ pr, head }]);
  const state = w.state();
  const at = now.toISOString();
  state.runs.push({ pr, head, reviewer: 'claude-acp', token: null, pid: null, startedAt: at, attempt: 1, log: '' }); // 출처: #43690 · first attempt selected Claude.
  state.overload['claude-acp'] = { streak: 2, lastAt: at }; // 출처: #43690 · prior Claude streak at the test policy threshold.
  state.overload.terra = { streak: 2, lastAt: at }; // 출처: #43690 · Terra also has a prior streak.
  writeReviewLoopState(w.home, state);
  const model = reviewerModel('terra', loadReviewMixPolicy());
  w.save(pr, head, 'PASS', { reviewer: 'terra', model, respondedModel: model, fallback: 'Claude dispatch refused' });
  await w.tick();
  const settled = w.state();
  expect(settled.settled[k(pr, head)]?.reviewer).toBe('terra');
  expect(settled.overload['claude-acp']).toEqual(state.overload['claude-acp']);
  expect(settled.overload.terra?.streak).toBe(0); // 출처: #43690 · successful reviewer has no consecutive overloads.
});

describe('review loop death root (REVIEW-LOOP-SLOT-RECLAIM · REVIEW-LOOP-OBSERVE-NO-LOST-UPDATE · 12-09)', () => {
  test('a slot held by a dead pid with a stale heartbeat is reclaimed by freeSlots — the loop never counts it as occupied', () => {
    const root = mkdtempSync(join(tmpdir(), 'review-loop-slot-reclaim-')); dirs.push(root);
    const slots = join(root, 'slots');
    const deps = liveReviewLoopDeps({ stateRoot: join(root, 'state'), card: loadCard('review-loop') }, {
      slotRoot: slots, reviewCap: () => 2, resolveRepo: () => ({ root: null, slug: null }), now: () => now.getTime(),
    });
    const { hostname } = require('node:os') as typeof import('node:os');
    const hold = (n: number, heartbeatAt: number, pid: number) => {
      mkdirSync(join(slots, `${n}.d`), { recursive: true });
      writeFileSync(join(slots, `${n}.d`, 'owner.json'), JSON.stringify({ ledger: 'review-slot-ledger/v1', token: `tok${n}`, pr: String(51300 + n), head: headOf(51300 + n), seat: 'REVIEW-LOOP', engine: 'terra', host: hostname(), pid, acquiredAt: heartbeatAt, heartbeatAt }));
    };
    hold(1, now.getTime() - 5 * 3_600_000, 2_147_483_000); // dead tick pid · 5 h old heartbeat (12-09 09:36 → 14:2x)
    hold(2, now.getTime() - 5 * 3_600_000, 2_147_483_001);
    expect(deps.freeSlots()).toBe(2);
    expect(existsSync(join(slots, '1.d'))).toBe(false); // archived, not deleted
    hold(1, now.getTime() - 60_000, 2_147_483_002); // fresh heartbeat = a live holder on another tick → still occupied
    expect(deps.freeSlots()).toBe(1);
  });

  test('the cap lowered under held slots: stale dirs above today\'s width (3.d–10.d at cap 2) are reclaimed too', () => {
    const root = mkdtempSync(join(tmpdir(), 'review-loop-slot-width-')); dirs.push(root);
    const slots = join(root, 'slots');
    const deps = liveReviewLoopDeps({ stateRoot: join(root, 'state'), card: loadCard('review-loop') }, {
      slotRoot: slots, reviewCap: () => 2, resolveRepo: () => ({ root: null, slug: null }), now: () => now.getTime(),
    });
    const { hostname } = require('node:os') as typeof import('node:os');
    for (let n = 3; n <= 10; n++) {
      mkdirSync(join(slots, `${n}.d`), { recursive: true });
      writeFileSync(join(slots, `${n}.d`, 'owner.json'), JSON.stringify({ ledger: 'review-slot-ledger/v1', token: `w${n}`, pr: String(51350 + n), head: headOf(51350 + n), seat: 'REVIEW-LOOP', engine: 'terra', host: hostname(), pid: 2_147_483_100 + n, acquiredAt: now.getTime() - 5 * 3_600_000, heartbeatAt: now.getTime() - 5 * 3_600_000 }));
    }
    expect(deps.freeSlots()).toBe(2);
    for (let n = 3; n <= 10; n++) expect(existsSync(join(slots, `${n}.d`))).toBe(false);
  });

  test('observe never writes back a stale whole state — a run recorded by another tick during observe survives', async () => {
    const pr = 51400; const head = headOf(pr); const w = world([{ pr, head }], { freeSlots: 0 });
    const other = { pr: 51401, head: headOf(51401), runKey: k(51401, headOf(51401)), reviewer: 'terra' as const, token: 'tother', pid: 4242, startedAt: now.toISOString(), attempt: 1, log: join(w.home, 'runs', 'other.log') };
    const landRows = w.deps.landRows;
    w.deps.landRows = () => { // another tick records its run while this observe is still measuring
      const s = readReviewLoopState(w.home); s.runs.push(other); writeReviewLoopState(w.home, s);
      return landRows();
    };
    await w.tick();
    expect(w.state().runs.map(r => r.pr)).toContain(51401);
  });
});

describe('review loop state lock (REVIEW-LOOP-STATE-LOCK · #44647 review core ①②)', () => {
  test('another writer inside the lock between observe\'s fresh read and write → observe waits · that run survives', async () => {
    const pr = 51500; const head = headOf(pr); const w = world([{ pr, head }], { freeSlots: 0 });
    mkdirSync(w.home, { recursive: true });
    const signal = join(w.home, 'child-in-lock');
    const script = join(w.home, 'writer.ts');
    writeFileSync(script, `
      import { withReviewLoopStateLock, readReviewLoopState, writeReviewLoopState } from ${JSON.stringify(join(import.meta.dir, '../../kit/review-loop/index.ts'))};
      import { writeFileSync } from 'node:fs';
      const home = process.argv[2];
      withReviewLoopStateLock(home, () => {
        const s = readReviewLoopState(home);
        writeFileSync(${JSON.stringify(signal)}, '1');
        Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 4000); // observe arrives here and must wait (the child writes the state it read before observe)
        s.runs.push({ pr: 51501, head: '${headOf(51501)}', runKey: '51501@x', reviewer: 'terra', token: 'tw', pid: 4343, startedAt: new Date().toISOString(), attempt: 1, log: 'w.log' });
        writeReviewLoopState(home, s);
      });
    `);
    const child = Bun.spawn(['bun', script, w.home]);
    const deadline = Date.now() + 20_000;
    while (!existsSync(signal) && Date.now() < deadline) await Bun.sleep(10);
    expect(existsSync(signal)).toBe(true);
    await w.tick();
    await child.exited;
    expect(w.state().runs.map(r => r.pr)).toContain(51501);
    expect(w.state().kpi?.review_waiting).toBe(1); // observe wrote after the child, on a fresh read — neither write lost
  });

  test('two processes × 40 locked read-modify-writes → 80 runs, none lost', async () => {
    const root = mkdtempSync(join(tmpdir(), 'review-loop-lock-race-')); dirs.push(root);
    const home = join(root, 'home'); mkdirSync(home, { recursive: true });
    writeReviewLoopState(home, emptyReviewLoopState());
    const script = join(root, 'w.ts');
    writeFileSync(script, `
      import { withReviewLoopStateLock, readReviewLoopState, writeReviewLoopState } from ${JSON.stringify(join(import.meta.dir, '../../kit/review-loop/index.ts'))};
      const [home, id] = process.argv.slice(2);
      for (let n = 0; n < 40; n++) withReviewLoopStateLock(home, () => {
        const s = readReviewLoopState(home);
        s.runs.push({ pr: Number(id) * 1000 + n, head: 'h', runKey: id + '-' + n, reviewer: 'terra', token: null, pid: null, startedAt: '', attempt: 1, log: '' });
        writeReviewLoopState(home, s);
      }, { waitMs: 60_000 });
    `);
    const kids = ['1', '2'].map(id => Bun.spawn(['bun', script, home, id]));
    await Promise.all(kids.map(k => k.exited));
    expect(readReviewLoopState(home).runs.length).toBe(80);
  }, 120_000);

  test('a retry reset planned on an old failure never wipes a newer failure recorded during observe (compare-and-set)', async () => {
    const pr = 51600; const head = headOf(pr); const key = k(pr, head);
    const w = world([{ pr, head }], { freeSlots: 0 });
    const old = new Date(now.getTime() - 2 * 3_600_000).toISOString(); const newer = new Date(now.getTime() - 60_000).toISOString();
    const s0 = w.state(); s0.retries[key] = 2; s0.retryFailedAt = { [key]: old }; writeReviewLoopState(w.home, s0);
    w.deps.overCap = () => { // runs after the plan classified the reset → another writer records a newer failure
      withReviewLoopStateLock(w.home, () => { const s = readReviewLoopState(w.home); s.retries[key] = 1; (s.retryFailedAt ??= {})[key] = newer; writeReviewLoopState(w.home, s); });
      return null;
    };
    await w.tick();
    expect(w.state().retryFailedAt?.[key]).toBe(newer);
    expect(w.state().retries[key]).toBe(1);
  });

  test('control: with no concurrent change the expired reset applies', async () => {
    const pr = 51601; const head = headOf(pr); const key = k(pr, head);
    const w = world([{ pr, head }], { freeSlots: 0 });
    const s0 = w.state(); s0.retries[key] = 2; s0.retryFailedAt = { [key]: new Date(now.getTime() - 2 * 3_600_000).toISOString() }; writeReviewLoopState(w.home, s0);
    await w.tick();
    expect(w.state().retries[key]).toBeUndefined();
  });

  test('slot-reclaim frees orphan/dead slots when running=0 & free=0 with 58 waiting PRs and exposes organChoices', async () => {
    const slotRoot = mkdtempSync(join(tmpdir(), 'review-slots-reclaim-')); dirs.push(slotRoot);
    const stateRoot = mkdtempSync(join(tmpdir(), 'review-slots-state-')); dirs.push(stateRoot);
    const resultsDir = join(stateRoot, 'results'); mkdirSync(resultsDir, { recursive: true });
    let clockMs = now.getTime();
    const deadPid = 999999;
    // Occupy both cap=2 slots with recent heartbeat (< 15m) held by an orphan REVIEW-LOOP token whose run is absent
    const orphanLedger = new ReviewSlotLedger({
      root: slotRoot, stateRoot, capOverride: () => 2, now: () => clockMs, host: 'sim-host', pid: deadPid, pidAlive: () => false,
    });
    expect(orphanLedger.acquire({ pr: '44001', head: headOf(44001), seat: 'REVIEW-LOOP', engine: 'terra' }).status).toBe('acquired');
    expect(orphanLedger.acquire({ pr: '44002', head: headOf(44002), seat: 'REVIEW-LOOP', engine: 'claude-acp' }).status).toBe('acquired');

    const waits = Array.from({ length: 58 }, (_, i) => ({ pr: 44400 + i, head: headOf(44400 + i) }));
    const live = liveReviewLoopDeps({ stateRoot, card: loadCard('review-loop') }, {
      slotRoot,
      reviewCap: () => 2,
      now: () => clockMs,
    });
    const started: number[] = [];
    const deps: ReviewLoopDeps = {
      ...live,
      authorFamilies: () => ['sim-family'],
      identityKey: () => null,
      sameIdentity: (_pr, a, b) => a === b,
      landQueueP0: () => new Set(),
      overCap: () => null,
      landRows: () => waits.map((w, i) => ({ at: new Date(clockMs - (60 - i) * 60_000).toISOString(), pr: w.pr, head: w.head, event: 'decision', cls: 'review-required' })),
      decide: pr => ({ pr, primary: 'terra', reviewer: 'terra', order: ['terra'], fallback: [], blocked: {}, claudeAccount: null, env: {}, slot: 0, total: 1, fingerprint: '', line: 'terra' }),
      result: () => null,
      start: pr => { started.push(pr); return { ok: true, token: `tok-${pr}`, pid: 8000 + pr }; },
      post: () => null,
    };
    expect(deps.freeSlots()).toBe(0);
    const card = loadCard('review-loop');
    const body = createReviewLoopBody({ stateRoot, card }, deps);
    const mem = fileAgentMemory(stateRoot, card.id, card.supervisor);
    const ports = { memory: mem, post: () => 1, beat: () => {}, llm: null };
    const r1 = await tickAgent(card, body, ports, new Date(clockMs));
    expect(r1.acted).toEqual(['slot-reclaim:review-acp-slots']);
    expect(deps.freeSlots()).toBe(2);
    clockMs += 2 * 60_000;
    const r2 = await tickAgent(card, body, ports, new Date(clockMs));
    expect(r2.acted.filter(a => a.startsWith('review:'))).toHaveLength(2);
    expect(started.length).toBe(2);
  });
});

// REVIEW-POOL-NO-VERDICT (12-13 measured: #45628 — 77 terra runs on one head in 24h · a train ask on the old head never re-keyed).
describe('REVIEW-POOL-NO-VERDICT — the body bounds no-result runs per key and re-keys every wait source', () => {
  test('an empty ACP error spends the same-head budget and counts against the reviewer', async () => {
    const pr = 45893;
    const head = headOf(pr);
    const w = world([{ pr, head }]);
    w.deps.logTail = () => JSON.stringify({
      headCommit: head,
      failureReason: 'acp-stop:error: claude ended the turn with no text (tool calls 0)',
    });
    w.deps.decide = () => ({
      pr, primary: 'claude-acp', reviewer: 'claude-acp', order: ['claude-acp'], fallback: [],
      blocked: {}, claudeAccount: null, env: {}, slot: 0, total: 1, fingerprint: '', line: '',
    });
    for (let tick = 0; tick < 6; tick++) await w.tick(new Date(now.getTime() + tick * 60_000));
    expect(w.started).toEqual([45893, 45893, 45893]);
    expect(w.state().headRuns?.['45893@0000b345abab']?.n).toBe(3);
    const policy = loadReviewMixPolicy();
    expect(liveReviewFailureBlocks(w.stateRoot, policy, now.getTime() + 6 * 60_000)['claude-acp']).toContain('3 failed runs in a row');
    expect(livePrHeadRetrySpent(w.stateRoot, pr, head, policy)).toBeNull();
  });

  test('a train wait re-keys after a stale run settles and adopts the current-head result', async () => {
    const pr = 51405;
    const oldHead = headOf(pr, 'cd');
    const head = headOf(pr, 'ef');
    const w = world([]);
    w.deps.trainRequests = () => [{ pr, head: oldHead, since: now.toISOString(), trainAskedAt: now.toISOString() }];
    await w.tick();
    w.deps.logTail = () => JSON.stringify({ headCommit: head });
    w.save(pr, head, 'warn');
    await w.tick();
    // The stale run read nothing. Its key is shared by equal diffs, so a charge would hold the head the PR has now.
    expect(w.state().headRuns?.['51405@0000c8cdcdcd']).toBeUndefined();
    expect((await w.tick()).planned).toEqual(['settle:51405@0000c8cdefef']);
    expect(w.started).toEqual([51405]);
  });

  test('three failed runs of one key → that key is held with one incident on every start path · another PR still dispatches', async () => {
    const pr = 51401; const head = headOf(pr); const other = 51402;
    const w = world([{ pr, head }]);
    const incidents: string[] = [];
    for (let i = 0; i < 6; i++) await w.tick(); // dead pid · no result · empty log = «failed» each settle
    expect(w.started).toEqual([pr, pr, pr]);
    expect(w.state().headRuns?.[k(pr, head)]?.n).toBe(3);
    for (let i = 0; i < 3; i++) {
      const { obs, planned } = await w.tick();
      incidents.push(...(obs.incidents ?? []).map(x => JSON.stringify(x)));
      expect(planned.filter(p => p.startsWith('review:'))).toEqual([]);
      // the organ fallback (the brain's closed choice table) does not offer the capped key either
      const organ = ((obs as unknown as { elan?: { organChoices?: Array<{ action: string; target?: string }> } }).elan?.organChoices ?? []);
      expect(organ.filter(c => c.action === 'review' && c.target === k(pr, head))).toEqual([]);
      expect(obs.facts.some(line => line.includes(`#${pr}`) && line.includes('같은 head 결과 없는 실행 3회'))).toBe(true);
    }
    expect(w.started).toEqual([pr, pr, pr]);
    expect(incidents.length).toBe(1); // one L0 incident for the key, not one per tick
    expect(incidents[0]).toContain(k(pr, head));
    // a new key (another PR) is not held by this one
    const w2 = world([{ pr, head }, { pr: other, head: headOf(other) }]);
    const s = w2.state(); s.headRuns = { [k(pr, head)]: { n: 3, at: now.toISOString() } }; writeReviewLoopState(w2.home, s);
    await w2.tick();
    expect(w2.started).toEqual([other]);
  });

  test('POST-LAND-FAIL-OPENS-REPAIR: the repair pass runs on a tick with nothing to review, and its failure stops no review', async () => {
    const pr = 51405; let asked = 0;
    const empty = world([]); empty.deps.repairLanded = () => { asked++; };
    await empty.tick(); expect(asked).toBe(1);
    const w = world([{ pr, head: headOf(pr) }]); w.deps.repairLanded = () => { throw new Error('no board'); };
    await w.tick(); expect(w.started).toEqual([pr]);
  });

  test('the start re-reads the cap: a key charged to the cap after the plan (another writer) is not started', async () => {
    const pr = 51404; const head = headOf(pr);
    const w = world([{ pr, head }]);
    const s0 = w.state(); s0.headRuns = { [k(pr, head)]: { n: 2, at: now.toISOString() } }; writeReviewLoopState(w.home, s0);
    await withPolicies(policies, async () => {
      const ctx = { now, card: w.card } as unknown as BodyCtx;
      const obs = await w.body.observe(ctx) as Observation;
      const planned = w.body.plan(obs, ctx);
      expect(planned.map(p => `${p.action}:${p.target}`)).toEqual([`review:${k(pr, head)}`]);
      withReviewLoopStateLock(w.home, () => { const s1 = readReviewLoopState(w.home); s1.headRuns = { [k(pr, head)]: { n: 3, at: now.toISOString() } }; writeReviewLoopState(w.home, s1); });
      const r = await w.body.actions.review!.run(k(pr, head), { ...ctx, obs, by: 'test' });
      expect(r.line).toContain('같은 head 결과 없는 실행 상한');
    });
    expect(w.started).toEqual([]);
  });

  for (const source of ['land', 'train', 'judge'] as const) test(`a ${source} wait on the old head is keyed by the PR's current head (its saved result settles it · no start)`, async () => {
    const pr = 51403; const oldHead = headOf(pr, 'cd'); const newHead = headOf(pr, 'ef');
    const w = world(source === 'land' ? [{ pr, head: oldHead }] : []);
    const wait = { pr, head: oldHead, since: now.toISOString(), trainAskedAt: now.toISOString() };
    if (source === 'train') w.deps.trainRequests = () => [wait];
    if (source === 'judge') w.deps.judgeRequests = () => [{ pr, head: oldHead, since: now.toISOString() }];
    const s = w.state(); s.headNow = { [String(pr)]: { old: oldHead, now: newHead, at: now.toISOString() } }; writeReviewLoopState(w.home, s);
    w.save(pr, newHead, 'warn');
    const { planned } = await w.tick();
    expect(w.started).toEqual([]);
    expect(planned).toContain(`settle:${k(pr, newHead)}`);
  });

  test('a P0 GREEN wait ends with its head: nothing is planned on the pushed head, which has no receipt of its own', async () => {
    const pr = 51404; const oldHead = headOf(pr, 'cd'); const newHead = headOf(pr, 'ef');
    const w = world([]);
    w.deps.p0GreenWaits = () => [{ pr, head: oldHead, since: now.toISOString() }];
    const s = w.state(); s.headNow = { [String(pr)]: { old: oldHead, now: newHead, at: now.toISOString() } }; writeReviewLoopState(w.home, s);
    w.save(pr, newHead, 'warn');
    const { planned } = await w.tick();
    expect([w.started, planned]).toEqual([[], []]);
  });
});

// REVIEW-LOOP-CANDIDATES-MATCH-TRAIN-HOLD (12-15 02:20 KST: 13 train-held heads whose PR-own diff carried an older settled FAIL were
// skipped by the loop · the train never carries a classified review across heads, so its ask needs this exact head on the record).
describe('a train ask on a head whose equal-identity older head is settled', () => {
  const pr = 52010; const oldHead = headOf(pr, 'cd'); const head = headOf(pr, 'ef');
  const id = 'f'.repeat(64); const key = `${pr}@id:${id}`;
  const setup = () => {
    const w = world([]);
    w.deps.identityKey = () => id;
    w.deps.sameIdentity = () => true;
    w.deps.trainRequests = () => [{ pr, head, since: now.toISOString(), trainAskedAt: now.toISOString() }];
    const s = w.state();
    s.settled[key] = { at: now.toISOString(), pr, head: oldHead, reviewer: 'terra', verdict: 'fail', disposition: 'author-card', must: ['core finding'], edge: [], rejected: [] };
    writeReviewLoopState(w.home, s);
    return w;
  };

  test('is reviewed on the asked head (was: skipped as «already settled» · 0 candidates)', async () => {
    const w = setup();
    const { planned, obs } = await w.tick();
    expect(planned).toEqual([`review:${key}`]);
    expect(w.started).toEqual([pr]);
    expect(w.state().runs.map(r => r.head)).toEqual([head]);
    expect(obs.kpi).toBe(0);
  });

  test('a saved result of the asked head settles it under the same key (not «이미 정리됨») · the next tick plans nothing', async () => {
    const w = setup();
    w.save(pr, head, 'fail');
    const first = await w.tick();
    expect(first.planned).toEqual([`settle:${key}`]);
    expect(first.lines.some(l => l.includes('이미 정리됨'))).toBe(false);
    expect(w.state().settled[key]?.head).toBe(head);
    const second = await w.tick();
    expect(second.planned).toEqual([]);
    expect(w.started).toEqual([]);
  });

  test('without a train ask the identity carry still answers it (one review per PR-own diff)', async () => {
    const w = setup();
    w.deps.trainRequests = () => [];
    w.deps.landRows = () => [{ at: now.toISOString(), pr, head, event: 'decision', cls: 'review-required' }];
    const { planned } = await w.tick();
    expect(planned).toEqual([]);
    expect(w.started).toEqual([]);
  });

  test('a round-cap hold holds only its PR and does not expire by itself; the failure signal stays', () => {
    const policy: ReviewLoopPolicy = { overloadStreakMax: 2, overloadCoolMin: 30, noResultMin: 15, retryMax: 1, retryExpireMin: 10, sameHeadRunMax: 2, reviewWaitingMax: 0, trainRequestMaxAgeMin: 720 };
    const failed = { pr: 191, head: '191-head-ineffective-kpi' };
    const other = { pr: 192, head: '192-head-continues' };
    const failedKey = runKey(failed.pr, failed.head);
    const at = new Date('2026-12-29T22:00:00Z');
    const state = emptyReviewLoopState();
    state.incidents.push(failedKey);
    state.capHeld = { [failedKey]: { ...failed, at: at.toISOString(), why: 'ineffective KPI' } };
    const waits = [{ ...failed, since: at.toISOString() }, { ...other, since: at.toISOString() }];
    const decide = (pr: number) => ({ reviewer: 'terra' as const, line: `#${pr} reviewer` });
    const before = planReviewTick({ now: new Date('2026-12-29T22:05:00Z'), state, waits, runStates: new Map(), hasResult: () => false, free: 2, decide, policy });
    expect(before.steps.filter(step => step.action === 'review').map(step => step.pr)).toEqual([192]);
    expect(before.steps.some(step => step.action === 'over-cap-note' && step.pr === 191)).toBe(true);
    expect(state.incidents).toContain(failedKey);
    const after = planReviewTick({ now: new Date('2026-12-29T22:11:00Z'), state, waits, runStates: new Map(), hasResult: () => false, free: 2, decide, policy });
    // REVIEW-BUDGET-STOPS-ONE-PR: the cap does not expire with retry_expire_min — only a new PR-own diff or a ruling moves it.
    expect(after.steps.filter(step => step.action === 'review').map(step => step.pr)).toEqual([192]);
    expect(state.capHeld?.[failedKey]).toBeDefined();
    expect(state.incidents).toContain(failedKey);
  });
});
