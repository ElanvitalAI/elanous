import { deepStrictEqual, ok } from 'node:assert/strict';
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { parse } from 'yaml';
import { liveReviewSwapPorts, reviewerSwapLever } from '../../../kit/elan-organ/rx-levers-bodies.js';
import { emptyReviewLoopState, overloadedNow, readReviewLoopState, reviewLoopPolicy, runState, writeReviewLoopState } from '../../../kit/review-loop/index.js';
import { fileReviewLedgerStore, loadReviewStagePolicy, recordReviewResult, requestReview } from '../../../kit/stage-ledger/review.js';
import { liveReviewQueuedRefire } from '../../../kit/stage-capacity/levers.js';
import { loadReviewMixPolicy } from '../../../kit/review-mix/index.js';
import { liveReviewDecision } from '../../../kit/review-mix/live.js';
import { loadCard } from '../../../loop-agent/card.js';
import { fileAgentMemory } from '../../../loop-agent/memory.js';
import { supervisorTick } from '../../../loop-agent/v3/supervisor.js';
import { createReviewLoopBody, type ReviewLoopDeps } from '../../../loop-agent/v3/review-loop-kind.js';
import type { SimWorldScenario } from '../types.js';
import { runSelfReviewCliCommand } from '../../../agent-substrate/self-review-cli.js';
import { harness, OPTS, HEAD_NORMAL } from '../../../agent-substrate/self-review-cli-test-fixture.js';
import { REVIEW_CAP_R5_LIMIT } from '../../../agent-substrate/review-cap-policy.js';

const NOW = Date.parse('2026-12-22T07:50:31.299Z'), MIN = 60_000, HEAD = 'a'.repeat(40);
type Run = { reviewer: string; min: number; end: 'done' | 'refused' | 'failed' | 'overload' };

/** 출처: 12-22 16:50 KST — five runs were refused because their PR's head had moved. The lever read their run counts as terra ×9 · gemini ×3
 *  failures and took both out while they answered every other review. No review started until the cool-down ended; seven waiver cards went out. */
/** The outside readings only: two reviewers with work, both signed in. The live decision and the live levers do the rest. */
export const reviewFacts = (now: number, claudeAccount: string | null = 'sim') => ({
  now, allocation: { mix: { ...loadReviewMixPolicy().mix, terra: 1, 'claude-acp': 1, 'gemini-acp': 0, 'agy-claude': 0, grok: 0 }, claudeAccount, claudeHome: null },
  grokQuota: { timestamp: () => now, cached: () => 'unknown' as const, accountCapPercent: () => 100,
    rows: () => ['claude', 'codex'].map(provider => ({ provider, account: 'sim', status: 'ok', usedPercent: 10 })) },
  codexLevel: () => 'L0' as const, geminiBlocked: () => null, grokUsable: () => false, failing: () => ({}),
});

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'REVIEWER-SWAP-BLAMES-ITS-OWN-FAILURES', title: 'A lever takes a reviewer out only for its own overload answers, never the last working one, and a swap that stops every start ends itself',
  async run(ctx) {
    const [a, b] = ['terra', 'claude-acp'] as const, facts = (claudeAccount: string | null = 'sim') => reviewFacts(NOW, claudeAccount);
    const world = (name: string, runs: readonly Run[], outside = facts()) => {
      const root = join(ctx.universeRoot, name), home = join(root, 'loop-agents', 'review-loop'); rmSync(root, { recursive: true, force: true }); mkdirSync(home, { recursive: true });
      const io = { store: fileReviewLedgerStore(root), policy: loadReviewStagePolicy().policy! }, state = emptyReviewLoopState();
      for (const [i, run] of runs.entries()) {
        const at = new Date(NOW - run.min * MIN), pr = 49000 + i;
        ok(requestReview(io, { pr, head: HEAD, actor: 'REVIEW-LOOP', via: 'review-loop' }, at).ok);
        ok(recordReviewResult(io, { pr, head: HEAD, actor: 'REVIEW-LOOP', via: 'review-loop', reviewer: run.reviewer, reviewed: run.end === 'done', verdict: run.end === 'done' ? 'warn' : null,
          ...(run.end === 'refused' ? { refused: 'reviewer-mix-head-changed' } : {}), ...(run.end === 'overload' ? { overload: true } : {}),
          failed: run.end === 'failed' || run.end === 'overload', failureReason: run.end === 'done' ? null : run.end === 'refused' ? 'reviewer-mix-head-changed' : 'the reviewer gave no answer' }, at).ok);
        (state.picks as { at: string; pr: number; reviewer: string }[]).push({ at: at.toISOString(), pr, reviewer: run.reviewer });
        if (run.end !== 'done') (state.headRuns ??= {})[`${pr}@${HEAD}`] = { n: 3, at: at.toISOString() };
      }
      ok(writeReviewLoopState(home, state));
      const pull = reviewerSwapLever(liveReviewSwapPorts(root, outside))({} as never, new Date(NOW));
      const out = Object.keys(readReviewLoopState(home).overload).sort();
      return { root, home, pull, out };
    };
    // Each row owns its input and exact outcome. The clock and child process are external;
    // the mix, exclusion, scheduling and start record are the shipped decisions.
    const own: Run[] = [{ reviewer: b, min: 90, end: 'done' }, { reviewer: a, min: 30, end: 'failed' }, { reviewer: a, min: 20, end: 'refused' }];
    const overloaded: Run[] = [{ reviewer: b, min: 90, end: 'done' }, { reviewer: a, min: 30, end: 'overload' }, { reviewer: a, min: 20, end: 'overload' }];
    const last = (name: string) => {
      const w = world(name, [{ reviewer: a, min: 100, end: 'done' }, ...overloaded], facts(null));
      return { excluded: w.out, answering: [a].filter(r => !w.out.includes(r)).length };
    };
    const selection = async (name: string, started: boolean) => {
      const w = world(name, overloaded);
      const card = loadCard('review-loop');
      const memory = fileAgentMemory(w.root, card.id, card.supervisor);
      const picked: string[] = [];
      let pr = 50000;
      const decision = (n: number) => liveReviewDecision(n, { ...facts(), stateRoot: w.root });
      while (pr < 51000 && (decision(pr).order[0] !== a || !decision(pr).order.includes(b))) pr++;
      if (pr === 51000) throw new Error('no real mix slot for terra and claude-acp');
      let current = pr;
      const deps: ReviewLoopDeps = {
        landRows: () => [{ at: new Date(NOW - MIN).toISOString(), pr: current, head: HEAD, event: 'decision', cls: 'review-required' }],
        landQueueP0: () => new Set(), decide: decision, freeSlots: () => 8,
        result: () => null, alive: () => true, logTail: () => '',
        start: (_pr, _head, reviewer) => { picked.push(reviewer); return { ok: true, token: `sim-${current}`, pid: current }; },
        release: () => {}, heartbeat: () => {}, stop: () => true, writeTriage: () => true, post: () => null,
      };
      const body = createReviewLoopBody({ stateRoot: w.root, card }, deps);
      const tick = (min: number) => supervisorTick(card, body, { memory, post: () => null, beat: () => {}, speak: () => {}, llm: null }, new Date(NOW + min * MIN), w.root);
      if (started) { await tick(3); current = pr + 1; while (current < 52000 && decision(current).order[0] !== a) current++; }
      await tick(10);
      return picked;
    };
    // Review routes name terra/codex/openai, claude/anthropic, gemini/google/agy and grok/xai;
    // adapters also print provider, model, LLM API or a named API error.
    const classify = (logTail: string) => runState({ pr: 1, head: HEAD, reviewer: a, token: null, pid: null, startedAt: new Date(NOW).toISOString(), attempt: 1, log: '' },
      { alive: false, result: null, logTail, now: new Date(NOW), policy: reviewLoopPolicy(name => ({ overload_streak_max: 2, overload_cool_min: 30, no_result_min: 15, retry_max: 1, retry_expire_min: 60, same_head_run_max: 3, review_waiting_max: 0, train_request_max_age_min: 720 } as Record<string, number>)[name] ?? 1) });
    // One message of our own tool over three lines: the limit on the last line still belongs to GitHub.
    const github = (name: string) => world(name, [{ reviewer: b, min: 90, end: 'done' }, ...[30, 20, 10].map(min => ({ reviewer: a, min, end: classify('GitHub API error\nrequest failed\nrate limit exceeded') === 'overload' ? 'overload' as const : 'failed' as const }))]).out;
    const unnamed = (name: string) => world(name, [{ reviewer: b, min: 90, end: 'done' }, ...[30, 20, 10].map(min => ({ reviewer: a, min, end: classify('rate limit exceeded') === 'overload' ? 'overload' as const : 'failed' as const }))]).out;
    const ordinary = async (name: string, streaks: Record<string, { streak: number; lastAt: string }>, quota = false) => {
      const w = world(name, []);
      const state = readReviewLoopState(w.home); state.overload = streaks; ok(writeReviewLoopState(w.home, state));
      const outside = facts();
      const signals = quota ? { ...outside, codexLevel: () => 'L3' as const } : outside;
      const decision = liveReviewDecision(50001, { ...signals, stateRoot: w.root });
      const out = overloadedNow(state, reviewLoopPolicy(name => ({ overload_streak_max: 2, overload_cool_min: 30 } as Record<string, number>)[name] ?? 1), new Date(NOW), decision);
      const card = loadCard('review-loop'), picked: string[] = [];
      const deps: ReviewLoopDeps = {
        landRows: () => [{ at: new Date(NOW - MIN).toISOString(), pr: 50001, head: HEAD, event: 'decision', cls: 'review-required' }],
        landQueueP0: () => new Set(), decide: n => liveReviewDecision(n, { ...signals, stateRoot: w.root }), freeSlots: () => 8,
        result: () => null, alive: () => true, logTail: () => '',
        start: (_pr, _head, reviewer) => { picked.push(reviewer); return { ok: true, token: 'sim', pid: 50001 }; },
        release: () => {}, heartbeat: () => {}, stop: () => true, writeTriage: () => true, post: () => null,
      };
      await supervisorTick(card, createReviewLoopBody({ stateRoot: w.root, card }, deps), { memory: fileAgentMemory(w.root, card.id, card.supervisor), post: () => null, beat: () => {}, speak: () => {}, llm: null }, new Date(NOW), w.root);
      return { picked: picked[0] ?? null, out: [...out].sort(), quotaBlocked: quota ? Boolean(decision.blocked[a]) : null };
    };
    const sameHead = async (name: string, failure: 'overload' | 'failed') => {
      const w = world(name, []), card = loadCard('review-loop');
      const memory = fileAgentMemory(w.root, card.id, card.supervisor);
      const starts: Array<{ reviewer: string; at: number }> = [];
      let now = NOW, recovered = false, recoveryStart = Infinity;
      const state = readReviewLoopState(w.home);
      state.overload = { [a]: { streak: card.policies!.overload_streak_max!, lastAt: new Date(NOW - (card.policies!.overload_trial_min! + 1) * MIN).toISOString() }, [b]: { streak: card.policies!.overload_streak_max!, lastAt: new Date(NOW - card.policies!.overload_trial_min! * MIN).toISOString() } };
      ok(writeReviewLoopState(w.home, state));
      const deps: ReviewLoopDeps = {
        landRows: () => [{ at: new Date(NOW - MIN).toISOString(), pr: 50001, head: HEAD, event: 'decision', cls: 'review-required' }],
        landQueueP0: () => new Set(), decide: n => liveReviewDecision(n, { ...reviewFacts(now), stateRoot: w.root }), freeSlots: () => 8,
        result: () => recovered && starts.length > recoveryStart ? { verdict: 'pass', reviewer: starts.at(-1)!.reviewer, security: [], mustFix: [], shouldFix: [] } : null, alive: () => false, logTail: () => failure === 'overload' ? 'provider overloaded' : 'our process failed',
        start: (_pr, _head, reviewer) => { starts.push({ reviewer, at: now }); return { ok: true, token: `sim-${starts.length}`, pid: starts.length }; },
        release: () => {}, heartbeat: () => {}, stop: () => true, writeTriage: () => true, post: () => null,
      };
      const body = createReviewLoopBody({ stateRoot: w.root, card }, deps);
      const tick = async (at: number) => { now = at; await supervisorTick(card, body, { memory, post: () => null, beat: () => {}, speak: () => {}, llm: null }, new Date(now), w.root); };
      const wait = failure === 'overload' ? card.policies!.overload_trial_min! * MIN + 1 : card.policies!.cooldown_min! * MIN;
      const limit = card.policies!.same_head_run_max!;
      await tick(NOW);
      const immediate = starts.length;
      await tick(NOW + 1);
      await tick(NOW + 2);
      const beforeWait = starts.length;
      for (let i = 1; i <= limit + 2; i++) { await tick(NOW + i * wait); await tick(NOW + i * wait + 1); }
      const beforeRecovery = starts.length;
      recovered = true; recoveryStart = starts.length;
      await tick(NOW + (limit + 3) * wait);
      await tick(NOW + (limit + 4) * wait);
      const afterRecovery = starts.length;
      await tick(NOW + (limit + 4) * wait + 1);
      await tick(NOW + (limit + 5) * wait);
      return { immediate, beforeWait, beforeRecovery, afterRecovery, afterVerdict: starts.length, verdict: Object.values(readReviewLoopState(w.home).settled).map(x => x.verdict), headRuns: Object.values(readReviewLoopState(w.home).headRuns ?? {}).map(x => x.n), starts: starts.map(x => x.reviewer) };
    };
    const twenty = async (name: string, slow: boolean) => {
      const w = world(name, []), card = loadCard('review-loop');
      const memory = fileAgentMemory(w.root, card.id, card.supervisor);
      const state = readReviewLoopState(w.home);
      state.overload = { [a]: { streak: card.policies!.overload_streak_max!, lastAt: new Date(NOW).toISOString() }, [b]: { streak: card.policies!.overload_streak_max!, lastAt: new Date(NOW).toISOString() } };
      ok(writeReviewLoopState(w.home, state));
      let now = NOW, recovered = false, peak = 0, waitingLines = 0;
      const starts: { pr: number; reviewer: string; at: number; pid: number }[] = [];
      const deps: ReviewLoopDeps = {
        landRows: () => Array.from({ length: 20 }, (_, i) => ({ at: new Date(NOW - MIN).toISOString(), pr: 51000 + i, head: HEAD, event: 'decision', cls: 'review-required' })),
        landQueueP0: () => new Set(), decide: n => liveReviewDecision(n, { ...reviewFacts(now), stateRoot: w.root }), freeSlots: () => 8,
        result: pr => recovered && starts.some(x => x.pr === pr) ? { verdict: 'pass', reviewer: starts.filter(x => x.pr === pr).at(-1)!.reviewer, security: [], mustFix: [], shouldFix: [] } : null,
        alive: pid => { const start = starts.find(x => x.pid === pid)!; return !recovered && (slow || now <= start.at); },
        logTail: () => 'provider overloaded',
        start: (pr, _head, reviewer) => { const pid = starts.length + 1; starts.push({ pr, reviewer, at: now, pid }); return { ok: true, token: `trial-${pid}`, pid }; },
        release: () => {}, heartbeat: () => {}, stop: () => true, writeTriage: () => true, post: () => null,
      };
      const body = createReviewLoopBody({ stateRoot: w.root, card }, deps);
      const observe = body.observe.bind(body);
      body.observe = async ctx => {
        const obs = await observe(ctx);
        if (now === NOW) waitingLines = obs.subjects.filter(subject => subject.kind === 'hold' && subject.summary.includes('all reviewers overloaded; trial cooling down')).length;
        return obs;
      };
      const tick = async (minute: number) => { now = NOW + minute * MIN; await supervisorTick(card, body, { memory, post: () => null, beat: () => {}, speak: () => {}, llm: null }, new Date(now), w.root); peak = Math.max(peak, readReviewLoopState(w.home).runs.length); };
      for (let minute = 0; minute < 60; minute++) await tick(minute);
      const hourStarts = starts.length, hourPeak = peak;
      if (!slow) { recovered = true; for (let minute = 60; minute < 70; minute++) await tick(minute); }
      return { startsBeforeQuietEnd: starts.filter(x => x.at < NOW + card.policies!.overload_cool_min! * MIN).length, hourStarts, hourPeak, distinctAfterRecovery: new Set(starts.map(x => x.pr)).size, waitingLines: slow ? null : waitingLines };
    };
    const verdictLimit = async () => {
      const w = world('verdict-limit', []), previousRoot = process.env.ELANOUS_STATE_DIR;
      process.env.ELANOUS_STATE_DIR = w.root;
      try {
        const verdicts: string[] = [], heads: string[] = [];
        for (let i = 0; i < REVIEW_CAP_R5_LIMIT; i++) {
          const h = harness(), gh = h.deps.gh;
          const priorHead = i.toString(16).repeat(40);
          h.deps.gh = (args, timeout) => {
            const out = gh(args, timeout);
            if (args[0] !== 'pr' || args[1] !== 'view' || !args.includes('--json')) return out;
            const data = JSON.parse(out.stdout) as Record<string, unknown>;
            if ('headRefOid' in data) data.headRefOid = priorHead;
            return { ...out, stdout: JSON.stringify(data) };
          };
          const result = await runSelfReviewCliCommand(['5502'], { ...OPTS, json: true, full: true, save: `round${i}` }, h.deps);
          if (h.reviewInputs.length !== 1 || result.results[0]?.reviewed !== true) throw new Error('prior verdict missing');
          verdicts.push(String(result.results[0]!.verdict));
          heads.push(String(result.results[0]!.headCommit));
        }
        const card = loadCard('review-loop'), memory = fileAgentMemory(w.root, card.id, card.supervisor);
        let starts = 0, log = '', alive = true;
        const h = harness();
        const deps: ReviewLoopDeps = {
          landRows: () => [{ at: new Date(NOW - MIN).toISOString(), pr: 5502, head: HEAD_NORMAL, event: 'decision', cls: 'review-required' }],
          landQueueP0: () => new Set(), decide: n => liveReviewDecision(n, { ...facts(), stateRoot: w.root }), freeSlots: () => 8,
          result: () => null, alive: () => alive, logTail: () => log,
          start: () => { starts++; return { ok: true, token: `cap-${starts}`, pid: starts }; },
          release: () => {}, heartbeat: () => {}, stop: () => true, writeTriage: () => true, post: () => null,
        };
        const body = createReviewLoopBody({ stateRoot: w.root, card }, deps);
        const tick = (at: number) => supervisorTick(card, body, { memory, post: () => null, beat: () => {}, speak: () => {}, llm: null }, new Date(at), w.root);
        await tick(NOW);
        const result = await runSelfReviewCliCommand(['5502'], { ...OPTS, json: true, full: true }, h.deps);
        log = JSON.stringify(result.results[0]); alive = false;
        await tick(NOW + 1);
        await tick(NOW + card.policies!.cooldown_min! * MIN);
        await tick(NOW + 2 * card.policies!.cooldown_min! * MIN);
        return { verdicts, heads, starts, reviewerCalls: h.reviewInputs.length, refusal: result.results[0]?.refusal, held: Object.values(readReviewLoopState(w.home).capHeld ?? {}).map(x => x.why) };
      } finally {
        if (previousRoot === undefined) delete process.env.ELANOUS_STATE_DIR;
        else process.env.ELANOUS_STATE_DIR = previousRoot;
      }
    };
    const row = (min: number) => ({ streak: 2, lastAt: new Date(NOW - min * MIN).toISOString() });
    const cases: Array<{ part: string; event: () => unknown | Promise<unknown>; expect: unknown }> = [
      { part: 'C1 starts when no overload answer comes for the whole cool time', event: () => twenty('twenty-running', true), expect: { startsBeforeQuietEnd: 1, hourStarts: 20, hourPeak: 20, distinctAfterRecovery: 20, waitingLines: null } },
      { part: 'C1 starts during one hour', event: () => twenty('twenty-hour', false), expect: { startsBeforeQuietEnd: 2, hourStarts: 5, hourPeak: 1, distinctAfterRecovery: 20, waitingLines: 20 } },
      { part: 'C1 verdicts, review starts and refusal at the round limit', event: verdictLimit, expect: { verdicts: ['pass', 'pass', 'pass', 'pass', 'pass'], heads: ['0'.repeat(40), '1'.repeat(40), '2'.repeat(40), '3'.repeat(40), '4'.repeat(40)], starts: 1, reviewerCalls: 0, refusal: 'waiver-needed', held: ['waiver-needed · review-cap-exceeded'] } },
      { part: 'C1 E1 U1 start counts and verdict after provider overloads', event: () => sameHead('same-overload', 'overload'), expect: { immediate: 1, beforeWait: 1, beforeRecovery: 6, afterRecovery: 7, afterVerdict: 7, verdict: ['pass'], headRuns: [], starts: [a, b, a, b, a, b, a] } },
      { part: 'E1 start counts after process failures', event: () => sameHead('same-failed', 'failed'), expect: { immediate: 1, beforeWait: 1, beforeRecovery: 3, afterRecovery: 3, afterVerdict: 3, verdict: [], headRuns: [3], starts: [a, a, a] } },
      { part: 'C1 E1 ordinary selection with both overloaded', event: () => ordinary('ordinary-both', { [a]: row(20), [b]: row(10) }), expect: { picked: a, out: [b], quotaBlocked: null } },
      { part: 'C1 E1 ordinary selection with one blocked by quota', event: () => ordinary('ordinary-quota', { [b]: row(20) }, true), expect: { picked: b, out: [], quotaBlocked: true } },
      { part: 'C1 E1 ordinary selection with one overloaded', event: () => ordinary('ordinary-one', { [a]: row(20) }), expect: { picked: b, out: [a], quotaBlocked: null } },
      { part: 'C1.1 provider overloads counted', event: () => [world('c11-own', own).out, world('c11-provider', [...overloaded, ...own.slice(1)]).out], expect: [[], [a]] },
      { part: 'C1.1 a GitHub API error followed by rate limit exceeded two lines later keeps the reviewer', event: () => github('c11-github'), expect: [] },
      { part: 'C1.1 unnamed limit keeps the reviewer', event: () => unnamed('c11-unnamed'), expect: [] },
      { part: 'C1.2 excluded reviewers and remaining answering reviewers', event: () => last('c12-last'), expect: { excluded: [], answering: 1 } },
      { part: 'C1.3 selection after no start', event: () => selection('c13-none', false), expect: [a] },
      { part: 'C1.4 selection after a start', event: () => selection('c14-start', true), expect: [b, b] },
      { part: 'E1.1 exclusions after our failures', event: () => world('e11-own', [...own, ...own.slice(1)]).out, expect: [] },
      { part: 'E1.2 excluded reviewers and remaining answering reviewers', event: () => last('e12-last'), expect: { excluded: [], answering: 1 } },
      { part: 'U1.1 exclusions after our failures and provider overloads', event: () => [world('u11-own', own).out, world('u11-provider', [...overloaded, ...own.slice(1)]).out], expect: [[], [a]] },
      { part: 'U1.1 unnamed limit keeps the reviewer', event: () => unnamed('u11-unnamed'), expect: [] },
      { part: 'U1.2 리뷰어를 뺀 뒤 10분 안에 새 리뷰 시작이 없으면 스스로 되돌린다', event: () => selection('u12-none', false), expect: [a] },
      { part: 'U1.3 selection after a start', event: () => selection('u13-start', true), expect: [b, b] },
    ];
    const errors: string[] = [];
    for (const row of cases) {
      try {
        const observed = await row.event();
        if (JSON.stringify(observed) !== JSON.stringify(row.expect)) errors.push(`${row.part}: expected ${JSON.stringify(row.expect)}, observed ${JSON.stringify(observed)}`);
      } catch (error) { errors.push(`${row.part}: expected ${JSON.stringify(row.expect)}, observed error ${String(error)}`); }
    }
    if (errors.length) throw new Error(errors.join('\u2028'));
    const moved = [55, 50, 41, 40].map(min => ({ reviewer: a, min, end: 'refused' as const }));
    const measured = world('measured', [...moved, { reviewer: b, min: 30, end: 'refused' }, { reviewer: a, min: 20, end: 'done' }, { reviewer: b, min: 18, end: 'done' }]);
    deepStrictEqual([measured.pull.ok, measured.out], [false, []], measured.pull.why);
    // Failed runs are the failure streak's business, not an overload. Overload answers take a reviewer out, and only it, until it answers.
    deepStrictEqual(world('failed-only', [{ reviewer: b, min: 90, end: 'done' }, { reviewer: a, min: 30, end: 'failed' }, { reviewer: a, min: 20, end: 'failed' }]).out, []);
    const failing: Run[] = [{ reviewer: a, min: 30, end: 'overload' }, { reviewer: a, min: 20, end: 'overload' }, { reviewer: b, min: 10, end: 'done' }];
    deepStrictEqual(world('failing', failing).out, [a]);
    deepStrictEqual(world('answered', [...failing, { reviewer: a, min: 5, end: 'done' }]).out, []);
    // Both working reviewers are overloaded: one leaves, one stays. A reviewer that has answered nobody all day does not count as «another one».
    const both = world('both', [{ reviewer: a, min: 130, end: 'done' }, { reviewer: b, min: 120, end: 'done' }, ...failing.slice(0, 2), { reviewer: b, min: 12, end: 'overload' }, { reviewer: b, min: 11, end: 'overload' }]);
    deepStrictEqual([both.pull.ok, both.out.length], [true, 1], both.pull.why);
    // The other one is signed in but has answered nobody all day.
    const mute = world('mute', failing.slice(0, 2)); deepStrictEqual([mute.pull.ok, mute.out], [false, []], mute.pull.why);
    // The other one answered this morning but has no account now: nobody is left to swap to, whichever lever looks.
    const alone = world('alone', failing, facts(null)); deepStrictEqual([alone.pull.ok, alone.out], [false, []], alone.pull.why);
    const queued = (at: ReturnType<typeof world>, outside: ReturnType<typeof facts>) => {
      ok(writeReviewLoopState(at.home, { ...readReviewLoopState(at.home), overload: {} }));
      liveReviewQueuedRefire(at.root, outside, () => ({ aux: { review_queued_oldest: ['49001@aaaaaaaaaaaa:90m'] } }) as never).pull({ now: new Date(NOW), flow: { kpi: 'review', value: 1, target: 0 } } as never);
      return Object.keys(readReviewLoopState(at.home).overload);
    };
    deepStrictEqual([queued(alone, facts(null)), queued(alone, facts())], [[], [a]]);
    // Nothing starts for ten minutes after the swap: the reviewer is back by itself. One start keeps it out for the whole cool-down.
    const swapped = world('swapped', failing), policies = (parse(readFileSync(join(process.cwd(), 'graphs/loop-agents/review-loop/agent.yaml'), 'utf8')) as { policies: Record<string, number> }).policies;
    const policy = reviewLoopPolicy(name => policies[name]!), outAt = (min: number, state = readReviewLoopState(swapped.home)) => [...overloadedNow(state, policy, new Date(NOW + min * MIN), liveReviewDecision(1, { ...facts(), stateRoot: swapped.root }))];
    deepStrictEqual([outAt(9), outAt(10)], [[a], []]);
    const started = readReviewLoopState(swapped.home); (started.picks as { at: string; pr: number; reviewer: string }[]).push({ at: new Date(NOW + 3 * MIN).toISOString(), pr: 1, reviewer: b });
    deepStrictEqual([outAt(10, started), outAt(29, started), outAt(30, started)], [[a], [a], []]);
    // The first start came one minute after the ten: the swap had already ended itself and stays ended.
    const late = readReviewLoopState(swapped.home); (late.picks as { at: string; pr: number; reviewer: string }[]).push({ at: new Date(NOW + 11 * MIN).toISOString(), pr: 1, reviewer: b });
    deepStrictEqual([outAt(9, late), outAt(12, late)], [[a], []]);
    // GitHub's limit on our own reads is not the reviewer's overload; the provider's own words are.
    const ended = (logTail: string) => runState({ pr: 1, head: HEAD, reviewer: 'terra', token: null, pid: null, startedAt: new Date(NOW).toISOString(), attempt: 1, log: '' }, { alive: false, result: null, logTail, now: new Date(NOW), policy });
    deepStrictEqual([ended('GitHub: API rate limit exceeded\nexit 1'), ended('gh-governor: GraphQL 429'), ended('GitHub API error\nrate limit exceeded'), ended('{"failureReason":"GitHub API error: rate limit exceeded"}'),
      ended('model overloaded, try again'), ended('gh ok\n{"failureReason":"terra: 429 too many requests"}')], ['failed', 'failed', 'failed', 'failed', 'overload', 'overload']);
    for (const speaker of ['terra', 'codex', 'openai', 'claude', 'anthropic', 'gemini', 'google', 'agy', 'grok', 'xai', 'provider', 'model', 'LLM API', 'Codex API error']) {
      deepStrictEqual([ended(`${speaker}: 429 too many requests`), ended(`${speaker} error\nrate limit exceeded`)], ['overload', 'overload'], speaker);
    }
    // The same limits in a vendor's own wire words, with no name in front.
    for (const said of ['error 529 overloaded_error', '{"type":"rate_limit_error"}', 'rate_limit_exceeded: 429', 'RESOURCE_EXHAUSTED: quota exceeded', "You've hit your usage limit. Try again later"]) deepStrictEqual(ended(said), 'overload', said);
    deepStrictEqual([ended('rate limit exceeded'), ended('{"failureReason":"rate limit exceeded"}'), ended('gate API error: rate limit exceeded')], ['failed', 'failed', 'failed']);
    // A review ledger nobody can read blames nobody.
    const blind = world('blind', failing); writeReviewLoopState(blind.home, emptyReviewLoopState());
    rmSync(join(blind.root, 'stage-ledger'), { recursive: true, force: true }); writeFileSync(join(blind.root, 'stage-ledger'), 'not a folder');
    deepStrictEqual([reviewerSwapLever(liveReviewSwapPorts(blind.root, facts()))({} as never, new Date(NOW)).ok, readReviewLoopState(blind.home).overload], [false, {}]);
    return { ok: true };
  },
}];
