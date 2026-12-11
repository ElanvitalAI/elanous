import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  appendJsonl, elanContractPath, missingOrgansPath, pickOutcomesPath, readMissingOrgans, writeContractFile,
  type ElanContractFile, type ElanOrganDeps, type ElanResidentSpec, type PickOutcome,
} from '../../../kit/elan-resident/index.js';
import { runListedElan, scaleOrganRun, writeScaleOrganFile } from '../../../kit/elan-resident/declared.js';
import { lintAgentDir, type AgentKpi } from '../../../loop-agent/v3/agent-yaml.js';
import { observeYellowHold, YELLOW_HOLD_ORGAN_FILE } from '../../../loop-agent/v3/yellow-hold-observe.js';
import type { VoiceLlm } from '../../../loop-agent/runtime.js';
import type { SimWorldScenario, SimWorldScenarioOutcome } from '../types.js';

const ID = 'GOAL-ELAN-GAP-JUDGE-BUTLER-34A0288CCDC72B03-PROOF';
const REPO = join(import.meta.dir, '..', '..', '..', '..');
const T0 = new Date('2026-12-09T00:16:14.000Z');
const ONE_MIN_MS = 60_000;
const at = (m: number): Date => new Date(T0.getTime() + m * ONE_MIN_MS);
const fail = (reason: string, diff: string): SimWorldScenarioOutcome => ({ ok: false, reason, diff });

function writeSnapshot(home: string, now: Date, greens: number, holds: ReadonlyArray<{ id: string; state: string; owner: string; cells: string[]; reason: string; expiresAt: string }>, seed: number): void {
  const iso = now.toISOString();
  const heldCell = `C-HELD-S${seed}`;
  const signCell = `C-SIGN-S${seed}`;
  const unindexedCell = `C-UNINDEXED-S${seed}`;
  const holdActive = holds.some(h => h.cells.includes(heldCell) && h.state === 'active');
  writeFileSync(join(home, 'last-tick.json'), JSON.stringify({
    at: iso,
    kpi: { greensLastHour: greens, judgeQueueMedianWaitMin: holdActive ? 22 : 6, frozenHands: holdActive ? 1 : 0 },
    queue: greens < 10
      ? [
          { cell: signCell, reason: 'signable', why: 'same-head receipt + focused exit 0' },
          { cell: heldCell, reason: holdActive ? 'held' : 'signable', why: holdActive ? `blocked by ${holds[0]?.id}` : 'hold cleared' },
        ]
      : [],
    scaleQueue: [],
  }));
  writeFileSync(join(home, 'last-scale.json'), JSON.stringify({ at: iso, successRatio: greens < 10 ? 0.9 : 1, queued: 0, capsules: 0 }));
  writeFileSync(join(home, 'holds.json'), JSON.stringify(holds));
  writeFileSync(join(home, 'yellow-cells.json'), JSON.stringify(
    greens < 10 ? [{ id: unindexedCell, status: 'yellow', doneCriterion: 'bun test -t proof' }] : [],
  ));
  writeScaleOrganFile(home, scaleOrganRun({ at: iso, executed: 0, signed: 0, failed: 0, queued: 0, receipts: [], causesTop: 3 }));
}

function makeDeps(root: string, prompts: string[]): ElanOrganDeps {
  const brainLlm = (): VoiceLlm => ({
    async complete(_sys, user) {
      prompts.push(user);
      const hasTableAction = !user.includes('## 고를 수 있는 것\n(없음)') && user.includes('yellow-hold-observer');
      const hasObs = !user.includes('## 관측\n(없음)') && user.includes('노랑 칸');
      if (hasTableAction && hasObs) {
        const match = /- yellow-hold-observer (\S+)/u.exec(user);
        const target = match?.[1] ?? 'board:yellow-hold';
        return {
          text: JSON.stringify({
            picks: [{ action: 'yellow-hold-observer', target, why: '노랑 칸·주인 없는 HOLD·capsule-scale 대상 포착 및 해소' }],
            missing: [],
          }),
          model: 'sim-brain-high',
        };
      }
      return {
        text: JSON.stringify({
          picks: [],
          missing: [{
            organ: 'yellow-hold-observer',
            why: 'greens_per_hour 3 수요에도 191분간 행동이 0이고 관측·고를 수 있는 것·capsule-scale 대상이 모두 비어 있어, 노랑 칸·주인 없는 HOLD·capsule-scale 대상을 포착할 관측 기관이 필요합니다.',
          }],
        }),
        model: 'sim-brain-high',
      };
    },
  });
  return {
    agentId: 'judge-butler',
    existence: '완료 조건을 채운 노랑 칸을 초록으로 서명하고, 주인 없는 HOLD 에 손이 멈추지 않게 한다',
    brain: brainLlm,
    contract: {
      write: f => writeContractFile(root, f),
      missing: row => appendJsonl(missingOrgansPath(root), row),
      outcome: row => appendJsonl(pickOutcomesPath(root, 'judge-butler'), row),
    },
    build: () => null,
  };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: ID,
    title: 'ELAN-GAP-JUDGE-BUTLER-34A0288CCDC72B03: replays 191m greens_per_hour 3 breach, offers yellow-hold-observer in table, moves KPI, brain stops naming missing organ',
    async run(ctx) {
      // E1 (negative / pinned control): table has NO yellow-hold-observer row and observations are empty → brain names missing yellow-hold-observer, KPI pinned at 3.
      const e1Root = join(ctx.universeRoot, `e1-s${ctx.seed}`);
      const e1Home = join(e1Root, 'loop-agents', 'judge-butler');
      mkdirSync(e1Home, { recursive: true });
      const e1Prompts: string[] = [];
      const e1Spec: ElanResidentSpec = {
        selfCheck: { afterMin: 30 },
        brain: { model: 'brain-high', perHourMax: 2, timeoutSec: 90, picksMax: 1 },
        contract: {
          organs: { greens_per_hour: ['capsule-scale'] },
          graphOrgans: { 'capsule-scale': { graph: 'judge-butler', file: 'organs/capsule-scale.json' } },
          silenceBusEveryMin: 60, activationGraceMin: 30, repairTo: 'RUN-DOCTOR',
        },
      };
      const e1Kpis: AgentKpi[] = [{ name: 'greens_per_hour', dir: 'at_least', target: 10, unit: '/h', ref: null, from: 'kpi.greensLastHour' }];
      const e1Deps = makeDeps(e1Root, e1Prompts);
      const initialHolds = [{ id: `H-UNOWNED-S${ctx.seed}`, state: 'active', owner: '', cells: [`C-HELD-S${ctx.seed}`], reason: 'ownerless hold', expiresAt: at(360).toISOString() }];
      writeSnapshot(e1Home, at(0), 3, initialHolds, ctx.seed);
      const e1MaxAgeMin = 60; // 출처: test E1 window (equals judge-butler policy elan_kpi_max_age_min)
      await runListedElan({ agentId: 'judge-butler', address: 'JUDGE-BUTLER', supervisor: 'OP', stateRoot: e1Root, home: e1Home, now: at(0), spec: e1Spec, kpis: e1Kpis, actions: ['mail'], ran: [{ node: 'tick', outcome: 'ok' }], maxAgeMin: e1MaxAgeMin, deps: e1Deps });
      writeSnapshot(e1Home, at(191), 3, initialHolds, ctx.seed);
      const e1Res = await runListedElan({ agentId: 'judge-butler', address: 'JUDGE-BUTLER', supervisor: 'OP', stateRoot: e1Root, home: e1Home, now: at(191), spec: e1Spec, kpis: e1Kpis, actions: ['mail'], ran: [{ node: 'tick', outcome: 'ok' }], maxAgeMin: e1MaxAgeMin, deps: e1Deps });
      const e1Missing = readMissingOrgans(e1Root);
      if (!e1Missing.some(r => r.organ === 'yellow-hold-observer' && r.source === 'brain')) return fail('e1-missing-organ', JSON.stringify(e1Missing));
      if (e1Res?.kpi !== 3 || (e1Res?.picks ?? []).length !== 0) return fail('e1-not-pinned', JSON.stringify(e1Res));

      // C1 + U1 (real compiled judge-butler agent.yaml + shared yellow-hold.observe kind + runListedElan).
      const linted = lintAgentDir(join(REPO, 'graphs', 'loop-agents', 'judge-butler'), { triggersDir: join(REPO, 'graphs', 'triggers') });
      if (!linted.ok || !linted.compiled) return fail('lint-judge-butler', JSON.stringify(linted.errors));
      const compiled = linted.compiled;
      const kpiMaxAgeMin = compiled.policies.elan_kpi_max_age_min!;
      if (!compiled.actions.some(a => a.id === 'yellow-hold-observer')) return fail('missing-action-decl', JSON.stringify(compiled.actions.map(a => a.id)));
      if (!compiled.body.nodes.some(n => n.kind === 'yellow-hold.observe')) return fail('missing-node-kind', JSON.stringify(compiled.body.nodes));
      if (!compiled.elan?.contract?.organs.greens_per_hour?.includes('yellow-hold-observer')) return fail('missing-contract-organ', JSON.stringify(compiled.elan?.contract));

      const root = join(ctx.universeRoot, `c1-s${ctx.seed}`);
      const home = join(root, 'loop-agents', 'judge-butler');
      mkdirSync(home, { recursive: true });
      const prompts: string[] = [];
      const deps = makeDeps(root, prompts);
      let greens = 3;
      let holds = [...initialHolds];

      // Tick 1 (T0): breach begins, observer writes organ file with facts + table choices.
      writeSnapshot(home, at(0), greens, holds, ctx.seed);
      await runListedElan({ agentId: 'judge-butler', address: compiled.address, supervisor: 'OP', stateRoot: root, home, now: at(0), spec: compiled.elan, kpis: compiled.kpis, actions: compiled.actions.map(a => a.id), ran: [{ node: 'tick', outcome: 'ok' }], maxAgeMin: kpiMaxAgeMin, deps });
      if (!existsSync(join(home, YELLOW_HOLD_ORGAN_FILE))) return fail('organ-file-missing', YELLOW_HOLD_ORGAN_FILE);

      // Tick 2 (T191): 191 min later, still greens_per_hour 3; brain sees populated observations & table and picks yellow-hold-observer, no missing organ.
      writeSnapshot(home, at(191), greens, holds, ctx.seed);
      const t2 = await runListedElan({ agentId: 'judge-butler', address: compiled.address, supervisor: 'OP', stateRoot: root, home, now: at(191), spec: compiled.elan, kpis: compiled.kpis, actions: compiled.actions.map(a => a.id), ran: [{ node: 'tick', outcome: 'ok' }], maxAgeMin: kpiMaxAgeMin, deps });
      if (prompts.length !== 1) return fail('brain-turn-count', `got ${prompts.length}`);
      const p0 = prompts[0]!;
      if (p0.includes('## 관측\n(없음)') || p0.includes('## 고를 수 있는 것\n(없음)')) return fail('prompt-still-empty', p0);
      if (!p0.includes('노랑 칸') || !p0.includes('주인 없는 HOLD') || !p0.includes('- yellow-hold-observer')) return fail('prompt-missing-rows', p0);
      if (!t2?.picks.some(p => p.startsWith('yellow-hold-observer '))) return fail('pick-not-chosen', JSON.stringify(t2?.picks));
      if (readMissingOrgans(root).some(r => r.organ === 'yellow-hold-observer' && r.source === 'brain')) return fail('brain-still-named-missing', JSON.stringify(readMissingOrgans(root)));

      // Tick 3 (T192): yellow-hold.observe executes stored brain pick, lifting ownerless HOLD & moving greens_per_hour 3 → 11 (≥ 10).
      const exec = await observeYellowHold({
        agentId: 'judge-butler',
        graph: 'judge-butler',
        supervisor: 'OP',
        stateRoot: root,
        home,
        now: at(192),
        maxAgeMin: kpiMaxAgeMin,
        lastTick: JSON.parse(readFileSync(join(home, 'last-tick.json'), 'utf8')),
        lastScale: JSON.parse(readFileSync(join(home, 'last-scale.json'), 'utf8')),
        holds,
        yellowCells: [{ id: `C-UNINDEXED-S${ctx.seed}`, status: 'yellow', doneCriterion: 'bun test -t proof' }],
        doors: {
          liftHold: id => { holds = holds.filter(h => h.id !== id); greens = 11; return true; },
          enqueueScale: () => { greens = 11; return true; },
          onScan: () => true,
        },
        writeFile: false,
      });
      if (exec.summary.executedPicks !== 1 || greens !== 11) return fail('pick-did-not-move-kpi', JSON.stringify({ exec: exec.summary, greens }));
      writeSnapshot(home, at(192), greens, holds, ctx.seed);
      // Merge the pick execution result onto the T192 organ pass.
      const finalOrgan = { ...exec.organ, at: at(192).toISOString() };
      writeFileSync(join(home, YELLOW_HOLD_ORGAN_FILE), JSON.stringify(finalOrgan));

      const t3 = await runListedElan({ agentId: 'judge-butler', address: compiled.address, supervisor: 'OP', stateRoot: root, home, now: at(192), spec: compiled.elan, kpis: compiled.kpis, actions: compiled.actions.map(a => a.id), ran: [{ node: 'tick', outcome: 'ok' }], maxAgeMin: kpiMaxAgeMin, deps });
      const contract = JSON.parse(readFileSync(elanContractPath(root, 'judge-butler'), 'utf8')) as ElanContractFile;
      if (t3?.kpi !== 11 || contract.kpi.defects !== 0) return fail('kpi-not-recovered', JSON.stringify({ t3, contract: contract.kpi }));
      if (existsSync(pickOutcomesPath(root, 'judge-butler'))) {
        const outcomes = readFileSync(pickOutcomesPath(root, 'judge-butler'), 'utf8').trim().split('\n').map(l => (JSON.parse(l) as PickOutcome).result);
        if (!outcomes.includes('done')) return fail('outcome-not-done', JSON.stringify(outcomes));
      }
      return { ok: true };
    },
  },
];
