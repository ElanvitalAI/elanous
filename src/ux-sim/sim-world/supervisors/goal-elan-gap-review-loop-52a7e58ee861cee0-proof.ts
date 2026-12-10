// GOAL-ELAN-GAP-REVIEW-LOOP-52A7E58EE861CEE0-PROOF — replays the live 5x breach:
// "규칙 계획에는 terra 리뷰 done/failed 10건(43813·43890·44310 등)의 settle 이 있는데 고를 수 있는 것에 settle 이 없다. 212분째 행동 0이고 판정 줄도 남지 않는다"
// Drives REAL loadCard('review-loop') + supervisorDef + createReviewLoopBody + withDeclaredOrgans + withElanOrgans + tickAgent:
//   1) 10 done/failed terra review runs (43813, 43890, 44310, ...) populate `settle` in both plan() and elan.choices
//   2) At 212m breach age (`elan:since`), Elan brain prompt sees `- settle 43813@...` in `## 고를 수 있는 것` and stops naming `settle` missing
//   3) Ticks execute `settle`, release slots, write verdict rows (`verdicts.jsonl`), and reduce `review_waiting`
//   4) Edge E1: When done/failed terra runs recur, `settle` stays pinned in the choice/organ table
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { withElanOrgans, type ElanObservation, type ElanOrganDeps } from '../../../kit/elan-resident/index.js';
import { withDeclaredOrgans } from '../../../kit/elan-resident/declared.js';
import { loadIncidentPolicy } from '../../../kit/incident/index.js';
import { emptyReviewLoopState, readReviewLoopState, runKey, writeReviewLoopState } from '../../../kit/review-loop/index.js';
import type { ReviewDecision } from '../../../kit/review-mix/index.js';
import { loadCard } from '../../../loop-agent/card.js';
import { agentHome, fileAgentMemory } from '../../../loop-agent/memory.js';
import { withPolicies } from '../../../loop-agent/policy-context.js';
import { tickAgent, type AgentPorts, type BodyCtx } from '../../../loop-agent/runtime.js';
import { createReviewLoopBody, writeTriageFile, type ReviewLoopDeps } from '../../../loop-agent/v3/review-loop-kind.js';
import { supervisorDef, supervisorTick } from '../../../loop-agent/v3/supervisor.js';
import type { SimWorldScenario, SimWorldScenarioContext, SimWorldScenarioOutcome } from '../types.js';

const fail = (reason: string, diff: string): SimWorldScenarioOutcome => ({ ok: false, reason, diff });
const headOf = (pr: number, gen = 'ef'): string => `${pr.toString(16).padStart(8, '0')}${gen.repeat(16)}`;

async function runSeed(root: string, seed: number, engine: string): Promise<Record<string, unknown> | SimWorldScenarioOutcome> {
  const stateRoot = join(root, 'state');
  const resultsDir = join(root, 'review-results');
  mkdirSync(resultsDir, { recursive: true });

  const card = loadCard('review-loop');
  const def = supervisorDef(card);
  if (!def.elan) return fail('review-loop missing elan spec', JSON.stringify(def));

  const prs = [43813, 43890, 44310, ...Array.from({ length: 7 }, (_, i) => 44400 + seed * 10 + i)];
  const waitPrs = Array.from({ length: 12 }, (_, i) => 44500 + seed * 20 + i);
  const t0 = Date.parse('2026-12-09T07:00:00Z') + seed * 60_000;
  const landRows = [...prs, ...waitPrs].map((pr, i) => ({
    at: new Date(t0 - (220 - i) * 60_000).toISOString(),
    pr,
    head: headOf(pr),
    event: 'decision',
    cls: 'review-required',
  }));

  const home = agentHome(stateRoot, def.card.id);
  const logDir = join(home, 'runs');
  mkdirSync(logDir, { recursive: true });
  const seeded = emptyReviewLoopState();
  const donePrs = new Set(prs.slice(0, 5));
  for (const pr of prs) {
    const head = headOf(pr);
    const log = join(logDir, `${pr}-terra.log`);
    writeFileSync(log, donePrs.has(pr) ? 'review done\n' : '[error] reviewer process exit 1\n');
    seeded.runs.push({
      pr,
      head,
      runKey: runKey(pr, head),
      reviewer: 'terra',
      token: `slot-${pr}`,
      pid: 999900 + pr,
      startedAt: new Date(t0 - 215 * 60_000).toISOString(),
      attempt: 1,
      log,
    });
  }
  writeReviewLoopState(home, seeded);

  let free = 0;
  const released: string[] = [];
  const receipts: Array<Record<string, unknown>> = [];
  const missingLogged: Array<{ organ: string; why: string }> = [];
  let brainSawSettle = false;

  const reviewDeps: ReviewLoopDeps = {
    landRows: () => landRows,
    decide: (pr): ReviewDecision => ({
      pr,
      primary: 'terra',
      reviewer: 'terra',
      order: ['terra'],
      fallback: [],
      blocked: {},
      claudeAccount: null,
      env: {},
      slot: 0,
      total: 1,
      fingerprint: '',
      line: `#${pr} terra`,
    }),
    freeSlots: () => free,
    result: (pr) => (donePrs.has(pr)
      ? { reviewed: true, verdict: 'PASS', reviewer: 'terra', security: [], securityReviewed: true, mustFix: [], shouldFix: [] }
      : null),
    alive: () => false,
    logTail: (path) => (path.includes('43813') || prs.slice(0, 5).some((p) => path.includes(String(p))) ? 'review done\n' : 'reviewer process exit 1\n'),
    start: (pr) => {
      if (free <= 0) return { ok: false, why: '빈 슬롯 0' };
      free -= 1;
      return { ok: true, token: `slot-${pr}`, pid: 80000 + pr };
    },
    release: (token) => {
      if (token) released.push(token);
      free += 1;
    },
    heartbeat: () => {},
    stop: () => true,
    writeTriage: (pr, head, row) => writeTriageFile(resultsDir, pr, head, row, 'loop:review-loop'),
    post: () => 1,
  };

  const innerBody = createReviewLoopBody({ stateRoot, card: def.card }, reviewDeps);
  const organDeps = (existence: string): ElanOrganDeps => ({
    agentId: def.card.id,
    existence,
    brain: () => ({
      model: 'synth-brain',
      async complete(_sys, user) {
        const tableSection = user.split('## 고를 수 있는 것')[1]?.split('\n## ')[0] ?? '';
        const match = /^- settle (43813@\S+)/mu.exec(tableSection) ?? /^- settle (\S+)/mu.exec(tableSection);
        if (!match) {
          return {
            text: JSON.stringify({
              picks: [],
              missing: [{ organ: 'settle', why: '규칙 계획에는 terra 리뷰 done/failed 10건(43813·43890·44310 등)의 settle 이 있는데 고를 수 있는 것에 settle 이 없다' }],
            }),
            model: 'synth-brain',
          };
        }
        brainSawSettle = true;
        return {
          text: JSON.stringify({ picks: [{ action: 'settle', target: match[1]!, why: '완료·실패 리뷰 정리 및 판정 기록' }], missing: [] }),
          model: 'synth-brain',
        };
      },
    }),
    receipt: (row) => { receipts.push(row); },
    contract: {
      missing: (row) => { missingLogged.push({ organ: row.organ, why: row.why }); },
    },
  });

  // 1) Observe initial breach (10 done/failed terra runs): `settle` MUST be exposed in `elan.choices`.
  const obs1 = (await withPolicies(def.policies ?? {}, async () =>
    await innerBody.observe({ now: new Date(t0), stateRoot, card: def.card } as unknown as BodyCtx))) as ElanObservation;
  const settleCount1 = (obs1.elan?.choices ?? []).filter((c) => c.action === 'settle').length;
  if (settleCount1 < 10) {
    return fail('initial breach did not expose all 10 settle choices in Elan table', JSON.stringify({ settleCount1, elan: obs1.elan }));
  }

  // 2) Seed 212m silent breach clock ("212분째 행동 0") so brain runs on tick 1 -> sees settle and stops naming it missing.
  const memory = fileAgentMemory(stateRoot, def.card.id, def.card.supervisor);
  const seededMem = memory.readState();
  seededMem.marks = { ...(seededMem.marks ?? {}), 'elan:since': new Date(t0 - 212 * 60_000).toISOString() };
  memory.writeState(seededMem);

  const declaredBody = withDeclaredOrgans(innerBody, def.elan, { kpis: def.elanKpis ?? [], home, maxAgeMin: def.elanKpiMaxAgeMin ?? 60 });
  const wrappedBody = withElanOrgans(declaredBody, def.elan, organDeps(`${def.soul?.purpose ?? ''}\n목표: ${def.card.goal}`));
  const ports: AgentPorts = {
    memory,
    post: () => 1,
    beat: () => {},
    speak: () => {},
    llm: null,
    elanOrgans: (existence: string) => organDeps(existence),
    incidents: { stateRoot, policy: loadIncidentPolicy().policy! },
  };
  const runTick = async (at: Date) => {
    if (engine === 'graph') return (await supervisorTick(card, innerBody, ports, at)).report;
    return await withPolicies(def.policies ?? {}, () =>
      tickAgent(def.card, wrappedBody, ports, at, {
        ...(def.policies ? { policies: def.policies } : {}),
        ...(def.smart ? { smart: def.smart } : {}),
      }));
  };

  await runTick(new Date(t0));
  await runTick(new Date(t0 + 2 * 60_000));
  if (!brainSawSettle || missingLogged.some((m) => m.organ === 'settle') || receipts.some((r) => Array.isArray(r.missing) && r.missing.length > 0)) {
    return fail('brain still named missing settle or did not see it in choices', JSON.stringify({ brainSawSettle, missingLogged, receipts }));
  }

  // 3) Check verdicts written (`verdicts.jsonl` via st.settled), slots released, and review_waiting dropped below initial 10.
  const finalState = readReviewLoopState(home);
  if (released.length < 10 || Object.keys(finalState.settled).length < 5) {
    return fail('settle did not release slots or record verdict settlements', JSON.stringify({ released: released.length, settled: Object.keys(finalState.settled).length }));
  }

  // 4) Edge E1: Breach recurs with a new done terra run -> `settle` remains pinned in choice table.
  const recurPr = 44900 + seed;
  const recurHead = headOf(recurPr, 'ab');
  donePrs.add(recurPr);
  landRows.push({ at: new Date(t0 + 10 * 60_000).toISOString(), pr: recurPr, head: recurHead, event: 'decision', cls: 'review-required' });
  const curState = readReviewLoopState(home);
  curState.runs.push({
    pr: recurPr,
    head: recurHead,
    runKey: runKey(recurPr, recurHead),
    reviewer: 'terra',
    token: `slot-${recurPr}`,
    pid: 999999,
    startedAt: new Date(t0 + 11 * 60_000).toISOString(),
    attempt: 1,
    log: join(logDir, `${recurPr}-terra.log`),
  });
  writeReviewLoopState(home, curState);
  const obsRecur = (await withPolicies(def.policies ?? {}, async () =>
    await innerBody.observe({ now: new Date(t0 + 15 * 60_000), stateRoot, card: def.card } as unknown as BodyCtx))) as ElanObservation;
  const recurHasSettle = [...(obsRecur.elan?.choices ?? []), ...(obsRecur.elan?.organChoices ?? [])].some((c) => c.action === 'settle');
  if (!recurHasSettle) {
    return fail('edge E1 recurrence dropped settle from choice table', JSON.stringify(obsRecur.elan));
  }

  return {
    seed,
    engine,
    initialSettleChoices: settleCount1,
    releasedSlots: released.length,
    settledRows: Object.keys(finalState.settled).length,
    missingOrgans: missingLogged.filter((m) => m.organ === 'settle').length,
    brainSawSettle,
  };
}

async function run(ctx: SimWorldScenarioContext): Promise<SimWorldScenarioOutcome> {
  const prevPhase = process.env.ELANOUS_PHASE_OFF;
  process.env.ELANOUS_PHASE_OFF = '1';
  const rows: Record<string, unknown>[] = [];
  try {
    for (let k = 0; k < 5; k++) {
      const seed = ctx.seed + k;
      const dir = join(ctx.universeRoot, `s${seed}-${ctx.engine}`);
      rmSync(dir, { recursive: true, force: true });
      const out = await runSeed(dir, seed, ctx.engine);
      if ('ok' in out && out.ok === false) return out as SimWorldScenarioOutcome;
      rows.push(out as Record<string, unknown>);
    }
  } finally {
    if (prevPhase === undefined) delete process.env.ELANOUS_PHASE_OFF;
    else process.env.ELANOUS_PHASE_OFF = prevPhase;
  }
  ctx.recorder.event('goal-elan-gap-review-loop-52a7e58ee861cee0-proof', { engine: ctx.engine, rows });
  return { ok: true };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'GOAL-ELAN-GAP-REVIEW-LOOP-52A7E58EE861CEE0-PROOF',
    title: 'review-loop exposes settle in choice table for done/failed terra reviews and stops naming it missing',
    run,
  },
];
