// SIM-WORLD supervisors · GOAL-ELAN-GAP-REVIEW-LOOP-F2C428287E833B12-PROOF
// Replays «진행 0인데도 빈 슬롯 0으로 고착되어 58건이 대기 중이고 settle(44480, 44429) 계획조차 고를 수 있는 대상이 없어 567분간 acted-0이 해소되지 않음»:
//   C1: real review-loop/agent.yaml + createReviewLoopBody + supervisorTick + elanOrgans exposes slot-reclaim (and settle rows
//       for PRs like 44480/44429) in the Elan brain's closed choice table; brain picks slot-reclaim (missing: []), stuck slots
//       are reclaimed (free 0 -> cap), queued reviews start moving review_waiting down, and brain stops naming slot-reclaim.
//   E1: Pinned negative — when the closed choice table omits slot-reclaim during the same running=0/free=0/58-waiting breach, brain names missing-organ slot-reclaim.
//   U1: Seeded synthetic breach using the real ReviewSlotLedger orphan holders across seeds 1..5 recovers free slots and drains waits.
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { loadCard } from '../../../loop-agent/card.js';
import { fileAgentMemory } from '../../../loop-agent/memory.js';
import type { AgentPorts, VoiceLlm } from '../../../loop-agent/runtime.js';
import { createReviewLoopBody, liveReviewLoopDeps, type ReviewLoopDeps } from '../../../loop-agent/v3/review-loop-kind.js';
import { supervisorTick } from '../../../loop-agent/v3/supervisor.js';
import { ReviewSlotLedger } from '../../../agent-substrate/review-runner-guard.js';
import {
  appendJsonl,
  elanContractPath,
  missingOrgansPath,
  readMissingOrgans,
  valueReading,
  writeContractFile,
  type ElanOrganDeps,
  type ElanResidentSpec,
} from '../../../kit/elan-resident/index.js';
import { runPulseElan } from '../../../kit/elan-resident/pulse.js';
import type { ReviewResultView } from '../../../kit/review-loop/index.js';
import type { SimWorldScenario, SimWorldScenarioContext, SimWorldScenarioOutcome } from '../types.js';

const T0 = new Date('2026-12-08T20:00:50.658Z');
const MIN = 60_000;
const headOf = (pr: number): string => `${pr.toString(16).padStart(8, '0')}${'ab'.repeat(16)}`;
const fail = (reason: string, diff: string): SimWorldScenarioOutcome => ({ ok: false, reason, diff });

function makeBrainLlm(seenPrompts: string[]): VoiceLlm {
  return {
    async complete(_sys, user) {
      seenPrompts.push(user);
      const line = user.split('\n').find(l => l.startsWith('- slot-reclaim '));
      if (line) {
        const rest = line.slice('- slot-reclaim '.length);
        const target = rest.split(/\s+/u)[0]!;
        return {
          model: 'fake-elan-brain',
          text: JSON.stringify({
            picks: [{ action: 'slot-reclaim', target, why: 'reclaim stuck orphan review slots when running=0 & free=0' }],
            missing: [],
          }),
        };
      }
      return {
        model: 'fake-elan-brain',
        text: JSON.stringify({
          picks: [],
          missing: [{
            organ: 'slot-reclaim',
            why: '진행 0인데도 빈 슬롯 0으로 고착되어 58건이 대기 중이고 settle(44480, 44429) 계획조차 고를 수 있는 대상이 없어 567분간 acted-0이 해소되지 않음',
          }],
        }),
      };
    },
  };
}

function reviewResultPass(reviewer = 'terra'): ReviewResultView {
  return { verdict: 'PASS', reviewer, security: [], securityReviewed: true, mustFix: [], shouldFix: [] };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'GOAL-ELAN-GAP-REVIEW-LOOP-F2C428287E833B12-PROOF',
    title: 'running=0 free=0 58 waiting 567m acted-0 → review-loop offers slot-reclaim + settle in table, reclaims slots, drains waits, stops naming slot-reclaim',
    async run(ctx: SimWorldScenarioContext): Promise<SimWorldScenarioOutcome> {
      const seed = ctx.seed || 1;
      const cap = 4;

      // C1: 58 waiting PRs (including 44480 & 44429 with adoptable PASS results), running=0, free=0 stuck until slot-reclaim succeeds
      const c1Root = join(ctx.universeRoot, `c1-s${seed}`);
      const c1Prompts: string[] = [];
      const card = loadCard('review-loop');
      const waits = [
        { pr: 44480, head: headOf(44480) },
        { pr: 44429, head: headOf(44429) },
        ...Array.from({ length: 56 }, (_, i) => ({ pr: 45000 + seed * 100 + i, head: headOf(45000 + seed * 100 + i) })),
      ];
      let stuckFree = 0;
      let reclaimFail = true;
      const triaged: number[] = [];
      const started: number[] = [];
      const deps: ReviewLoopDeps = {
        landRows: () => waits.map((w, i) => ({ at: new Date(T0.getTime() - (60 - i) * MIN).toISOString(), pr: w.pr, head: w.head, event: 'decision', cls: 'review-required' })),
        decide: pr => ({ pr, primary: 'terra', reviewer: 'terra', order: ['terra'], fallback: [], blocked: {}, claudeAccount: null, env: {}, slot: 0, total: 1, fingerprint: '', line: 'terra' }),
        freeSlots: () => stuckFree,
        reclaimSlots: () => {
          if (reclaimFail) return null;
          stuckFree = cap;
          return { reclaimed: cap, free: stuckFree };
        },
        result: (pr) => (pr === 44480 || pr === 44429) ? reviewResultPass('terra') : null,
        alive: () => false,
        logTail: () => '',
        start: pr => { stuckFree = Math.max(0, stuckFree - 1); started.push(pr); return { ok: true, token: `tok-${pr}`, pid: 9000 + started.length }; },
        release: () => {},
        heartbeat: () => {},
        stop: () => true,
        writeTriage: (pr) => { triaged.push(pr); return true; },
        post: () => 1,
      };
      const body = createReviewLoopBody({ stateRoot: c1Root, card }, deps);
      const memory = fileAgentMemory(c1Root, card.id, card.supervisor);
      const brain = makeBrainLlm(c1Prompts);
      const ports: AgentPorts = {
        memory,
        post: () => 1,
        beat: () => {},
        llm: null,
        elanOrgans: (existence: string): ElanOrganDeps => ({
          agentId: 'review-loop',
          existence,
          brain: () => brain,
          contract: {
            write: (f) => writeContractFile(c1Root, f),
            missing: (row) => appendJsonl(missingOrgansPath(c1Root), row),
          },
        }),
      };

      // Tick 1 at T0: reclaim fails transiently, settle(44480, 44429) and remaining waits stay open; record first breach mark
      await supervisorTick(card, body, ports, T0);
      // Wait 567m with no actions while free=0 & 56 waits remain (make settled already recorded? Even if settled was already done at T0,
      // at T0+40m..T0+567m no review/settle succeeds and reclaimFail=false opens brain on the 567m breach!).
      const t567 = new Date(T0.getTime() + 567 * MIN);
      reclaimFail = false;
      const tick2 = await supervisorTick(card, body, ports, t567);
      if (c1Prompts.length === 0 || !c1Prompts[0]!.includes('- slot-reclaim ')) {
        return fail('c1-table-missing-slot-reclaim', `prompts=${c1Prompts.length} first=${(c1Prompts[0] ?? '').slice(0, 260)}`);
      }
      if (!tick2.report.acted.includes('slot-reclaim:review-acp-slots')) {
        return fail('c1-slot-reclaim-did-not-run', JSON.stringify(tick2.report.acted));
      }
      if (readMissingOrgans(c1Root).some(m => m.source === 'brain' && m.organ === 'slot-reclaim')) {
        return fail('c1-brain-still-named-slot-reclaim', JSON.stringify(readMissingOrgans(c1Root)));
      }
      // Tick 3 at T0 + 569m: free=4 now -> reviews start (started.length == 4) and review_waiting drops!
      const tick3 = await supervisorTick(card, body, ports, new Date(T0.getTime() + 569 * MIN));
      if ((tick3.report.kpi ?? 999) >= (tick2.report.kpi ?? 0) || started.length !== cap) {
        return fail('c1-kpi-did-not-move', JSON.stringify({ kpi2: tick2.report.kpi, kpi3: tick3.report.kpi, started: started.length }));
      }
      if (!elanContractPath(c1Root, 'review-loop')) {
        return fail('c1-contract-missing', 'no contract path');
      }

      // E1 (pinned negative): without slot-reclaim in choices during same running=0 & free=0 & waiting=58 breach -> brain names missing-organ slot-reclaim
      const e1Root = join(ctx.universeRoot, `e1-s${seed}`);
      const e1Prompts: string[] = [];
      const e1Brain = makeBrainLlm(e1Prompts);
      const e1Spec: ElanResidentSpec = {
        selfCheck: { afterMin: 30 },
        brain: { model: 'fake-elan-brain', perHourMax: 2, timeoutSec: 90, picksMax: 1 },
        contract: { organs: { review_waiting: ['review', 'settle', 'waiver-card', 'over-cap-note'] }, silenceBusEveryMin: 60, activationGraceMin: 30, repairTo: 'RUN-DOCTOR' },
      };
      const e1Deps: ElanOrganDeps = {
        agentId: 'review-loop',
        existence: '리뷰 루프 — 진행 0 빈 슬롯 0 고착',
        brain: () => e1Brain,
        contract: { write: f => writeContractFile(e1Root, f), missing: row => appendJsonl(missingOrgansPath(e1Root), row) },
      };
      const e1Facet = {
        demand: 58,
        demandLine: '진행 0 · 빈 슬롯 0 · 대기 58',
        choices: [],
        declined: { review: 'no free review slots (running=0 · waiting=58)', settle: 'no finished run to settle', 'waiver-card': 'none', 'over-cap-note': 'none' },
      };
      await runPulseElan(e1Spec, e1Deps, {
        agentId: 'review-loop', address: 'REVIEW-LOOP', supervisor: 'OP', now: T0,
        kpi: { name: 'review_waiting', target: 0, dir: 'at_most', unit: '건' },
        value: 58, facts: ['진행 0 · 빈 슬롯 0 · 대기 58'], facet: e1Facet, acted: {}, actions: ['review', 'settle', 'waiver-card', 'over-cap-note'],
      }, e1Root);
      await runPulseElan(e1Spec, e1Deps, {
        agentId: 'review-loop', address: 'REVIEW-LOOP', supervisor: 'OP', now: t567,
        kpi: { name: 'review_waiting', target: 0, dir: 'at_most', unit: '건' },
        value: 58, facts: ['진행 0 · 빈 슬롯 0 · 대기 58'], facet: e1Facet, acted: {}, actions: ['review', 'settle', 'waiver-card', 'over-cap-note'],
      }, e1Root);
      const e1Missing = readMissingOrgans(e1Root).filter(m => m.source === 'brain' && m.organ === 'slot-reclaim');
      if (e1Missing.length !== 1) {
        return fail('e1-pinned-negative', `expected pinned missing-organ slot-reclaim, got ${JSON.stringify(e1Missing)}`);
      }

      // U1 (real ReviewSlotLedger orphan recovery): 58 + seed waiting PRs blocked behind orphan REVIEW-LOOP slots (< 15m heartbeat, pid dead)
      const u1Root = join(ctx.universeRoot, `u1-s${seed}`);
      const u1Slots = join(u1Root, 'slots');
      mkdirSync(u1Slots, { recursive: true });
      let u1Now = T0.getTime();
      const orphanLedger = new ReviewSlotLedger({
        root: u1Slots, stateRoot: u1Root, capOverride: () => 2, now: () => u1Now, host: 'sim-host', pid: 888888, pidAlive: () => false,
      });
      orphanLedger.acquire({ pr: '41001', head: headOf(41001), seat: 'REVIEW-LOOP', engine: 'terra' });
      orphanLedger.acquire({ pr: '41002', head: headOf(41002), seat: 'REVIEW-LOOP', engine: 'claude-acp' });
      const u1Live = liveReviewLoopDeps({ stateRoot: u1Root, card }, { slotRoot: u1Slots, reviewCap: () => 2, now: () => u1Now });
      const u1Waits = Array.from({ length: 58 + seed }, (_, i) => ({ pr: 46000 + i, head: headOf(46000 + i) }));
      const u1Started: number[] = [];
      const u1Body = createReviewLoopBody({ stateRoot: u1Root, card }, {
        ...u1Live,
        authorFamilies: () => ['sim-family'],
        identityKey: () => null,
        sameIdentity: (_pr, a, b) => a === b,
        landQueueP0: () => new Set(),
        overCap: () => null,
        landRows: () => u1Waits.map((w, i) => ({ at: new Date(u1Now - (60 - i) * MIN).toISOString(), pr: w.pr, head: w.head, event: 'decision', cls: 'review-required' })),
        decide: pr => ({ pr, primary: 'terra', reviewer: 'terra', order: ['terra'], fallback: [], blocked: {}, claudeAccount: null, env: {}, slot: 0, total: 1, fingerprint: '', line: 'terra' }),
        result: () => null,
        start: pr => { u1Started.push(pr); return { ok: true, token: `u1-${pr}`, pid: 7700 + pr }; },
        post: () => 1,
      });
      const u1Mem = fileAgentMemory(u1Root, card.id, card.supervisor);
      const u1Prompts: string[] = [];
      const u1Ports: AgentPorts = {
        memory: u1Mem, post: () => 1, beat: () => {}, llm: null,
        elanOrgans: (existence: string): ElanOrganDeps => ({
          agentId: 'review-loop', existence, brain: () => makeBrainLlm(u1Prompts),
          contract: { write: f => writeContractFile(u1Root, f), missing: row => appendJsonl(missingOrgansPath(u1Root), row) },
        }),
      };
      const u1Tick1 = await supervisorTick(card, u1Body, u1Ports, new Date(u1Now));
      if (!u1Tick1.report.acted.includes('slot-reclaim:review-acp-slots') || u1Live.freeSlots() !== 2) {
        return fail('u1-orphan-reclaim-failed', JSON.stringify({ acted: u1Tick1.report.acted, free: u1Live.freeSlots() }));
      }
      u1Now += 2 * MIN;
      const u1Tick2 = await supervisorTick(card, u1Body, u1Ports, new Date(u1Now));
      if (u1Started.length !== 2 || readMissingOrgans(u1Root).some(m => m.source === 'brain' && m.organ === 'slot-reclaim')) {
        return fail('u1-review-resume-failed', JSON.stringify({ started: u1Started, kpi: u1Tick2.report.kpi }));
      }

      return { ok: true };
    },
  },
];
