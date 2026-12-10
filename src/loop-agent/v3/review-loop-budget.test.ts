// LOOP-TICK-BUDGET-INCREMENTAL — the review loop's observe on the tick budget: identity facts are measured (git doors) only for
// waits whose heads changed, inside the budget · an unchanged tick measures nothing · a wait not measured yet is deferred (KPI
// counts it · no review planned on a guessed key). Synthetic doors · temp dirs · LLM 0 · git 0 · network 0.
import { afterEach, describe, expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { loadCard } from '../card.js';
import { agentHome } from '../memory.js';
import { withPolicies } from '../policy-context.js';
import type { AgentBody, BodyCtx, Observation } from '../runtime.js';
import { createReviewLoopBody, readReviewResultView, type ReviewLoopDeps } from './review-loop-kind.js';
import { readTickProgress } from '../../kit/loop-tick-budget/index.js';
import type { ReviewDecision } from '../../kit/review-mix/index.js';

const policies = loadCard('review-loop').policies;
const now = new Date('2027-01-04T01:00:00Z');
const headOf = (pr: number, gen = 'ab') => `${pr.toString(16).padStart(8, '0')}${gen.repeat(16)}`;
const dirs: string[] = [];
const prevPolicy = process.env.ELANOUS_LOOP_TICK_BUDGET_POLICY;
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
  if (prevPolicy === undefined) delete process.env.ELANOUS_LOOP_TICK_BUDGET_POLICY; else process.env.ELANOUS_LOOP_TICK_BUDGET_POLICY = prevPolicy;
});

function world(n: number, o: { budgetSec: number; costMs?: number }) {
  const root = mkdtempSync(join(tmpdir(), 'review-loop-budget-')); dirs.push(root);
  const policyFile = join(root, 'loop-tick-budget.yaml');
  writeFileSync(policyFile, `defaults: { budget_sec: ${o.budgetSec}, heartbeat_stale_sec: 300, back_pressure_after_ticks: 2 }\n`);
  process.env.ELANOUS_LOOP_TICK_BUDGET_POLICY = policyFile;
  const stateRoot = join(root, 'state'); const results = join(root, 'review-results'); mkdirSync(results, { recursive: true });
  const waits = Array.from({ length: n }, (_, i) => ({ pr: 52000 + i, head: headOf(52000 + i) }));
  const rows = waits.map((w, i) => ({ at: new Date(now.getTime() - (n - i) * 60_000).toISOString(), pr: w.pr, head: w.head, event: 'decision', cls: 'review-required' }));
  const calls = { key: 0 }; const started: number[] = []; const posts: string[] = [];
  const spin = () => { const t = Date.now(); while (Date.now() - t < (o.costMs ?? 0)) { /* a slow git read */ } };
  const dec = (pr: number): ReviewDecision => ({ pr, primary: 'terra', reviewer: null, order: ['terra'], fallback: [], blocked: {}, claudeAccount: null, env: {}, slot: 0, total: 1, fingerprint: '', line: '' });
  const deps: ReviewLoopDeps = {
    identityKey: (_pr, head) => { calls.key += 1; spin(); return `id-${head.slice(0, 12)}`; },
    sameIdentity: (_pr, a, b) => a === b,
    landRows: () => rows, decide: dec, freeSlots: () => 0,
    result: (pr, head) => readReviewResultView(results, pr, head),
    alive: () => false, logTail: () => '',
    start: pr => { started.push(pr); return { ok: true, token: `t${pr}`, pid: 7000 + started.length }; },
    release: () => {}, heartbeat: () => {}, stop: () => true, writeTriage: () => true,
    post: (_k, to, body) => { posts.push(`${to}:${body}`); return null; },
  };
  const card = loadCard('review-loop');
  const home = agentHome(stateRoot, 'review-loop');
  const body: AgentBody = createReviewLoopBody({ stateRoot, card }, deps);
  const tick = () => withPolicies(policies, async () => {
    const ctx = { now, card } as unknown as BodyCtx;
    return await body.observe(ctx) as Observation;
  });
  return { tick, calls, home, posts, waits };
}

describe('review loop on the tick budget (LOOP-TICK-BUDGET-INCREMENTAL)', () => {
  test('an unchanged tick measures nothing — identity comes from the memo (zero git on the second tick)', async () => {
    const w = world(30, { budgetSec: 120 });
    const first = await w.tick();
    expect(w.calls.key).toBe(30);
    expect(first.facts.some(f => f.includes('변경 30/30') && f.includes('미측정 이월 0'))).toBe(true);
    const second = await w.tick();
    expect(w.calls.key).toBe(30); // nothing re-measured
    expect(second.facts.some(f => f.includes('변경 0/30'))).toBe(true);
    expect(second.kpi).toBe(first.kpi);
  });

  test('a budget smaller than the dirty set: measured waits are planned · the rest are deferred, counted, and carried over', async () => {
    const w = world(12, { budgetSec: 1, costMs: 400 });
    const t1 = await w.tick();
    const measured1 = w.calls.key;
    expect(measured1).toBeGreaterThan(0);
    expect(measured1).toBeLessThan(12);
    expect(t1.kpi).toBe(12); // free 0 → every wait waits, measured or deferred — none vanishes from the KPI
    expect(t1.facts.some(f => f.includes(`미측정 이월 ${12 - measured1}`))).toBe(true);
    const p = readTickProgress(join(w.home, 'tick-progress.json'))!;
    expect(Date.now() - Date.parse(p.heartbeatAt)).toBeLessThan(5_000); // liveness = the last finished wait
    const t2 = await w.tick();
    expect(w.calls.key - measured1).toBeGreaterThan(0); // the next tick continues where the first stopped (no re-measure from the top)
    expect(w.calls.key).toBeLessThanOrEqual(12);
    expect(t2.kpi).toBe(12);
  });

  test('REVIEW-DEFER-MEMO-EXPIRY: an unchanged wait whose memo facts expired is measured again — never deferred forever', async () => {
    const w = world(10, { budgetSec: 120 });
    await w.tick();
    expect(w.calls.key).toBe(10);
    // the memo facts expire (TTL) while nothing about the waits changed (live 12-10: memo held 3 keys · 10 waits deferred since 12-07)
    const memoFile = join(w.home, 'identity-memo.json');
    const memo = JSON.parse(readFileSync(memoFile, 'utf8')) as { key: Record<string, { v: string | null; at: number }> };
    for (const k of Object.keys(memo.key)) memo.key[k]!.at = 0;
    writeFileSync(memoFile, JSON.stringify(memo));
    const t2 = await w.tick();
    expect(w.calls.key).toBe(20); // re-measured once
    expect(t2.facts.some(f => f.includes('미측정 이월 0'))).toBe(true);
    const t3 = await w.tick();
    expect(w.calls.key).toBe(20); // memo fresh again — no git
    expect(t3.facts.some(f => f.includes('미측정 이월 0'))).toBe(true);
  });
});
