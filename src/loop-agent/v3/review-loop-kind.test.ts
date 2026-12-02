// REVIEW-LOOP-CLEAR-STALE — the review loop's settle also clears same-head results no run of this loop owns (a scale-out capsule ·
// a hand's `eln self review` · a run lost across a restart) and that carry no settle record. Synthetic doors · literal expectations
// (OPS-RULES 11) · the REAL result reader / triage writer over a temp review-results dir · LLM 0 · no network.
import { afterEach, describe, expect, test } from 'bun:test';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { loadCard } from '../card.js';
import { agentHome } from '../memory.js';
import { withPolicies } from '../policy-context.js';
import type { AgentBody, BodyCtx, Observation } from '../runtime.js';
import { createReviewLoopBody, readReviewResultView, triagePath, writeTriageFile, type ReviewLoopDeps } from './review-loop-kind.js';
import { emptyReviewLoopState, readReviewLoopState, writeReviewLoopState } from '../../kit/review-loop/index.js';
import { loadReviewMixPolicy, reviewerModel, type ReviewDecision } from '../../kit/review-mix/index.js';

const policies = { overload_streak_max: 2, overload_cool_min: 30, no_result_min: 15, retry_max: 1, review_waiting_max: 0 };
const now = new Date('2027-01-04T01:00:00Z');
const headOf = (pr: number, gen = 'ab') => `${pr.toString(16).padStart(8, '0')}${gen.repeat(16)}`;
const k = (pr: number, head: string) => `${pr}@${head.slice(0, 12)}`;
const dirs: string[] = [];
afterEach(() => { for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true }); });

function world(waits: Array<{ pr: number; head: string }>, o: { throwFor?: number } = {}) {
  const root = mkdtempSync(join(tmpdir(), 'review-loop-clear-stale-')); dirs.push(root);
  const stateRoot = join(root, 'state'); const results = join(root, 'review-results'); mkdirSync(results, { recursive: true });
  const rows = waits.map((w, i) => ({ at: new Date(now.getTime() - (10 - i) * 60_000).toISOString(), pr: w.pr, head: w.head, event: 'decision', cls: 'review-required' }));
  const started: number[] = []; const triaged: string[] = [];
  const dec = (pr: number): ReviewDecision => ({ pr, primary: 'terra', reviewer: null, order: ['terra'], fallback: [], blocked: {}, claudeAccount: null, env: {}, slot: 0, total: 1, fingerprint: '', line: '' });
  const deps: ReviewLoopDeps = {
    landRows: () => rows,
    decide: dec,
    freeSlots: () => 4,
    result: (pr, head) => { if (pr === o.throwFor) throw new Error('corrupt review result (synthetic)'); return readReviewResultView(results, pr, head); },
    alive: () => false,
    logTail: () => '',
    start: pr => { started.push(pr); return { ok: true, token: `t${pr}`, pid: 7000 + started.length }; },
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
  const tick = () => withPolicies(policies, async () => {
    const ctx = { now, card } as unknown as BodyCtx;
    const obs = await body.observe(ctx) as Observation;
    const planned = body.plan(obs, ctx);
    const lines: string[] = [];
    for (const p of planned) lines.push((await body.actions[p.action]!.run(p.target ?? '', { ...ctx, obs, by: 'test' })).line);
    return { obs, planned: planned.map(p => `${p.action}:${p.target}`), lines };
  });
  return { tick, save, results, home, started, triaged, state: () => readReviewLoopState(home) };
}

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
    // a garbled JSON file is «no result» to the real reader (re-review the head), never a crash
    const g = 51043; const hg = headOf(g);
    const w2 = world([{ pr: g, head: hg }]);
    writeFileSync(join(w2.results, `pr-${g}-${hg.slice(0, 12)}.json`), '{"reviewed": tru');
    expect((await w2.tick()).planned).toEqual([`review:${k(g, hg)}`]);
  });
});
