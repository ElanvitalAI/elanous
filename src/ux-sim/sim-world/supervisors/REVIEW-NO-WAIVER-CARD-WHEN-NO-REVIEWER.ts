import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { loadCard } from '../../../loop-agent/card.js';
import { agentHome, fileAgentMemory } from '../../../loop-agent/memory.js';
import type { AgentPorts, TickReport } from '../../../loop-agent/runtime.js';
import { supervisorTick } from '../../../loop-agent/v3/supervisor.js';
import { createReviewLoopBody, writeTriageFile, type ReviewLoopDeps } from '../../../loop-agent/v3/review-loop-kind.js';
import { readReviewLoopState } from '../../../kit/review-loop/index.js';
import { failures } from '../../../kit/failure-inbox/index.js';
import { parseReviewMixPolicy, reviewerModel, type Reviewer } from '../../../kit/review-mix/index.js';
import { composeReviewMix, loadLlmPack } from '../../../kit/resource-facts/llm-pack.js';
import type { SimWorldScenario, SimWorldScenarioContext, SimWorldScenarioOutcome } from '../types.js';

const ID = 'review-loop';
const T0 = Date.parse('2027-01-04T01:00:00Z');
const MIN = 60_000;
const headOf = (pr: number) => `${pr.toString(16).padStart(8, '0')}${'cd'.repeat(16)}`;
const fail = (reason: string, diff: unknown): SimWorldScenarioOutcome => ({
  ok: false,
  reason,
  diff: typeof diff === 'string' ? diff : JSON.stringify(diff),
});

function scenePolicy() {
  const { raw, errors } = loadLlmPack();
  if (!raw) throw new Error(errors.join(' · '));
  return parseReviewMixPolicy(composeReviewMix(raw, 'no-subscription'));
}

async function run(ctx: SimWorldScenarioContext): Promise<SimWorldScenarioOutcome> {
  const stateRoot = join(ctx.universeRoot, 'state');
  const results = join(ctx.universeRoot, 'review-results');
  mkdirSync(stateRoot, { recursive: true });
  mkdirSync(results, { recursive: true });

  const policy = scenePolicy();
  const basePr = 45100 + ctx.seed * 20;
  const prs = Array.from({ length: 8 }, (_, idx) => basePr + idx);
  let clock = T0;
  let reviewerAvailable = false;
  const unavailablePicks = new Set<number>();

  const waits = prs.map((pr, idx) => ({
    pr,
    head: headOf(pr),
    since: new Date(T0 - (30 + idx) * MIN).toISOString(),
    trainAskedAt: new Date(T0 - (30 + idx) * MIN).toISOString(),
  }));

  const mails: Array<{ key: string; to: string; body: string; kind: string }> = [];
  const mailKeys = new Set<string>();
  const spawned: Array<{ pr: number; reviewer: Reviewer }> = [];
  const alive = new Set<number>();
  let pid = 6000;
  let fleetRoomCalls = 0;

  const deps: ReviewLoopDeps = {
    landRows: () => [],
    trainRequests: () => waits,
    decide: (pr) => {
      if (!reviewerAvailable) {
        unavailablePicks.add(pr);
        return {
          pr,
          primary: 'claude-acp',
          reviewer: null,
          order: [],
          fallback: [],
          blocked: { 'claude-acp': 'quota', 'gemini-acp': 'quota', grok: 'cap' },
          claudeAccount: null,
          env: {},
          slot: 0,
          total: 0,
          fingerprint: 'none',
          line: `#${pr} @${headOf(pr).slice(0, 12)} 미발사: 리뷰어 없음 (0)`,
        };
      }
      return {
        pr,
        primary: 'claude-acp',
        reviewer: 'claude-acp',
        order: ['claude-acp'],
        fallback: [],
        blocked: {},
        claudeAccount: 'acct-1',
        env: {},
        slot: 1,
        total: 4,
        fingerprint: 'claude-acp',
        line: `#${pr} → claude-acp`,
      };
    },
    freeSlots: () => 4,
    fleetRoom: () => { fleetRoomCalls++; return { review: [], judge: [] }; },
    result: () => null,
    alive: (p) => alive.has(p),
    logTail: () => '',
    start(pr, _head, reviewer) {
      const p = ++pid;
      alive.add(p);
      spawned.push({ pr, reviewer });
      return { ok: true, token: `t${p}`, pid: p };
    },
    release: () => {},
    heartbeat: () => {},
    stop: (p) => { alive.delete(p); return true; },
    writeTriage: (pr, head, row) => writeTriageFile(results, pr, head, row, `loop:${ID}`),
    post: (key, to, body, kind) => {
      if (mailKeys.has(key)) return null;
      mailKeys.add(key);
      mails.push({ key, to, body, kind });
      return mails.length;
    },
  };

  const card = loadCard(ID);
  const home = agentHome(stateRoot, ID);
  const loop = createReviewLoopBody({ stateRoot, card }, deps);
  let lastOrganChoices: Array<{ action: string; target?: string }> = [];
  const body: typeof loop = {
    ...loop,
    async observe(context) {
      const obs = await loop.observe(context);
      const elan = (obs as { elan?: { organChoices?: Array<{ action: string; target?: string }> } }).elan;
      lastOrganChoices = elan?.organChoices ?? [];
      return obs;
    },
  };
  const ports: AgentPorts = {
    memory: fileAgentMemory(stateRoot, ID, card.supervisor),
    post: (k, to, b, kind) => deps.post(k, to, b, kind ?? 'info') as number | null,
    beat: () => {},
  };

  const tick = async (min: number): Promise<TickReport> => {
    clock = T0 + min * MIN;
    return (await supervisorTick(card, body, ports, new Date(clock))).report;
  };

  // Tick 1: 0 reviewers available, 8 PRs waiting.
  // Must NOT create any waiver-card, must NOT send waiver mails, must keep all 8 waiting,
  // and must run fleet-scale to help recover reviewers.
  const t1 = await tick(0);
  const t1FleetRoomCalls = fleetRoomCalls;
  const waiverActed = t1.acted.filter(a => a.startsWith('waiver-card:'));
  const waiverChoices = lastOrganChoices.filter(c => c.action === 'waiver-card');
  const waiverMails = mails.filter(m => m.body.includes('waiver'));
  const st1 = readReviewLoopState(home);

  if (waiverActed.length > 0 || waiverChoices.length > 0 || waiverMails.length > 0 || st1.waived.length > 0) {
    return fail('waiver-card-emitted-when-no-reviewer', {
      waiverActed,
      waiverChoices,
      waiverMails: waiverMails.length,
      waivedState: st1.waived,
      acted: t1.acted,
    });
  }
  if (t1.kpi !== prs.length) {
    return fail('waiting-count-mismatch', { kpi: t1.kpi, expected: prs.length });
  }
  if (!t1.acted.some(a => a.startsWith('fleet-scale:'))) {
    return fail('no-reviewer-recovery-action', { acted: t1.acted });
  }

  // The recovery result is written by the product's fleet.act, not by the scene.
  const recovery = failures(stateRoot).filter(f => f.by === 'REVIEW-LOOP' && f.kind === 'loop' && f.ref === 'review' && f.status === 'new');
  const noWaiver = waiverActed.length === 0 && waiverChoices.length === 0 && waiverMails.length === 0 && st1.waived.length === 0;
  const zeroReviewerInput = prs.every(pr => unavailablePicks.has(pr));
  const pending = t1.kpi === prs.length && spawned.length === 0;
  const recoveryRecorded = recovery.length === 1 && recovery[0]?.evidence?.includes(`Blocked picks ${prs.length}`);
  const rowFailures: string[] = [];
  // C1: unavailable reviewers leave reviews pending without a waiver and record recovery.
  if (!(zeroReviewerInput && noWaiver && pending && recoveryRecorded)) rowFailures.push('C1');
  // E1: the zero-reviewer tick has the same no-waiver, waiting and recovery outcome.
  if (!(zeroReviewerInput && noWaiver && pending && recoveryRecorded && t1.acted.some(a => a.startsWith('fleet-scale:')))) rowFailures.push('E1');
  // U1: the shipped supervisor tick actually called the fleetRoom port once, ran fleet-scale and recorded its result.
  if (!(zeroReviewerInput && noWaiver && pending && recoveryRecorded && t1FleetRoomCalls === 1 && t1.acted.some(a => a.startsWith('fleet-scale:')))) rowFailures.push('U1');
  if (rowFailures.length) {
    const message = `${rowFailures.join(', ')} expected 8 unavailable reviews waiting without waiver, 1 fleetRoom port call, and one recovery record with Blocked picks 8; observed ${unavailablePicks.size} unavailable, ${t1.kpi} waiting, ${t1FleetRoomCalls} fleetRoom calls, ${waiverActed.length + waiverChoices.length + waiverMails.length + st1.waived.length} waivers, ${recovery.length} recovery records with evidence ${JSON.stringify(recovery[0]?.evidence ?? null)}`;
    return fail(message, `${message}\n${JSON.stringify({ recovery, acted: t1.acted, spawned, t1FleetRoomCalls })}`);
  }

  // Tick 2: reviewer recovers -> waiting PRs can now be dispatched for review.
  reviewerAvailable = true;
  const t2 = await tick(5);
  const reviewActed = t2.acted.filter(a => a.startsWith('review:'));
  if (reviewActed.length === 0 || spawned.length === 0) {
    return fail('did-not-resume-after-reviewer-recovery', { acted: t2.acted, spawned });
  }

  // Keep policy referenced so reviewerModel check stays valid.
  if (!reviewerModel('claude-acp', policy)) return fail('policy-missing-model', {});
  return { ok: true };
}

export const simWorldScenarios: SimWorldScenario[] = [{
  id: 'REVIEW-NO-WAIVER-CARD-WHEN-NO-REVIEWER',
  title: 'No waiver-card is created when no reviewer is available; PRs stay waiting and reviewer recovery runs',
  run,
}];
