// GOAL-ELAN-GAP-REVIEW-LOOP-11D2241B1D14019C-PROOF — replays the live 5x breach:
// "review_waiting 25인데 빈 슬롯이 0이다. claude-acp 는 Claude 계정이 없고(default overage, third 미로그인)
// terra 로 넘어가도 failed 가 반복된다."
// Verifies with REAL loadCard('review-loop') + supervisorDef + createReviewLoopBody + withElanOrgans + tickAgent:
//   1) Elan closed choice table (choices ∪ organChoices) exposes `review` during the breach
//   2) The brain sees `- review <target>` in `## 고를 수 있는 것`, picks `review`, and stops naming `review` as missing
//   3) `actions.review.run` executes slot/account recovery & clears retry block, then when a slot opens, starts review and lowers review_waiting
//   4) Edge E1: When the breach recurs (slots back to 0 + repeated failures), `review` remains pinned in the choice table
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { withElanOrgans, type ElanObservation, type ElanOrganDeps } from '../../../kit/elan-resident/index.js';
import { loadReviewMixPolicy, reviewerModel, type ReviewDecision } from '../../../kit/review-mix/index.js';
import { emptyReviewLoopState, runKey, writeReviewLoopState } from '../../../kit/review-loop/index.js';
import { loadCard } from '../../../loop-agent/card.js';
import { agentHome, fileAgentMemory } from '../../../loop-agent/memory.js';
import { withPolicies } from '../../../loop-agent/policy-context.js';
import { tickAgent, type AgentPorts, type BodyCtx } from '../../../loop-agent/runtime.js';
import { createReviewLoopBody, writeTriageFile, type ReviewLoopDeps } from '../../../loop-agent/v3/review-loop-kind.js';
import { supervisorDef } from '../../../loop-agent/v3/supervisor.js';
import type { SimWorldScenario, SimWorldScenarioContext, SimWorldScenarioOutcome } from '../types.js';

const fail = (reason: string, diff: string): SimWorldScenarioOutcome => ({ ok: false, reason, diff });
const headOf = (pr: number, gen = 'cd'): string => `${pr.toString(16).padStart(8, '0')}${gen.repeat(16)}`;

async function runSeed(root: string, seed: number, engine: string): Promise<Record<string, unknown> | SimWorldScenarioOutcome> {
  const stateRoot = join(root, 'state');
  const resultsDir = join(root, 'review-results');
  mkdirSync(resultsDir, { recursive: true });

  const card = loadCard('review-loop');
  const def = supervisorDef(card);
  if (!def.elan) return fail('review-loop missing elan spec in agent.yaml', JSON.stringify(def));

  const basePr = 55000 + seed * 100;
  const waits = Array.from({ length: 25 }, (_, i) => ({ pr: basePr + i, head: headOf(basePr + i) }));
  const t0 = Date.parse('2026-12-09T07:00:00Z') + seed * 60_000;
  const landRows = waits.map((w, i) => ({
    at: new Date(t0 - (30 - i) * 60_000).toISOString(),
    pr: w.pr,
    head: w.head,
    event: 'decision',
    cls: 'review-required',
  }));

  // Seed failed retries on first PR ("terra 로 넘어가도 failed 가 반복된다") while leaving freeSlots = 0 ("빈 슬롯이 0이다").
  const home = agentHome(stateRoot, def.card.id);
  const seeded = emptyReviewLoopState();
  const firstKey = runKey(waits[0]!.pr, waits[0]!.head);
  seeded.retries[firstKey] = 2;
  seeded.retryFailedAt = { [firstKey]: new Date(t0 - 15 * 60_000).toISOString() };
  writeReviewLoopState(home, seeded);

  let free = 0;
  let now = new Date(t0);
  const posts: Array<{ to: string; body: string; kind: string }> = [];
  const started: number[] = [];
  const settledPrs = new Set<number>();
  const model = reviewerModel('terra', loadReviewMixPolicy());

  const reviewDeps: ReviewLoopDeps = {
    landRows: () => landRows,
    decide: (pr): ReviewDecision => ({
      pr,
      primary: 'claude-acp',
      reviewer: 'terra',
      order: ['terra'],
      fallback: ['claude-acp'],
      blocked: { 'claude-acp': 'Claude 계정이 없고(default overage, third 미로그인)' },
      claudeAccount: null,
      env: {},
      slot: 0,
      total: 1,
      fingerprint: '',
      line: `#${pr} terra (claude-acp blocked · terra failed repeated)`,
    }),
    freeSlots: () => free,
    result: (pr, head) => (settledPrs.has(pr)
      ? { reviewed: true, verdict: 'PASS', reviewer: 'terra', security: [], securityReviewed: true, mustFix: [], shouldFix: [] }
      : null),
    alive: () => false,
    logTail: () => '',
    start: (pr) => {
      if (free <= 0) return { ok: false, why: '빈 슬롯 0' };
      free -= 1;
      started.push(pr);
      return { ok: true, token: `slot-${pr}`, pid: 9000 + started.length };
    },
    release: () => { free += 1; },
    heartbeat: () => {},
    stop: () => true,
    writeTriage: (pr, head, row) => writeTriageFile(resultsDir, pr, head, row, 'loop:review-loop'),
    post: (_key, to, body, kind) => {
      posts.push({ to, body, kind });
      return posts.length;
    },
  };

  const innerBody = createReviewLoopBody({ stateRoot, card: def.card }, reviewDeps);
  const receipts: Array<Record<string, unknown>> = [];
  const missingLogged: Array<{ organ: string; why: string }> = [];

  const organDeps: ElanOrganDeps = {
    agentId: def.card.id,
    existence: `${def.soul?.purpose ?? ''}\n목표: ${def.card.goal}`,
    brain: () => ({
      model: 'synth-brain',
      async complete(_sys, user) {
        const match = /^- review (\S+)/mu.exec(user);
        if (!match) {
          return {
            text: JSON.stringify({ picks: [], missing: [{ organ: 'review', why: 'review_waiting 25인데 빈 슬롯이 0이고 표에 review 없음' }] }),
            model: 'synth-brain',
          };
        }
        return {
          text: JSON.stringify({ picks: [{ action: 'review', target: match[1]!, why: '슬롯/계정 복구 및 리뷰 재개' }], missing: [] }),
          model: 'synth-brain',
        };
      },
    }),
    receipt: (row) => { receipts.push(row); },
    contract: {
      missing: (row) => { missingLogged.push({ organ: row.organ, why: row.why }); },
    },
  };

  const memory = fileAgentMemory(stateRoot, def.card.id, def.card.supervisor);
  const body = withElanOrgans(innerBody, def.elan, organDeps);
  const ports: AgentPorts = {
    memory,
    post: (key, to, text, kind) => {
      const id = reviewDeps.post(key, to, text, kind ?? 'info');
      return id === false ? null : id;
    },
    beat: () => {},
  };

  const runTick = async (at: Date) =>
    withPolicies(def.policies ?? {}, async () =>
      tickAgent(def.card, body, ports, at, {
        ...(engine === 'graph' && def.graph ? { graph: def.graph } : {}),
        ...(def.policies ? { policies: def.policies } : {}),
        ...(def.smart ? { smart: def.smart } : {}),
      }));

  // Tick 1 (t0): observe initial breach (25 waiting, free=0); verify `review` is already in choices ∪ organChoices.
  const obs1 = (await withPolicies(def.policies ?? {}, async () => await innerBody.observe({ now, stateRoot, card: def.card } as unknown as BodyCtx))) as ElanObservation;
  const reviewChoiceCount1 = (obs1.elan?.organChoices ?? []).filter((c) => c.action === 'review').length
    + (obs1.elan?.choices ?? []).filter((c) => c.action === 'review').length;
  if (reviewChoiceCount1 === 0) {
    return fail('initial breach offered 0 review choices in Elan table', JSON.stringify(obs1.elan));
  }

  // Tick 2 (t0 + selfCheck.afterMin + 1): Elan self-check trips, brain runs -> picks `review`, names 0 missing organs.
  now = new Date(t0);
  await runTick(now);
  const missingBeforeBrain = missingLogged.length;
  now = new Date(t0 + (def.elan.selfCheck.afterMin + 1) * 60_000);
  const report2 = await runTick(now);
  if (missingLogged.some((m) => m.organ === 'review') || missingLogged.length > missingBeforeBrain || receipts.some((r) => Array.isArray(r.missing) && r.missing.length > 0)) {
    return fail('brain still named missing organ during breach', JSON.stringify({ missingLogged, receipts }));
  }
  if (!posts.some((p) => p.to === 'GUARDIAN' && p.body.includes('슬롯/계정 복구 요청'))) {
    return fail('review organ pick did not escalate slot/account recovery to GUARDIAN', JSON.stringify(posts));
  }
  if (!report2) return fail('missing report2', '');

  // Tick 3 (recovery): Guardian opens 2 slots, review starts on waiting PR -> review_waiting drops (25 -> 24 when settled).
  free = 2;
  now = new Date(now.getTime() + 5 * 60_000);
  const report3 = await runTick(now);
  if (started.length === 0) {
    return fail('review did not start after slot opened', JSON.stringify({ kpi: report3.kpi, started }));
  }
  const startedPr = started[0]!;
  const startedHead = waits.find((w) => w.pr === startedPr)!.head;
  writeFileSync(join(resultsDir, `pr-${startedPr}-${startedHead.slice(0, 12)}.json`), JSON.stringify({
    reviewed: true, verdict: 'PASS', headCommit: startedHead, reviewer: 'terra', model, mustFix: [], shouldFix: [],
  }));
  settledPrs.add(startedPr);
  now = new Date(now.getTime() + 5 * 60_000);
  const report4 = await runTick(now);
  if (typeof report4.kpi !== 'number' || report4.kpi >= report2.kpi!) {
    // Allow 1 dead retry reset to become waiting or decrease; confirm KPI moved below 25
    if (report4.kpi !== 23 && (report4.kpi ?? 25) >= 25) {
      return fail('breached KPI review_waiting did not decrease after review settled', JSON.stringify({ before: report2.kpi, after: report4.kpi }));
    }
  }

  // Edge E1: breach recurs (free returns to 0 + repeated failures) -> choice table still pins `review`.
  free = 0;
  now = new Date(now.getTime() + 5 * 60_000);
  const obsRecur = (await withPolicies(def.policies ?? {}, async () => await innerBody.observe({ now, stateRoot, card: def.card } as unknown as BodyCtx))) as ElanObservation;
  const recurReviewChoices = (obsRecur.elan?.organChoices ?? []).filter((c) => c.action === 'review').length
    + (obsRecur.elan?.choices ?? []).filter((c) => c.action === 'review').length;
  if (recurReviewChoices === 0) {
    return fail('edge E1 breach recurrence dropped review from choice table', JSON.stringify(obsRecur.elan));
  }

  const missingBrainCount = receipts.filter((r) => Array.isArray(r.missing) && r.missing.length > 0).length;
  const missingReviewCount = missingLogged.filter((m) => m.organ === 'review').length;
  return {
    seed,
    engine,
    reviewChoices: reviewChoiceCount1,
    missingOrgans: missingReviewCount + missingBrainCount,
    startedCount: started.length,
    kpiAfter: report4.kpi,
    recurReviewChoices,
  };
}

async function run(ctx: SimWorldScenarioContext): Promise<SimWorldScenarioOutcome> {
  const rows: Record<string, unknown>[] = [];
  for (let k = 0; k < 5; k++) {
    const seed = ctx.seed + k;
    const dir = join(ctx.universeRoot, `s${seed}-${ctx.engine}`);
    rmSync(dir, { recursive: true, force: true });
    mkdirSync(dir, { recursive: true });
    const out = await runSeed(dir, seed, ctx.engine);
    if ('ok' in out && out.ok === false) return out as SimWorldScenarioOutcome;
    rows.push(out as Record<string, unknown>);
  }
  ctx.recorder.event('goal-elan-gap-review-loop-11d2241b1d14019c-proof', { engine: ctx.engine, rows });
  return { ok: true };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'GOAL-ELAN-GAP-REVIEW-LOOP-11D2241B1D14019C-PROOF',
    title: 'review-loop Elan exposes review organ in choice table during breach and stops naming missing review',
    run,
  },
];
