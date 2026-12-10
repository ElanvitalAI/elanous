// SIM-WORLD supervisors · GOAL-ELAN-GAP-DSP-DBA2C892D719345E-PROOF
// Replays «멈춘 손이 6개(일하는 손 6, 비율 0.5)인데 DSP가 멈춘 손을 복구·회수할 기관이 없음» through the REAL DSP body + agent.yaml:
//   C1: DSP's closed choice table offers recover-stalled-hand for stalled hands (both held-cell & cell-less), executes recovery
//       to move working_hands_ratio (0.5 -> 1.0), and the brain stops naming recover-stalled-hand.
//   E1: Pinned negative — when a table lacks recover-stalled-hand during the same 0.5 breach, the brain names missing-organ recover-stalled-hand.
//   U1: Seeded synthetic breach with mixed cell-holding / cell-less stalled hands & zero ready cells still offers and executes recover-stalled-hand.
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { loadCard } from '../../../loop-agent/card.js';
import { fileAgentMemory } from '../../../loop-agent/memory.js';
import type { AgentPorts, VoiceLlm } from '../../../loop-agent/runtime.js';
import { createBody, type Cell, type DspDeps, type Hand } from '../../../loop-agent/bodies/hand-steward.js';
import { supervisorTick } from '../../../loop-agent/v3/supervisor.js';
import {
  appendJsonl,
  elanContractPath,
  missingOrgansPath,
  readMissingOrgans,
  valueReading,
  writeContractFile,
  type ElanContractFile,
  type ElanOrganDeps,
  type ElanResidentSpec,
} from '../../../kit/elan-resident/index.js';
import { runPulseElan } from '../../../kit/elan-resident/pulse.js';
import { buildWorkerCensus } from '../../../worker/census.js';
import type { SimWorldScenario, SimWorldScenarioContext, SimWorldScenarioOutcome } from '../types.js';

const T0 = new Date('2026-12-09T09:00:00.000Z');
const MIN = 60_000;
const fail = (reason: string, diff: string): SimWorldScenarioOutcome => ({ ok: false, reason, diff });

const PROFILE_POLICY = {
  brains: [{ match: 'sim-model', family: 'sim-family', billing: 'subscription' as const, pacedBy: 'own-window' as const }],
  unknownBrain: { billing: 'metered' as const, pacedBy: 'active-pool' as const },
  heartbeatStaleMin: 15,
  assignable: [{ body: 'hand' as const, familyPrefix: null }],
};

function makeBrainLlm(seenPrompts: string[]): VoiceLlm {
  return {
    async complete(_sys, user) {
      seenPrompts.push(user);
      const line = user.split('\n').find(l => l.startsWith('- recover-stalled-hand '));
      if (line) {
        const rest = line.slice('- recover-stalled-hand '.length);
        const target = rest.split(/\s+/u)[0]!;
        return {
          model: 'fake-elan-brain',
          text: JSON.stringify({
            picks: [{ action: 'recover-stalled-hand', target, why: 'recover stalled hand to restore working_hands_ratio' }],
            missing: [],
          }),
        };
      }
      const isPeriodicCalm = user.includes('periodic:');
      if (isPeriodicCalm) {
        return { model: 'fake-elan-brain', text: JSON.stringify({ picks: [], missing: [] }) };
      }
      return {
        model: 'fake-elan-brain',
        text: JSON.stringify({
          picks: [],
          missing: [{
            organ: 'recover-stalled-hand',
            why: '멈춘 손이 6개(일하는 손 6, 비율 0.5)인데 DSP가 멈춘 손을 복구·회수할 기관이 없음',
          }],
        }),
      };
    },
  };
}

function makeScenarioWorld(opts: {
  root: string;
  stalledHoldCount: number;
  seed: number;
  prompts: string[];
}) {
  const stalled = Array.from({ length: 6 }, (_, i) => `HAND-S${opts.seed}-${i + 1}`);
  const working = Array.from({ length: 6 }, (_, i) => `HAND-W${opts.seed}-${i + 1}`);
  const stalledSet = new Set(stalled);
  const cells: Cell[] = [
    ...stalled.slice(0, opts.stalledHoldCount).map((s, i) => ({
      id: `STALL-CELL-${opts.seed}-${i + 1}`,
      title: `stalled held ${i + 1}`,
      status: 'yellow' as const,
      priority: 'P0' as const,
      owner: s,
      paths: [],
    })),
    ...working.map((s, i) => ({
      id: `WORK-CELL-${opts.seed}-${i + 1}`,
      title: `working cell ${i + 1}`,
      status: 'yellow' as const,
      priority: 'P1' as const,
      owner: s,
      paths: [],
    })),
  ];
  const unclaimed: string[] = [];
  const woken: string[] = [];
  const deps: DspDeps = {
    readHands: () => [
      ...stalled.map((s, i): Hand => {
        const held = stalledSet.has(s) && i < opts.stalledHoldCount ? `STALL-CELL-${opts.seed}-${i + 1}` : undefined;
        return { seat: s, state: stalledSet.has(s) ? 'working' : 'idle', ...(held ? { cell: held } : {}), since: T0.getTime() - 25 * MIN };
      }),
      ...working.map((s, i): Hand => ({
        seat: s,
        state: 'working',
        cell: `WORK-CELL-${opts.seed}-${i + 1}`,
        since: T0.getTime() - 10 * MIN,
      })),
    ],
    readCells: () => ({ version: '0.4.10', cells: cells.map(c => ({ ...c })) }),
    readHints: () => ({}),
    hint: () => {},
    unhint: () => false,
    modelFor: () => ({ line: 'model: easy', tier: 'easy' }),
    post: (_k, _t) => 1000 + woken.length,
    wake: (seat) => {
      stalledSet.delete(seat.toUpperCase());
      woken.push(seat.toUpperCase());
      return 'woke';
    },
    unclaim: (cell, seat) => {
      const targetCell = cells.find(c => c.id === cell && c.owner?.toUpperCase() === seat.toUpperCase());
      if (!targetCell) return false;
      delete (targetCell as { owner?: string }).owner;
      unclaimed.push(`${cell}@${seat.toUpperCase()}`);
      return true;
    },
    readCensus: (now) => buildWorkerCensus({
      hands: [
        ...stalled.map((seat, i) => ({
          seat,
          home: 'OP',
          state: (stalledSet.has(seat) ? 'working' : 'idle') as 'working' | 'idle',
          ...(stalledSet.has(seat) && i < opts.stalledHoldCount ? { cell: `STALL-CELL-${opts.seed}-${i + 1}` } : {}),
          model: 'sim-model-1',
          stalled: stalledSet.has(seat),
        })),
        ...working.map((seat, i) => ({
          seat,
          home: 'OP',
          state: 'working' as const,
          cell: `WORK-CELL-${opts.seed}-${i + 1}`,
          model: 'sim-model-1',
        })),
      ],
      discovery: null,
      registry: [],
      policy: PROFILE_POLICY,
      census: null,
      now: now.getTime(),
    }),
    writeWorkingHands: (row) => {
      workingHistory.push(row.kpi.working_hands_ratio);
    },
  };
  const workingHistory: Array<number | null> = [];
  const card = loadCard('dsp');
  const memory = fileAgentMemory(opts.root, card.id, card.supervisor);
  const llm = makeBrainLlm(opts.prompts);
  const ports: AgentPorts = {
    memory,
    post: () => 1,
    beat: () => {},
    llm: null,
    elanOrgans: (existence: string): ElanOrganDeps => ({
      agentId: 'dsp',
      existence,
      brain: () => llm,
      contract: {
        write: (f) => writeContractFile(opts.root, f),
        missing: (row) => appendJsonl(missingOrgansPath(opts.root), row),
      },
    }),
  };
  const body = createBody({ stateRoot: opts.root, card }, deps);
  return { card, body, ports, deps, unclaimed, woken, stalled, stalledSet, workingHistory };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'GOAL-ELAN-GAP-DSP-DBA2C892D719345E-PROOF',
    title: '6 stalled + 6 working (ratio 0.5) → DSP offers & executes recover-stalled-hand, moves working_hands_ratio, brain stops naming it',
    async run(ctx: SimWorldScenarioContext): Promise<SimWorldScenarioOutcome> {
      const seed = ctx.seed || 1;
      // C1 + U1: 6 stalled (mixed held-cell + cell-less based on seed) + 6 working => working_hands_ratio = 0.5
      const c1Root = join(ctx.universeRoot, `c1-s${seed}`);
      const c1Prompts: string[] = [];
      const w = makeScenarioWorld({ root: c1Root, stalledHoldCount: (seed % 5) + 1, seed, prompts: c1Prompts });

      // Tick 1: ratio = 0.5 (6 working, 6 stalled); DSP offers recover-stalled-hand and recovers all 6 stalled hands
      const tick1 = await supervisorTick(w.card, w.body, w.ports, T0);
      const recoveredActs = tick1.report.acted.filter(a => a.startsWith('recover-stalled-hand:'));
      if (recoveredActs.length !== 6) {
        return fail('c1-acted-count', `expected 6 recover-stalled-hand actions, got ${JSON.stringify(tick1.report.acted)}`);
      }
      if (w.stalledSet.size !== 0) {
        return fail('c1-stalled-remaining', `expected 0 stalled after recovery, got ${w.stalledSet.size}`);
      }
      if (w.workingHistory[0] !== 0.5) {
        return fail('c1-initial-ratio', `expected initial working_hands_ratio 0.5, got ${JSON.stringify(w.workingHistory)}`);
      }

      // Tick 2 (after periodic_every_min): stalled=0, ratio lifted (> 0.5) as recovered hands become idle / re-assignable; brain never names recover-stalled-hand
      await supervisorTick(w.card, w.body, w.ports, new Date(T0.getTime() + 65 * MIN));
      if (typeof w.workingHistory[1] !== 'number' || w.workingHistory[1] <= 0.5) {
        return fail('c1-recovered-ratio', `expected lifted working_hands_ratio > 0.5, got ${JSON.stringify(w.workingHistory)}`);
      }
      const contractPath = elanContractPath(c1Root, 'dsp');
      if (!existsSync(contractPath)) {
        return fail('c1-no-contract', 'missing elan-contract.json for dsp');
      }
      const contract = JSON.parse(readFileSync(contractPath, 'utf8')) as ElanContractFile;
      if (contract.records.some(r => r.kind === 'missing-organ' && r.organ === 'recover-stalled-hand')) {
        return fail('c1-missing-organ-recorded', JSON.stringify(contract.records));
      }
      const missingRows = readMissingOrgans(c1Root).filter(m => m.organ === 'recover-stalled-hand');
      if (missingRows.length > 0) {
        return fail('c1-brain-still-named-recover', JSON.stringify(missingRows));
      }

      // E1 (pinned negative): same 0.5 working_hands_ratio breach when a closed table has NO recover-stalled-hand row → brain names missing-organ recover-stalled-hand
      const e1Root = join(ctx.universeRoot, `e1-s${seed}`);
      const e1Prompts: string[] = [];
      const e1Brain = makeBrainLlm(e1Prompts);
      const e1Spec: ElanResidentSpec = {
        selfCheck: { afterMin: 10 },
        brain: { model: 'fake-elan-brain', perHourMax: 6, timeoutSec: 30, picksMax: 2, periodicEveryMin: 60, outcomesKept: 10, noEffectExcludeAfter: 2 },
        contract: { organs: { working_hands_ratio: ['assign', 'claim-for', 'unclaim', 'release-unhealthy-lease', 'requeue-stalled-hand'] }, silenceBusEveryMin: 60, activationGraceMin: 20, repairTo: 'RUN-DOCTOR' },
      };
      const e1Deps: ElanOrganDeps = {
        agentId: 'dsp',
        existence: '배정자 — 멈춘 손 6개(일하는 손 6, 비율 0.5)',
        brain: () => e1Brain,
        contract: { write: (f) => writeContractFile(e1Root, f), missing: (row) => appendJsonl(missingOrgansPath(e1Root), row) },
      };
      const e1Facet = {
        demand: 0.5,
        demandLine: 'stalled 6 · working 6 · ratio 0.5',
        choices: [],
        kpi: { name: 'working_hands_ratio', dir: 'at_least' as const, target: 0.8, value: 0.5, unit: '비율' },
        kpis: [{ name: 'working_hands_ratio', dir: 'at_least' as const, target: 0.8, reading: valueReading(0.5) }],
      };
      await runPulseElan(e1Spec, e1Deps, {
        agentId: 'dsp', address: 'DSP', supervisor: 'OP', now: T0,
        kpi: { name: 'working_hands_ratio', target: 0.8, dir: 'at_least', unit: '비율' },
        value: 0.5, facts: ['일하는 손 비율 0.5 (일 6 · 멈춤 6 · 목표 0.8)'], facet: e1Facet, acted: {}, actions: [],
      }, e1Root);
      await runPulseElan(e1Spec, e1Deps, {
        agentId: 'dsp', address: 'DSP', supervisor: 'OP', now: new Date(T0.getTime() + 15 * MIN),
        kpi: { name: 'working_hands_ratio', target: 0.8, dir: 'at_least', unit: '비율' },
        value: 0.5, facts: ['일하는 손 비율 0.5 (일 6 · 멈춤 6 · 목표 0.8)'], facet: e1Facet, acted: {}, actions: [],
      }, e1Root);
      const e1Missing = readMissingOrgans(e1Root).filter(m => m.source === 'brain' && m.organ === 'recover-stalled-hand');
      if (e1Missing.length !== 1) {
        return fail('e1-pinned-negative', `expected pinned brain missing-organ recover-stalled-hand when table omits it, got ${JSON.stringify(e1Missing)}`);
      }

      // U1 (synthetic world with breach remaining open past after_min so brain runs ON the 0.5 breach itself)
      const u1BreachRoot = join(ctx.universeRoot, `u1-breach-s${seed}`);
      const u1BreachPrompts: string[] = [];
      let postDown = true;
      const u1b = makeScenarioWorld({ root: u1BreachRoot, stalledHoldCount: 2, seed: seed + 200, prompts: u1BreachPrompts });
      const u1bBody = createBody({ stateRoot: u1BreachRoot, card: u1b.card }, {
        ...u1b.deps,
        post: (k, t, b) => {
          if (postDown) throw new Error('mail transient down');
          return u1b.deps.post(k, t, b);
        },
      });
      // Tick 1 at T0: post fails -> no recover-stalled-hand succeeds -> working_hands_ratio 0.5 persists
      await supervisorTick(u1b.card, u1bBody, u1b.ports, T0);
      postDown = false;
      // Tick 2 at T0 + 65m (periodic_every_min elapsed while ratio is still 0.5): invokes brain with live recover-stalled-hand rows in the table, then recovers all 6!
      await supervisorTick(u1b.card, u1bBody, u1b.ports, new Date(T0.getTime() + 65 * MIN));
      if (u1BreachPrompts.length === 0 || !u1BreachPrompts[0]!.includes('- recover-stalled-hand ')) {
        return fail('u1-prompt-missing-recover-row', `prompts=${u1BreachPrompts.length} first=${(u1BreachPrompts[0] ?? '').slice(0, 240)}`);
      }
      if (readMissingOrgans(u1BreachRoot).some(m => m.organ === 'recover-stalled-hand')) {
        return fail('u1-brain-named-recover', JSON.stringify(readMissingOrgans(u1BreachRoot)));
      }
      if (u1b.workingHistory[0] !== 0.5 || u1b.stalledSet.size !== 0) {
        return fail('u1-did-not-recover', `history=${JSON.stringify(u1b.workingHistory)} stalled=${u1b.stalledSet.size}`);
      }

      return { ok: true };
    },
  },
];
