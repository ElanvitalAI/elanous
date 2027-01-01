// Replay reviewer-selection, judge progress and bounded per-host placement failure.
import { emptyReviewLoopState, planReviewTick, readReviewLoopState, type ReviewLoopPolicy } from '../../../kit/review-loop/index.js';
import { agentHome } from '../../../loop-agent/memory.js';
import type { SimWorldScenario } from '../types.js';
import { loadCard } from '../../../loop-agent/card.js';
import { withPolicies } from '../../../loop-agent/policy-context.js';
import { createReviewLoopBody, type ReviewLoopDeps } from '../../../loop-agent/v3/review-loop-kind.js';
import type { BodyCtx } from '../../../loop-agent/runtime.js';
import { join } from 'node:path';

const policy: ReviewLoopPolicy = {
  overloadStreakMax: 2, overloadCoolMin: 30, noResultMin: 15, retryMax: 1,
  retryExpireMin: 10, sameHeadRunMax: 2, stallMaxPerHead: 3,
  reviewWaitingMax: 0, trainRequestMaxAgeMin: 720,
}; // source: 내부 문서 `SIMKIT` — synthetic scene policy

const scenario: SimWorldScenario = {
  id: 'HEAL-FIX-AUDITOR-ORGAN-REVIEW-LOOP-INEFFECTIVE-KPI-2701010758',
  title: 'A failed reviewer selection holds only its PR',
  async run(ctx) {
    const now = new Date('2027-01-01T07:26:40.310Z');
    const waits = [66560, 50814].map(pr => ({ pr, head: String(pr), since: now.toISOString() }));
    const plan = planReviewTick({ now, state: emptyReviewLoopState(), waits, runStates: new Map(), hasResult: () => false, free: 1, policy,
      decide: pr => { if (pr === 66560) throw new Error('review cap unreadable'); return { reviewer: 'terra', line: 'available' }; },
    });
    if (JSON.stringify(plan.steps.map(step => step.target)) !== JSON.stringify(['50814@50814']))
      return { ok: false, diff: `unrelated review did not continue: ${JSON.stringify(plan.steps)}` };
    if (!plan.held.some(row => row.target === '66560@66560' && row.why.includes('review cap unreadable')))
      return { ok: false, diff: `selection failure not retained: ${JSON.stringify(plan.held)}` };
    const card = loadCard('review-loop');
    const head = 'a'.repeat(40);
    const started: number[] = [];
    const deps: ReviewLoopDeps = {
      landRows: () => { throw new Error('land ledger unavailable'); },
      judgeRequests: () => [{ pr: 50814, head, since: now.toISOString(), scope: 'core' }],
      decide: pr => ({ pr, primary: 'terra', reviewer: null, order: ['terra'], fallback: [], blocked: {}, claudeAccount: null, env: {}, slot: 0, total: 1, fingerprint: '', line: '' }),
      freeSlots: () => 1, result: () => null, alive: () => false, logTail: () => '',
      start: pr => { started.push(pr); return { ok: true, token: 'judge-review', pid: 50814 }; },
      release: () => {}, heartbeat: () => {}, stop: () => true, writeTriage: () => true, post: () => null,
    };
    const body = createReviewLoopBody({ stateRoot: join(ctx.universeRoot, 'state'), card }, deps);
    const tick = { now, card } as BodyCtx;
    const obs = await withPolicies(card.policies, async () => body.observe(tick));
    const steps = body.plan(obs, tick);
    await withPolicies(card.policies, async () => {
      for (const step of steps) await body.actions[step.action]!.run(step.target ?? '', { ...tick, obs, by: 'test' });
    });
    if (JSON.stringify(started) !== JSON.stringify([50814]))
      return { ok: false, diff: `judge review did not start: ${JSON.stringify(started)}` };
    if (obs.kpi !== null || !obs.facts.some(line => line.includes('land-graph ledger unreadable')))
      return { ok: false, diff: 'unreadable land ledger reported as a complete KPI' };
    // Replay actual starts and failed child exits; the fake outside is the host, clock and review process.
    const root = join(ctx.universeRoot, 'placement');
    const home = agentHome(root, card.id);
    const badHead = 'b'.repeat(40), goodHead = 'c'.repeat(40), judgeHead = 'd'.repeat(40);
    const launches: Array<{ pr: number; host?: string }> = [];
    const logs = new Map<string, string>();
    const active = new Set<number>();
    let others = false;
    let backlog = false;
    // Synthetic backlog, deliberately larger than the four available slots; not the reported production backlog size.
    const queued = [51001, 51002, 51003, 51004, 51005, 51006, 51007, 51008];
    const completed = new Set<number>();
    let hosts = ['mshq', 'mshq'];
    const replay: ReviewLoopDeps = {
      landRows: () => [
        { at: now.toISOString(), event: 'decision', cls: 'review-required', pr: 66560, head: badHead },
        ...(others ? [{ at: now.toISOString(), event: 'decision', cls: 'review-required', pr: 50847, head: goodHead }] : []),
        ...(backlog ? queued.map(pr => ({ at: now.toISOString(), event: 'decision', cls: 'review-required', pr, head: pr.toString().padStart(40, '0') })) : []),
      ],
      judgeRequests: () => others ? [{ pr: 50814, head: judgeHead, since: now.toISOString(), scope: 'core' }] : [],
      fleetRoom: () => ({ review: hosts, judge: [] }),
      decide: pr => ({ pr, primary: 'terra', reviewer: null, order: ['terra'], fallback: [], blocked: {}, claudeAccount: null, env: {}, slot: 0, total: 1, fingerprint: '', line: '' }),
      freeSlots: () => 4 - active.size,
      result: pr => completed.has(pr) ? { verdict: 'PASS', reviewer: 'terra', security: [], mustFix: [], shouldFix: [] } : null,
      alive: pid => active.has(pid),
      logTail: path => logs.get(path) ?? '',
      start: (pr, _head, _reviewer, path, opts) => {
        const pid = 10000 + launches.length;
        launches.push({ pr, host: opts?.fleetHost }); active.add(pid);
        if (pr === 66560) logs.set(path, JSON.stringify({ refusal: 'review-placement-unavailable', failureReason: 'mshq: review cap 0' }));
        return { ok: true, token: `slot-${pid}`, pid };
      },
      release: () => {}, heartbeat: () => {}, stop: () => true, writeTriage: () => true, post: () => null,
    };
    const replayBody = createReviewLoopBody({ stateRoot: root, card }, replay);
    const replayTick = async (at: Date) => withPolicies(card.policies, async () => {
      const tick = { now: at, card } as BodyCtx;
      const obs = await replayBody.observe(tick);
      for (const step of replayBody.plan(obs, tick)) await replayBody.actions[step.action]!.run(step.target ?? '', { ...tick, obs, by: 'test' });
    });
    // source: review-loop card same_head_run_max=3 and overload_cool_min=30; wait beyond cooling before each next start.
    for (const minute of [210, 241, 272]) {
      const at = new Date(now.getTime() + minute * 60_000);
      await replayTick(at);
      active.clear();
      await replayTick(new Date(at.getTime() + 1));
    }
    const failure = readReviewLoopState(home).fleetRefusals?.find(row => row.pr === 66560 && row.host === 'mshq');
    if (!failure || failure.attempts !== 3 || failure.terminal !== true || failure.reason !== 'mshq: review cap 0' || !failure.log)
      return { ok: false, diff: `placement did not terminate with diagnostic: ${JSON.stringify(failure)} launches=${JSON.stringify(launches)}` };
    others = true;
    await replayTick(new Date(now.getTime() + 500 * 60_000));
    if (launches.filter(row => row.pr === 66560).length !== 3 || !launches.some(row => row.pr === 50847) || !launches.some(row => row.pr === 50814))
      return { ok: false, diff: `terminal failure blocked unrelated work or restarted: ${JSON.stringify(launches)}` };
    // The fake reviewers finish; the real body settles their results and starts the next wave.
    completed.add(50847); completed.add(50814); active.clear(); backlog = true;
    // source: 내부 문서 `SIMKIT` — bounded synthetic ticks, not a production timeout.
    for (const minute of [501, 502, 503, 504, 505, 506, 507, 508]) {
      await replayTick(new Date(now.getTime() + minute * 60_000));
      for (const row of launches) if (queued.includes(row.pr)) completed.add(row.pr);
      active.clear();
    }
    const backlogStarts = launches.filter(row => queued.includes(row.pr)).map(row => row.pr).sort();
    if (JSON.stringify(backlogStarts) !== JSON.stringify([51001, 51002, 51003, 51004, 51005, 51006, 51007, 51008]))
      return { ok: false, diff: `backlog did not advance exactly once: ${JSON.stringify(backlogStarts)}` };
    const settledBacklog = Object.values(readReviewLoopState(home).settled).filter(row => queued.includes(row.pr)).map(row => row.pr).sort();
    if (JSON.stringify(settledBacklog) !== JSON.stringify([51001, 51002, 51003, 51004, 51005, 51006, 51007, 51008]))
      return { ok: false, diff: `backlog results not settled: ${JSON.stringify(settledBacklog)}` };
    if (launches.filter(row => row.pr === 66560).length !== 3)
      return { ok: false, diff: 'terminal placement failure restarted while draining backlog' };
    active.clear();
    hosts = ['other-host'];
    await replayTick(new Date(now.getTime() + 510 * 60_000));
    if (!launches.some(row => row.pr === 66560 && row.host === 'other-host'))
      return { ok: false, diff: `healthy host did not receive the PR: ${JSON.stringify(launches)}` };
    ctx.recorder.event('review-selection.partial', { held: plan.held, actions: plan.steps, judgeStarted: started, failure, launches });
    return { ok: true };
  },
};

export const simWorldScenarios: readonly SimWorldScenario[] = [
  scenario,
  { ...scenario, id: 'HEAL-FIX-AUDITOR-ORGAN-REVIEW-LOOP-INEFFECTIVE-KPI-2701010758-C1' },
];
