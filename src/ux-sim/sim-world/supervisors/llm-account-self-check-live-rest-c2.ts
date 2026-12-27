// LLM-ACCOUNT-SELF-CHECK-LIVE-REST-C2 — BRD next and next-next round pull triggers on yellow-count lower-bound policy key.
// Real path: loadCard('brd') ⊕ rightsTurnSpecOf('brd') ⊕ loadRights('graphs/policies/brd.yaml#rights') ⊕ flowPolicyCard ⊕
// overlayPolicies + phaseCard ⊕ createRightsTurnBody + tickAgent ⊕ loadDirectiveLedger.
// Fakes: situation numbers · boards · LLM · ports (recorded). Literal expectations only.
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { loadCard } from '../../../loop-agent/card.js';
import { fileAgentMemory } from '../../../loop-agent/memory.js';
import { tickAgent, type AgentPorts, type VoiceLlm } from '../../../loop-agent/runtime.js';
import { phaseCard } from '../../../loop-agent/v3/supervisor.js';
import { createRightsTurnBody, flowPolicyCard, rightsTurnSpecOf, type RightsTurnDeps } from '../../../loop-agent/v3/rights-turn-kind.js';
import { loadRights } from '../../../kit/agent-rights/index.js';
import { overlayPolicies } from '../../../kit/op-phase/index.js';
import { liveAgentDefs, livePhasePolicy } from '../../../kit/op-phase/live.js';
import { loadDirectiveLedger } from '../../elan-sim/sweep/directives.js';
import { simWorldFailure, type SimWorldScenario, type SimWorldScenarioContext, type SimWorldScenarioOutcome } from '../types.js';

const NOW = new Date('2026-12-24T10:00:00Z');
const ASK = JSON.stringify({ summary: '흐름 미달 — 배정 요청', commands: [{ cmd: 'ask-dsp', cell: 'CUR-P1-A', why: '흐름 목표 미달' }] });
const fail = (reason: string, diff: unknown): SimWorldScenarioOutcome =>
  simWorldFailure(reason, typeof diff === 'string' ? diff : JSON.stringify(diff));

async function runPullCase(
  ctx: SimWorldScenarioContext,
  name: string,
  opts: {
    phase: 'NORMAL' | 'ACCEL';
    initialReady: number;
    boards: Record<string, Array<{ id: string; priority: string }>>;
    dropReadyCellsMin?: boolean;
    cooldownTick?: boolean;
    noLlm?: boolean;
  },
) {
  const root = join(ctx.universeRoot, name);
  mkdirSync(root, { recursive: true });
  const base = flowPolicyCard(loadCard('brd'));
  const sub = liveAgentDefs(livePhasePolicy()).subs.find(s => s.actor === 'BRD')!;
  const overlaid = overlayPolicies(base.policies ?? {}, sub, {
    phase: opts.phase,
    knobs: {},
    targets: { landsPerHour: opts.phase === 'ACCEL' ? 30 : 50, greensPerHour: 10 },
  });
  const policies = opts.dropReadyCellsMin
    ? Object.fromEntries(Object.entries(overlaid).filter(([k]) => k !== 'ready_cells_min'))
    : overlaid;
  const baseForBody = opts.dropReadyCellsMin
    ? { ...base, policies: Object.fromEntries(Object.entries(base.policies ?? {}).filter(([k]) => k !== 'ready_cells_min')) }
    : base;
  const card = phaseCard(baseForBody, policies, 'ready_to_claim_per_hour_min');
  const boards = new Map(Object.entries(opts.boards).map(([v, items]) => [v, [...items]]));
  let ready = opts.initialReady;
  const calls: string[] = [];
  const llm: VoiceLlm = { async complete() { return { text: ASK, model: 'fake/sim' }; } };
  const deps: RightsTurnDeps = {
    spec: () => rightsTurnSpecOf('brd'),
    table: ref => loadRights(ref),
    measure: key => (key === 'readyToClaimPerH' ? 3 : key === 'readyCells' ? ready : null),
    situation: () => '',
    tabLive: () => false,
    context: () => null,
    llm: () => (opts.noLlm ? null : llm),
    ports: {
      record: (kind, subject, why) => { calls.push(`record ${kind} ${subject} | ${why}`); return 'case:rights:sim'; },
      receipt: () => true,
      mail: (to, body, kind) => { calls.push(`mail ${to} ${kind} ${body}`); return 501; },
      eln: argv => {
        if (argv[0] === 'release' && argv[2] === 'move') {
          const id = argv[3]!;
          const from = argv[argv.indexOf('--from') + 1]!;
          const to = argv[argv.indexOf('--to') + 1]!;
          const c = boards.get(from)!.find(x => x.id === id)!;
          boards.set(from, boards.get(from)!.filter(x => x.id !== id));
          boards.get(to)!.push(c);
          ready += 1;
          calls.push(`moved ${id} ${from}→${to}`);
          return { ok: true, out: '' };
        }
        calls.push(`eln ${JSON.stringify(argv)}`);
        return { ok: true, out: '' };
      },
    },
    post: () => 700,
    boards: () => ({ current: '0.4.10', next: '0.4.11', later: ['0.4.12'] }),
    readyOn: v => (boards.get(v) ?? []).map(c => ({ id: c.id, priority: c.priority })),
  };
  const body = createRightsTurnBody({ stateRoot: root, card: baseForBody }, deps);
  const ports: AgentPorts = { memory: fileAgentMemory(root, card.id, card.supervisor), post: () => 900, beat: () => {}, llm: null };
  const r1 = await tickAgent(card, body, ports, NOW, { policies });
  if (!opts.cooldownTick) {
    ctx.recorder.event(`c2-${name}`, { phase: opts.phase, initialReady: opts.initialReady, moved: calls.filter(c => c.startsWith('moved ')), acted: r1.acted, failed: r1.failed });
    return { r: r1, calls, boards };
  }
  const r2 = await tickAgent(card, body, ports, new Date(NOW.getTime() + 6 * 60_000), { policies });
  const r3 = await tickAgent(card, body, ports, new Date(NOW.getTime() + 12 * 60_000), { policies });
  ctx.recorder.event(`c2-${name}`, { phase: opts.phase, initialReady: opts.initialReady, r2Acted: r2.acted, r3Acted: r3.acted, calls });
  return { r: r3, r2, r3, calls, boards };
}

async function scene(ctx: SimWorldScenarioContext): Promise<SimWorldScenarioOutcome> {
  // 1. Explicit policy key mapping (not prose) in brd agent.yaml and directive-conformance.yaml.
  const spec = rightsTurnSpecOf('brd');
  if (spec.pull?.stockMin !== 'ready_cells_min' || spec.pull?.boards !== 2) {
    return fail('brd rights_turn.pull must map stock_min=ready_cells_min with boards=2', spec.pull);
  }
  const row = loadDirectiveLedger().find(r => r.id === 'ts:2026-12-08T22:33:54Z');
  if (!row || row.status !== 'settled' || row.hole.length !== 0) {
    return fail('directive ts:2026-12-08T22:33:54Z must be settled with no hole', row ?? null);
  }
  if (flowPolicyCard(loadCard('brd')).kpi.target !== 50) {
    return fail('E1: existing flow KPI target must remain 50', flowPolicyCard(loadCard('brd')).kpi);
  }

  // 2. NORMAL (ready_cells_min=20, flow target=50): readyCells=18 triggers deficit=2 across next + next-next (not 50-18=32).
  const normalPull = await runPullCase(ctx, 'normal-below-min', {
    phase: 'NORMAL',
    initialReady: 18,
    boards: {
      '0.4.10': [{ id: 'CUR-P1-A', priority: 'P1' }],
      '0.4.11': [{ id: 'NEXT-P0-A', priority: 'P0' }],
      '0.4.12': [{ id: 'NN-P1-A', priority: 'P1' }, { id: 'NN-P1-B', priority: 'P1' }],
    },
  });
  const movedNormal = normalPull.calls.filter(c => c.startsWith('moved '));
  if (JSON.stringify(movedNormal) !== JSON.stringify(['moved NEXT-P0-A 0.4.11→0.4.10', 'moved NN-P1-A 0.4.12→0.4.10'])) {
    return fail('NORMAL readyCells=18 < ready_cells_min=20 must pull exactly 2 cells from next+next-next', movedNormal);
  }
  if (!normalPull.calls.some(c => c.includes('모자람 2 · 당김 2 0.4.11+0.4.12→0.4.10'))) {
    return fail('NORMAL supply-pull ledger row must record deficit 2', normalPull.calls);
  }

  // 3. NORMAL at boundary (readyCells=20 === ready_cells_min=20, even though 20 < flow target 50): 0 cells pulled.
  const normalAtMin = await runPullCase(ctx, 'normal-at-min', {
    phase: 'NORMAL',
    initialReady: 20,
    boards: {
      '0.4.10': [{ id: 'CUR-P1-A', priority: 'P1' }],
      '0.4.11': [{ id: 'NEXT-P0-A', priority: 'P0' }],
      '0.4.12': [{ id: 'NN-P1-A', priority: 'P1' }],
    },
  });
  if (normalAtMin.calls.some(c => c.startsWith('moved '))) {
    return fail('NORMAL readyCells=20 >= ready_cells_min=20 must pull 0 cells', normalAtMin.calls);
  }

  // 4. ACCEL (ready_cells_min=25, flow target=30): readyCells=22 triggers deficit=3 across next + next-next.
  const accelPull = await runPullCase(ctx, 'accel-below-min', {
    phase: 'ACCEL',
    initialReady: 22,
    boards: {
      '0.4.10': [{ id: 'CUR-P1-A', priority: 'P1' }],
      '0.4.11': [{ id: 'NEXT-P0-A', priority: 'P0' }, { id: 'NEXT-P1-B', priority: 'P1' }],
      '0.4.12': [{ id: 'NN-P1-A', priority: 'P1' }, { id: 'NN-P1-C', priority: 'P1' }],
    },
  });
  const movedAccel = accelPull.calls.filter(c => c.startsWith('moved '));
  if (JSON.stringify(movedAccel) !== JSON.stringify(['moved NEXT-P0-A 0.4.11→0.4.10', 'moved NEXT-P1-B 0.4.11→0.4.10', 'moved NN-P1-A 0.4.12→0.4.10'])) {
    return fail('ACCEL readyCells=22 < ready_cells_min=25 must pull exactly 3 cells from next+next-next', movedAccel);
  }

  // 5. Cooldown next-lever uses ready_cells_min too: ACCEL readyCells=25 (at floor) never schedules lever:cell-move.
  const leverAtFloor = await runPullCase(ctx, 'accel-lever-at-floor', {
    phase: 'ACCEL',
    initialReady: 25,
    cooldownTick: true,
    boards: {
      '0.4.10': [{ id: 'CUR-P1-A', priority: 'P1' }, { id: 'CUR-P1-B', priority: 'P1' }],
      '0.4.11': [{ id: 'NEXT-P0-A', priority: 'P0' }],
      '0.4.12': [{ id: 'NN-P1-A', priority: 'P1' }],
    },
  });
  if (leverAtFloor.calls.some(c => c.startsWith('moved '))) {
    return fail('ACCEL readyCells=25 === ready_cells_min=25 must not pull on cooldown next-lever', leverAtFloor.calls);
  }

  // 6. Failure edge: missing stock_min policy key fails loudly (never silently falls back to 0 or done).
  const missingPolicy = await runPullCase(ctx, 'missing-stock-min', {
    phase: 'NORMAL',
    initialReady: 10,
    dropReadyCellsMin: true,
    noLlm: true,
    boards: {
      '0.4.10': [{ id: 'CUR-P1-A', priority: 'P1' }],
      '0.4.11': [{ id: 'NEXT-P0-A', priority: 'P0' }],
      '0.4.12': [],
    },
  });
  if (missingPolicy.r.acted.length !== 0 || missingPolicy.r.failed.length !== 1 || missingPolicy.calls.some(c => c.startsWith('moved ') || c.includes('supply-pull'))) {
    return fail('missing ready_cells_min policy must fail loudly with no moves', { acted: missingPolicy.r.acted, failed: missingPolicy.r.failed, calls: missingPolicy.calls });
  }

  ctx.recorder.event('simkit.metric', { tasks: 6, completed: 6, hints: 0, calls: 6, costUsd: 0, timeMs: 1 });
  return { ok: true };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'LLM-ACCOUNT-SELF-CHECK-LIVE-REST-C2',
    title: 'BRD next and next-next round pull triggers on yellow-count lower-bound policy key',
    run: scene,
  },
];
