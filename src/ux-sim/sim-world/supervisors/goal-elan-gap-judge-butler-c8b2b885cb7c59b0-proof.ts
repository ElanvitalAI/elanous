// SIM-WORLD supervisors · GOAL-ELAN-GAP-JUDGE-BUTLER-C8B2B885CB7C59B0-PROOF
// Replays «117분 동안 행동 0(acted-0)과 greens_per_hour 0 상태이며 REVIEW-LOOP에 review_waiting=17이 있으나 고를 수 있는 것에
// 완료 조건 충족 노랑 칸 초록 서명이나 주인 없는 [HOLD 판정 기관이 없다]»:
//   C1: real judge-butler/agent.yaml + yellow-green.judge node kind + runListedElan populates yellow-green-judge in the Elan
//       brain's closed choice table; the brain selects yellow-green-judge (missing: []) and judge-butler moves greens_per_hour > 0.
//   E1: Pinned negative — without yellow-green-judge in the table/organs during the same 117m greens=0 breach, the brain names missing-organ yellow-green-judge.
//   U1: Seeded synthetic breach variant with READY/HOLD items still exposes yellow-green-judge and stops naming it.
import { mkdirSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import type { VoiceLlm } from '../../../loop-agent/runtime.js';
import { lintAgentDir } from '../../../loop-agent/v3/agent-yaml.js';
import { KIND_RUNNERS, runAgentBody } from '../../../loop-agent/v3/kind-runners.js';
import { runYellowGreenJudgeWith } from '../../../loop-agent/v3/yellow-green-judge.js';
import {
  appendJsonl,
  missingOrgansPath,
  readMissingOrgans,
  writeContractFile,
  type ElanContractFile,
  type ElanOrganDeps,
  type ElanResidentSpec,
} from '../../../kit/elan-resident/index.js';
import { runListedElan, scaleOrganRun, writeScaleOrganFile } from '../../../kit/elan-resident/declared.js';
import type { SimWorldScenario, SimWorldScenarioContext, SimWorldScenarioOutcome } from '../types.js';

const T0 = new Date('2026-12-09T04:42:07.061Z');
const MIN = 60_000;
const REPO = resolve(import.meta.dir, '../../../..');
const JB_DIR = join(REPO, 'graphs', 'loop-agents', 'judge-butler');
const TRIGGERS_DIR = join(REPO, 'graphs', 'triggers');
const fail = (reason: string, diff: string): SimWorldScenarioOutcome => ({ ok: false, reason, diff });

function makeBrainLlm(seenPrompts: string[]): VoiceLlm {
  return {
    async complete(_sys, user) {
      seenPrompts.push(user);
      const line = user.split('\n').find(l => l.startsWith('- yellow-green-judge '));
      if (line) {
        const rest = line.slice('- yellow-green-judge '.length);
        const target = rest.split(/\s+/u)[0]!;
        return {
          model: 'fake-elan-brain',
          text: JSON.stringify({
            picks: [{ action: 'yellow-green-judge', target, why: 'sign eligible yellow cells / resolve unowned HOLDs to restore greens_per_hour' }],
            missing: [],
          }),
        };
      }
      return {
        model: 'fake-elan-brain',
        text: JSON.stringify({
          picks: [],
          missing: [{
            organ: 'yellow-green-judge',
            why: '117분 동안 행동 0(acted-0)과 greens_per_hour 0 상태이며 REVIEW-LOOP에 review_waiting=17이 있으나 고를 수 있는 것에 완료 조건 충족 노랑 칸 초록 서명이나 주인 없는 HOLD 판정 기관이 없다',
          }],
        }),
      };
    },
  };
}

function writeReviewLoopTick(stateRoot: string, at: Date, reviewWaiting: number) {
  const rlHome = join(stateRoot, 'loop-agents', 'review-loop');
  mkdirSync(rlHome, { recursive: true });
  writeFileSync(join(rlHome, 'last-tick.json'), JSON.stringify({
    at: at.toISOString(),
    kpi: { reviewWaiting },
  }));
}

function writeButlerTick(home: string, at: Date, opts: { greensLastHour: number; signed?: string[]; notSigned?: Array<{ cell: string; why: string }> }) {
  mkdirSync(home, { recursive: true });
  writeFileSync(join(home, 'last-tick.json'), JSON.stringify({
    at: at.toISOString(),
    signed: opts.signed ?? [],
    notSigned: opts.notSigned ?? [],
    kpi: { greensLastHour: opts.greensLastHour, judgeQueueMedianWaitMin: 18 },
  }));
  writeFileSync(join(home, 'last-scale.json'), JSON.stringify({
    at: at.toISOString(),
    successRatio: 0.9,
  }));
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'GOAL-ELAN-GAP-JUDGE-BUTLER-C8B2B885CB7C59B0-PROOF',
    title: 'acted-0 117m + greens_per_hour=0 + review_waiting=17 → yellow-green.judge offers yellow-green-judge, moves KPI, brain stops naming it',
    async run(ctx: SimWorldScenarioContext): Promise<SimWorldScenarioOutcome> {
      const seed = ctx.seed || 1;
      const linted = lintAgentDir(JB_DIR, { triggersDir: TRIGGERS_DIR });
      const compiled = linted.compiled;
      if (!linted.ok || !compiled?.elan?.contract) {
        return fail('agent-yaml-lint', JSON.stringify(linted.errors));
      }
      if (!compiled.elan.contract.organs.greens_per_hour?.includes('yellow-green-judge')) {
        return fail('organs-missing-ygj', JSON.stringify(compiled.elan.contract.organs));
      }

      // C1: real judge-butler body walk + yellow-green.judge + runListedElan on 117m acted-0 / greens=0 / review_waiting=17
      const c1Root = join(ctx.universeRoot, `c1-s${seed}`);
      const c1Home = join(c1Root, 'loop-agents', 'judge-butler');
      const c1Prompts: string[] = [];
      const c1Contracts: ElanContractFile[] = [];
      const c1Brain = makeBrainLlm(c1Prompts);
      const c1Deps: ElanOrganDeps = {
        agentId: 'judge-butler',
        existence: '판정 집사 — 완료 조건 충족 노랑 칸 초록 서명 및 주인 없는 HOLD 해소',
        brain: () => c1Brain,
        contract: {
          write: (f) => { c1Contracts.push(f); writeContractFile(c1Root, f); },
          missing: (row) => appendJsonl(missingOrgansPath(c1Root), row),
        },
        build: () => null,
      };
      const actions = compiled.actions.map(a => a.id);

      // Walk 1 at T0: greens_per_hour = 0, review_waiting = 17, capsule-scale signed = 0
      writeReviewLoopTick(c1Root, T0, 17);
      writeScaleOrganFile(c1Home, scaleOrganRun({ at: T0.toISOString(), executed: 2, signed: 0, failed: 2, queued: 17, receipts: [], causesTop: 2 }));
      let greensNow = 0;
      const walked1 = await runAgentBody({
        agentId: 'judge-butler',
        stateRoot: c1Root,
        nowMs: T0.getTime(),
        body: compiled.body,
        runners: {
          ...KIND_RUNNERS,
          'judge-butler.tick': async () => {
            writeButlerTick(c1Home, T0, {
              greensLastHour: greensNow,
              notSigned: [{ cell: `CANDIDATE-${seed}-1`, why: 'ready yellow cell awaiting sign verification' }],
            });
            return { summary: { greens: greensNow }, text: 'tick greens=0' };
          },
          'loop-scale-out.ready': async () => ({ summary: null, text: 'wait', outcome: 'wait' }),
        },
      });
      if (walked1.failed || !walked1.runs.some(r => r.kind === 'yellow-green.judge' && r.outcome === 'ok')) {
        return fail('c1-walk1-failed', JSON.stringify(walked1));
      }
      await runListedElan({
        agentId: 'judge-butler', address: compiled.address, supervisor: 'OP',
        stateRoot: c1Root, home: c1Home, now: T0,
        spec: compiled.elan, kpis: compiled.kpis, actions, ran: walked1.runs,
        maxAgeMin: 60, deps: c1Deps,
      });

      // Walk 2 at T0 + 117m (acted-0 >= self_check_after_min=30): brain runs ON the 117m breach and sees yellow-green-judge in table!
      const t117 = new Date(T0.getTime() + 117 * MIN);
      writeReviewLoopTick(c1Root, t117, 17);
      writeScaleOrganFile(c1Home, scaleOrganRun({ at: t117.toISOString(), executed: 2, signed: 0, failed: 2, queued: 17, receipts: [], causesTop: 2 }));
      const walked2 = await runAgentBody({
        agentId: 'judge-butler',
        stateRoot: c1Root,
        nowMs: t117.getTime(),
        body: compiled.body,
        runners: {
          ...KIND_RUNNERS,
          'judge-butler.tick': async () => {
            writeButlerTick(c1Home, t117, {
              greensLastHour: greensNow,
              notSigned: [{ cell: `CANDIDATE-${seed}-1`, why: 'ready yellow cell awaiting sign verification' }],
            });
            return { summary: { greens: greensNow }, text: 'tick greens=0' };
          },
          'loop-scale-out.ready': async () => ({ summary: null, text: 'wait', outcome: 'wait' }),
        },
      });
      const elan2 = await runListedElan({
        agentId: 'judge-butler', address: compiled.address, supervisor: 'OP',
        stateRoot: c1Root, home: c1Home, now: t117,
        spec: compiled.elan, kpis: compiled.kpis, actions, ran: walked2.runs,
        maxAgeMin: 60, deps: c1Deps,
      });
      if (c1Prompts.length === 0 || !c1Prompts[0]!.includes('- yellow-green-judge ')) {
        return fail('c1-table-missing-ygj', `prompts=${c1Prompts.length} first=${(c1Prompts[0] ?? '').slice(0, 260)}`);
      }
      if (!elan2?.picks.some(p => p.startsWith('yellow-green-judge '))) {
        return fail('c1-brain-did-not-pick-ygj', JSON.stringify(elan2));
      }
      if (readMissingOrgans(c1Root).some(m => m.source === 'brain' && m.organ === 'yellow-green-judge')) {
        return fail('c1-brain-still-named-ygj', JSON.stringify(readMissingOrgans(c1Root)));
      }

      // Tick 3 at T0 + 120m: yellow-green.judge executes the green sign -> greens_per_hour lifts (0 -> 12)
      const t120 = new Date(T0.getTime() + 120 * MIN);
      greensNow = 12;
      writeButlerTick(c1Home, t120, { greensLastHour: greensNow, signed: [`CANDIDATE-${seed}-1`, `CANDIDATE-${seed}-2`] });
      const judgeRes = await runYellowGreenJudgeWith({
        readLastTick: (root, id) => JSON.parse(readFileSyncJoin(root, id)),
        readReviewWaiting: () => 0,
      }, { stateRoot: c1Root, agentId: 'judge-butler', nowMs: t120.getTime() });
      if (judgeRes.summary.acted.length < 2 || judgeRes.summary.declined !== null) {
        return fail('c1-execute-failed', JSON.stringify(judgeRes.summary));
      }

      // E1 (pinned negative): legacy table omitting yellow-green-judge during same 117m breach causes brain to name yellow-green-judge
      const e1Root = join(ctx.universeRoot, `e1-s${seed}`);
      const e1Home = join(e1Root, 'loop-agents', 'judge-butler');
      const e1Prompts: string[] = [];
      const e1Brain = makeBrainLlm(e1Prompts);
      const e1Spec: ElanResidentSpec = {
        selfCheck: { afterMin: 30 },
        brain: { model: 'fake-elan-brain', perHourMax: 2, timeoutSec: 90, picksMax: 1 },
        contract: {
          organs: { greens_per_hour: ['capsule-scale'] },
          graphOrgans: { 'capsule-scale': { graph: 'judge-butler', file: 'organs/capsule-scale.json' } },
          silenceBusEveryMin: 60,
          activationGraceMin: 30,
          repairTo: 'RUN-DOCTOR',
        },
      };
      const e1Deps: ElanOrganDeps = {
        agentId: 'judge-butler',
        existence: '판정 집사',
        brain: () => e1Brain,
        contract: { write: f => writeContractFile(e1Root, f), missing: row => appendJsonl(missingOrgansPath(e1Root), row) },
        build: () => null,
      };
      writeButlerTick(e1Home, T0, { greensLastHour: 0 });
      await runListedElan({ agentId: 'judge-butler', address: 'JUDGE-BUTLER', supervisor: 'OP', stateRoot: e1Root, home: e1Home, now: T0, spec: e1Spec, kpis: compiled.kpis, actions: ['mail'], ran: [], maxAgeMin: 60, deps: e1Deps });
      writeButlerTick(e1Home, t117, { greensLastHour: 0 });
      await runListedElan({ agentId: 'judge-butler', address: 'JUDGE-BUTLER', supervisor: 'OP', stateRoot: e1Root, home: e1Home, now: t117, spec: e1Spec, kpis: compiled.kpis, actions: ['mail'], ran: [], maxAgeMin: 60, deps: e1Deps });
      const e1Missing = readMissingOrgans(e1Root).filter(m => m.source === 'brain' && m.organ === 'yellow-green-judge');
      if (e1Missing.length !== 1) {
        return fail('e1-pinned-negative', `expected pinned missing-organ yellow-green-judge, got ${JSON.stringify(e1Missing)}`);
      }

      // U1: synthetic variant with unowned HOLD + waiting review_waiting = 17 + seed
      const u1Root = join(ctx.universeRoot, `u1-s${seed}`);
      const u1Home = join(u1Root, 'loop-agents', 'judge-butler');
      const u1Prompts: string[] = [];
      const u1Brain = makeBrainLlm(u1Prompts);
      const u1Deps: ElanOrganDeps = {
        agentId: 'judge-butler', existence: '판정 집사', brain: () => u1Brain,
        contract: { write: f => writeContractFile(u1Root, f), missing: row => appendJsonl(missingOrgansPath(u1Root), row) },
        build: () => null,
      };
      writeReviewLoopTick(u1Root, T0, 17 + seed);
      writeButlerTick(u1Home, T0, { greensLastHour: 0 });
      await runYellowGreenJudgeWith({
        readLastTick: (root, id) => JSON.parse(readFileSyncJoin(root, id)),
        readReviewWaiting: () => 17 + seed,
        readUnownedHolds: () => [{ id: `HOLD-U1-${seed}`, cell: `CELL-U1-${seed}` }],
      }, { stateRoot: u1Root, agentId: 'judge-butler', nowMs: T0.getTime() });
      await runListedElan({ agentId: 'judge-butler', address: 'JUDGE-BUTLER', supervisor: 'OP', stateRoot: u1Root, home: u1Home, now: T0, spec: compiled.elan, kpis: compiled.kpis, actions, ran: [], maxAgeMin: 60, deps: u1Deps });
      writeButlerTick(u1Home, t117, { greensLastHour: 0 });
      await runYellowGreenJudgeWith({
        readLastTick: (root, id) => JSON.parse(readFileSyncJoin(root, id)),
        readReviewWaiting: () => 17 + seed,
        readUnownedHolds: () => [{ id: `HOLD-U1-${seed}`, cell: `CELL-U1-${seed}` }],
      }, { stateRoot: u1Root, agentId: 'judge-butler', nowMs: t117.getTime() });
      const u1Elan = await runListedElan({ agentId: 'judge-butler', address: 'JUDGE-BUTLER', supervisor: 'OP', stateRoot: u1Root, home: u1Home, now: t117, spec: compiled.elan, kpis: compiled.kpis, actions, ran: [], maxAgeMin: 60, deps: u1Deps });
      if (!u1Elan?.picks.some(p => p.startsWith('yellow-green-judge ')) || readMissingOrgans(u1Root).some(m => m.source === 'brain' && m.organ === 'yellow-green-judge')) {
        return fail('u1-unowned-hold-failed', JSON.stringify({ elan: u1Elan, missing: readMissingOrgans(u1Root) }));
      }

      return { ok: true };
    },
  },
];

function readFileSyncJoin(root: string, id: string): string {
  const { readFileSync } = require('node:fs') as typeof import('node:fs');
  return readFileSync(join(root, 'loop-agents', id, 'last-tick.json'), 'utf8');
}
