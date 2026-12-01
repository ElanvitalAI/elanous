// SIM-WORLD supervisors · HAND-RAISE-ZERO-BY-DESIGN (0.4.5 P0):
// Every resolved hand-raise is autopsied into 5 structural root causes (`ambiguous-criterion`, `rule-conflict`,
// `data-access`, `unclear-authority`, `policy-limit`) from structured fields (`reasons`, `answerText`, `cell`).
// 3 repeats of the same root cause open ONE upstream repair cell naming the exact upstream surface
// (`cell-review` / `judging.yaml restrictions` / `칸 자료 포인터` / `authority` / `정책 키`), and `hands_per_land` KPI is tracked.
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { computeFedKpi } from '../../../fed-state/kpi.js';
import type { Fact } from '../../../fed-state/ledger.js';
import {
  loadHandRaiseAutopsyPolicy,
  type HandRaiseRootCause,
} from '../../../kit/hand-raise-autopsy/index.js';
import {
  createBody as createAutopsy,
  type AutopsyDeps,
  type AutopsyRow,
  type CellRow,
  type Death,
} from '../../../loop-agent/bodies/autopsy.js';
import { fileAgentMemory } from '../../../loop-agent/memory.js';
import { tickAgent, type AgentPorts } from '../../../loop-agent/runtime.js';
import { readGraphBody } from '../../../loop-agent/v3/graph-body.js';
import type { SimWorldScenario, SimWorldScenarioOutcome } from '../types.js';

const T0 = Date.parse('2026-12-01T00:00:00Z');
const MIN = 60_000;
const HOUR = 60 * MIN;
const fail = (reason: string, diff: string): SimWorldScenarioOutcome => ({ ok: false, reason, diff });

interface RootCauseFixture {
  readonly id: HandRaiseRootCause;
  readonly expectedCellId: string;
  readonly expectedUpstream: string;
  readonly reasons: readonly string[];
  readonly answerText: string;
}

const FIXTURES: readonly RootCauseFixture[] = [
  {
    id: 'ambiguous-criterion',
    expectedCellId: 'AUTOPSY-HAND-AMBIGUOUS-CRITERION',
    expectedUpstream: 'cell-review',
    reasons: ['done-when unclear-criterion'],
    answerText: 'clarify criterion in cell-review before next claim',
  },
  {
    id: 'rule-conflict',
    expectedCellId: 'AUTOPSY-HAND-RULE-CONFLICT',
    expectedUpstream: 'judging.yaml restrictions',
    reasons: ['rule-conflict between two policies'],
    answerText: 'resolve precedence in judging.yaml restrictions',
  },
  {
    id: 'data-access',
    expectedCellId: 'AUTOPSY-HAND-DATA-ACCESS',
    expectedUpstream: '칸 자료 포인터',
    reasons: ['missing-ref pointer absent on cell'],
    answerText: 'attach missing refs via 칸 자료 포인터',
  },
  {
    id: 'unclear-authority',
    expectedCellId: 'AUTOPSY-HAND-UNCLEAR-AUTHORITY',
    expectedUpstream: 'authority',
    reasons: ['owner-unclear permission scope missing'],
    answerText: 'declare explicit authority in agent.yaml',
  },
  {
    id: 'policy-limit',
    expectedCellId: 'AUTOPSY-HAND-POLICY-LIMIT',
    expectedUpstream: '정책 키',
    reasons: ['open_blocks cap reached policy limit'],
    answerText: 'adjust cap via 정책 키 in yaml',
  },
];

function rig(root: string, id: string, supervisor: string): { ports: AgentPorts; posts: Array<{ key: string; to: string; body: string }> } {
  mkdirSync(root, { recursive: true });
  const memory = fileAgentMemory(root, id, supervisor);
  const posts: Array<{ key: string; to: string; body: string }> = [];
  const ports: AgentPorts = {
    memory,
    post(key, to, body) {
      if (posts.some((p) => p.key === key)) return null;
      posts.push({ key, to, body });
      return 900 + posts.length;
    },
    beat: () => undefined,
    speak: () => undefined,
    llm: null,
  };
  return { ports, posts };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'SUP-HAND-RAISE-AUTOPSY',
    title: 'HAND-RAISE-ZERO-BY-DESIGN: 3 resolved hand-raises of the same root cause open 1 upstream repair cell (5 root causes across seeds 1..5), unclassifiable stays unclassified, and hands_per_land KPI matches audit ledger',
    async run(ctx) {
      const fixture = FIXTURES[(Math.max(1, ctx.seed) - 1) % FIXTURES.length]!;
      const card = readGraphBody('autopsy-agent').card;
      const policy = loadHandRaiseAutopsyPolicy();
      const root = join(ctx.universeRoot, `hand-autopsy-s${ctx.seed}`);
      const r = rig(root, 'autopsy', 'OP');

      // 3 resolved hand-raises of the seed's root cause + 1 unclassifiable hand-raise (no matching signals).
      const deaths: Death[] = [
        {
          id: `hand:${fixture.id}:1`,
          kind: 'hand-raise',
          ref: `cell:SIM-CELL-${ctx.seed}-1`,
          at: new Date(T0 - 3 * HOUR).toISOString(),
          cls: null,
          text: fixture.answerText,
          handRaise: { cell: `SIM-CELL-${ctx.seed}-1`, reasons: fixture.reasons, answerText: fixture.answerText, hand: 'HAND-01', answeredBy: 'TC' },
        },
        {
          id: `hand:${fixture.id}:2`,
          kind: 'hand-raise',
          ref: `cell:SIM-CELL-${ctx.seed}-2`,
          at: new Date(T0 - 2 * HOUR).toISOString(),
          cls: null,
          text: fixture.answerText,
          handRaise: { cell: `SIM-CELL-${ctx.seed}-2`, reasons: fixture.reasons, answerText: fixture.answerText, hand: 'HAND-02', answeredBy: 'TC' },
        },
        {
          id: `hand:${fixture.id}:3`,
          kind: 'hand-raise',
          ref: `cell:SIM-CELL-${ctx.seed}-3`,
          at: new Date(T0 - 1 * HOUR).toISOString(),
          cls: null,
          text: fixture.answerText,
          handRaise: { cell: `SIM-CELL-${ctx.seed}-3`, reasons: [], answerText: fixture.answerText, hand: 'HAND-03', answeredBy: 'OP' },
        },
        {
          id: `hand:unknown:${ctx.seed}`,
          kind: 'hand-raise',
          ref: `cell:SIM-UNKNOWN-${ctx.seed}`,
          at: new Date(T0 - 30 * MIN).toISOString(),
          cls: null,
          text: 'ping',
          handRaise: { cell: `SIM-UNKNOWN-${ctx.seed}`, reasons: ['misc'], answerText: 'ok', hand: 'HAND-04', answeredBy: 'TC' },
        },
      ];

      const rows: AutopsyRow[] = [];
      const cells: CellRow[] = [];
      const opened: Array<{ cellId: string; title: string; body: string; source: string }> = [];

      const deps: AutopsyDeps = {
        deaths: () => ({ deaths: deaths.map((d) => ({ ...d })), unknown: [] }),
        rows: () => rows.map((x) => ({ ...x })),
        record: (rs) => { rows.push(...rs); },
        cells: () => cells.map((c) => ({ ...c })),
        openCell: (cellId, title, body, source) => {
          opened.push({ cellId, title, body, source });
          return { ok: true, line: `칸 ${cellId} 추가` };
        },
        recordCell: (c) => { cells.push(c); },
        handsPerLand: () => ({ hands: 1, landed: 10, ratio: 0.1 }),
        handRaisePolicy: () => policy,
      };

      const body = createAutopsy({ stateRoot: root, card }, deps);
      const t1 = await tickAgent(card, body, r.ports, new Date(T0));
      const t2 = await tickAgent(card, body, r.ports, new Date(T0 + 15 * MIN));
      const t3 = await tickAgent(card, body, r.ports, new Date(T0 + 30 * MIN));

      const matched = rows.filter((x) => x.cls === `hand:${fixture.id}`);
      const unclass = rows.filter((x) => x.cls === 'unclassified');
      if (matched.length !== 3) {
        return fail('wrong-classification-count', `seed ${ctx.seed} (${fixture.id}): matched=${matched.length} want 3 · rows=${JSON.stringify(rows)}`);
      }
      if (unclass.length !== 1 || unclass[0]!.id !== `hand:unknown:${ctx.seed}`) {
        return fail('unknown-guessed', `seed ${ctx.seed}: unclassified=${JSON.stringify(unclass)} want 1 unknown`);
      }
      if (opened.length !== 1) {
        return fail('wrong-opened-count', `seed ${ctx.seed}: opened=${opened.length} want 1 · t1=${JSON.stringify(t1.acted)} t2=${JSON.stringify(t2.acted)} t3=${JSON.stringify(t3.acted)}`);
      }
      const cell = opened[0]!;
      if (cell.cellId !== fixture.expectedCellId) {
        return fail('wrong-cell-id', `seed ${ctx.seed}: cellId=${cell.cellId} want ${fixture.expectedCellId}`);
      }
      if (!cell.title.includes(fixture.expectedUpstream) || !cell.body.includes(fixture.expectedUpstream)) {
        return fail('missing-upstream-target', `seed ${ctx.seed}: cell missing "${fixture.expectedUpstream}" · title=${cell.title} body=${cell.body}`);
      }

      // Audit-ledger KPI check: hands_per_land <= 0.1 green, > 0.1 breach, 0 lands fail-closed null.
      const winStart = new Date(T0 - 2 * HOUR);
      const winEnd = new Date(T0);
      const tenLands: Fact[] = Array.from({ length: 10 }, (_, i) => ({
        ts: new Date(T0 - (i + 1) * 5 * MIN).toISOString(),
        type: 'land',
        ref: `pr:${41000 + i}`,
      }));
      const kpiGreen = computeFedKpi([
        ...tenLands,
        { ts: new Date(T0 - 10 * MIN).toISOString(), type: 'decision', state: 'raise', seat: 'HAND-01', cell: 'C1' },
      ], winStart, winEnd);
      const kpiBreach = computeFedKpi([
        ...tenLands,
        { ts: new Date(T0 - 10 * MIN).toISOString(), type: 'decision', state: 'raise', seat: 'HAND-01', cell: 'C1' },
        { ts: new Date(T0 - 9 * MIN).toISOString(), type: 'mail', state: 'post', kind: 'hand', from: 'HAND-02', to: 'TC' },
        { ts: new Date(T0 - 8 * MIN).toISOString(), type: 'work', state: 'block', kind: 'hand', seat: 'HAND-03', cell: 'C3' },
      ], winStart, winEnd);
      const kpiZeroLands = computeFedKpi([
        { ts: new Date(T0 - 10 * MIN).toISOString(), type: 'decision', state: 'raise', seat: 'HAND-01', cell: 'C1' },
      ], winStart, winEnd);

      if (kpiGreen.handsPerLand !== 0.1 || kpiGreen.handsPerLand > policy.handsPerLandMax) {
        return fail('kpi-green-mismatch', `seed ${ctx.seed}: kpiGreen.handsPerLand=${kpiGreen.handsPerLand} want 0.1`);
      }
      if (kpiBreach.handsPerLand !== 0.3 || kpiBreach.handsPerLand <= policy.handsPerLandMax) {
        return fail('kpi-breach-mismatch', `seed ${ctx.seed}: kpiBreach.handsPerLand=${kpiBreach.handsPerLand} want 0.3`);
      }
      if (kpiZeroLands.handsPerLand !== null) {
        return fail('kpi-zero-lands-not-null', `seed ${ctx.seed}: kpiZeroLands.handsPerLand=${kpiZeroLands.handsPerLand} want null`);
      }

      ctx.recorder.event('sup:hand-raise-autopsy', {
        seed: ctx.seed,
        rootCause: fixture.id,
        upstreamTarget: fixture.expectedUpstream,
        cellId: cell.cellId,
        classified: matched.length,
        unclassified: unclass.length,
        opened: opened.length,
        handsPerLandGreen: kpiGreen.handsPerLand,
        handsPerLandBreach: kpiBreach.handsPerLand,
      });
      return { ok: true };
    },
  },
];
