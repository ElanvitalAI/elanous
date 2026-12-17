// PREGATE-DESK-KPI-CORE-PROOF — Pregate desk KPI row counts core-proof RED, unmeasured and ratchet RED per window, null when unmeasured
// (0.4.18 · P1 · OP-KPI-TREE-HONEST · accountable GATE-DESK). Fake device = a seat-state receipt store under ctx.universeRoot
// (PREGATE-GREEN ⊕ PREGATE-RED receipt.json with mtimes) · real code = gate-desk live readPregateKpiReceipts ⊕ index pregateKpiRow ⊕
// pregateKpiPrimary ⊕ the real job-kinds.yaml windows ⊕ the real liaison-map KPI tree. Expectations are literals.
import { mkdirSync, readFileSync, utimesSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { parseJobKinds, pregateKpiPrimary, pregateKpiRow } from '../../../kit/gate-desk/index.js';
import { readPregateKpiReceipts } from '../../../kit/gate-desk/live.js';
import { LIAISON_MAP_PATH, parseLiaisonMap } from '../../../kit/liaison/index.js';
import { pregateLaneDir } from '../../../kit/receipt/index.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const NOW = Date.parse('2026-12-17T00:00:00Z');
const minutes = (n: number): number => n * 60_000; // not-policy: unit conversion

function put(seatState: string, lane: 'PREGATE-GREEN' | 'PREGATE-RED', name: string, ageMin: number, receipt: Record<string, unknown>): void {
  const dir = join(pregateLaneDir(lane, seatState), name);
  mkdirSync(dir, { recursive: true });
  const file = join(dir, 'receipt.json');
  writeFileSync(file, JSON.stringify(receipt));
  const at = new Date(NOW - minutes(ageMin));
  utimesSync(file, at, at);
}
const ratchet = (exit: number) => ({ name: 'ratchet', exit });

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'PREGATE-DESK-KPI-CORE-PROOF',
    title: 'Pregate desk KPI row counts core-proof RED, unmeasured and ratchet RED per window, null when unmeasured',
    async run(ctx) {
      const windows = parseJobKinds(readFileSync(join(import.meta.dir, '../../../../graphs/policies/job-kinds.yaml'), 'utf8')).desk.pregateKpiWindowsMin;
      if (JSON.stringify(windows) !== '[60,1440]') return simWorldFailure(`job-kinds.yaml desk windows ${JSON.stringify(windows)} != [60,1440]`);
      const asked = [5, ...windows!]; // 5 min = a window with no receipt at all

      // U1 — synthetic receipts: core-proof RED 2 (102 · 103) · core-proof unmeasured 1 (104) · ratchet RED 1 (102) inside the hour
      const seat = join(ctx.universeRoot, 'seat-main');
      put(seat, 'PREGATE-GREEN', '101-aaaaaaaaaaaa-h1', 10, { pr: 101, status: 'LIGHT_PASS_NOT_FULL_GATE', coreProof: { status: 'green' }, steps: [ratchet(0)] });
      put(seat, 'PREGATE-RED', '102-bbbbbbbbbbbb-h1', 20, { pr: 102, status: 'RED', failure: 'ratchet', coreProof: { status: 'red' }, steps: [ratchet(1)] });
      put(seat, 'PREGATE-RED', '103-cccccccccccc-h1', 30, { pr: 103, status: 'RED', failure: 'focused', coreProof: { status: 'red' }, steps: [{ name: 'focused', exit: 1 }, ratchet(0)] });
      put(seat, 'PREGATE-GREEN', '104-dddddddddddd-h1', 40, { pr: 104, status: 'LIGHT_PASS_NOT_FULL_GATE', steps: [ratchet(0)] });
      put(seat, 'PREGATE-GREEN', '105-eeeeeeeeeeee-h1', 300, { pr: 105, status: 'LIGHT_PASS_NOT_FULL_GATE', steps: [ratchet(0)] });
      const read = readPregateKpiReceipts(seat, NOW, minutes(Math.max(...asked)));
      const row = pregateKpiRow(read, asked, NOW);
      ctx.recorder.event('pregate-kpi:row', { windows: row.windows });
      const want = [
        { windowMin: 5, receipts: 0, coreProofRed: null, coreProofUnmeasured: null, ratchetRed: null },
        { windowMin: 60, receipts: 4, coreProofRed: 2, coreProofUnmeasured: 1, ratchetRed: 1 },
        { windowMin: 1440, receipts: 5, coreProofRed: 2, coreProofUnmeasured: 2, ratchetRed: 1 },
      ];
      if (JSON.stringify(row.windows) !== JSON.stringify(want)) return simWorldFailure(`windows ${JSON.stringify(row.windows)} != ${JSON.stringify(want)}`);
      const primary = pregateKpiPrimary(pregateKpiRow(read, windows!, NOW));
      if (JSON.stringify(primary) !== JSON.stringify({ pregateCoreProofRed: 2, pregateCoreProofUnmeasured: 1, pregateRatchetRed: 1 })) return simWorldFailure(`primary ${JSON.stringify(primary)}`);

      // E1 — an unreadable store (a lane path that is a file) → every count null, never 0
      const broken = join(ctx.universeRoot, 'seat-broken');
      mkdirSync(join(pregateLaneDir('PREGATE-GREEN', broken), '..'), { recursive: true });
      writeFileSync(pregateLaneDir('PREGATE-RED', broken), 'not a directory');
      const unreadable = pregateKpiRow(readPregateKpiReceipts(broken, NOW, minutes(1440)), windows!, NOW);
      const allNull = unreadable.windows.every((w) => w.receipts === null && w.coreProofRed === null && w.coreProofUnmeasured === null && w.ratchetRed === null);
      if (!allNull || unreadable.windows.length !== 2) return simWorldFailure(`unreadable store row ${JSON.stringify(unreadable.windows)}`);
      // E1 — an empty store (no receipt) → null, not 0
      const emptySeat = join(ctx.universeRoot, 'seat-empty');
      const empty = pregateKpiRow(readPregateKpiReceipts(emptySeat, NOW, minutes(1440)), windows!, NOW);
      if (empty.windows.some((w) => w.coreProofRed !== null || w.coreProofUnmeasured !== null || w.ratchetRed !== null)) return simWorldFailure(`empty store row ${JSON.stringify(empty.windows)}`);
      // E1 — receipts with no ratchet step: core-proof counts are measured (a real 0 red · 1 unmeasured) while the ratchet count stays null
      const noRatchet = join(ctx.universeRoot, 'seat-no-ratchet');
      put(noRatchet, 'PREGATE-GREEN', '201-ffffffffffff-h1', 5, { pr: 201, status: 'LIGHT_PASS_NOT_FULL_GATE', coreProof: { status: 'green' }, steps: [{ name: 'diff-check', exit: 0 }] });
      put(noRatchet, 'PREGATE-GREEN', '202-111111111111-h1', 6, { pr: 202, status: 'LIGHT_PASS_NOT_FULL_GATE' });
      const partial = pregateKpiRow(readPregateKpiReceipts(noRatchet, NOW, minutes(60)), [60], NOW).windows[0];
      if (JSON.stringify(partial) !== JSON.stringify({ windowMin: 60, receipts: 2, coreProofRed: 0, coreProofUnmeasured: 1, ratchetRed: null })) return simWorldFailure(`no-ratchet window ${JSON.stringify(partial)}`);

      // KPI tree link — the real liaison-map carries the three GATE-DESK stages, measures = the situation keys the primary row feeds
      const map = parseLiaisonMap(readFileSync(LIAISON_MAP_PATH, 'utf8')).map;
      const stages = (map?.kpiTree.stages ?? []).filter((s) => s.stage.startsWith('pregate-')).map((s) => [s.stage, s.owner, s.kpi, s.measure, s.want]);
      const wantStages = [
        ['pregate-core-proof-red', 'GATE-DESK', 'pregate_core_proof_red', 'pregateCoreProofRed', null],
        ['pregate-core-proof-unmeasured', 'GATE-DESK', 'pregate_core_proof_unmeasured', 'pregateCoreProofUnmeasured', null],
        ['pregate-ratchet-red', 'GATE-DESK', 'pregate_ratchet_red', 'pregateRatchetRed', null],
      ];
      if (JSON.stringify(stages) !== JSON.stringify(wantStages)) return simWorldFailure(`kpi tree stages ${JSON.stringify(stages)}`);
      if (JSON.stringify(Object.keys(primary)) !== JSON.stringify(wantStages.map((s) => s[3]))) return simWorldFailure(`primary keys ${Object.keys(primary).join(',')} do not feed the tree measures`);
      if (row.tree !== 'OP-KPI-TREE-HONEST' || row.accountable !== 'GATE-DESK') return simWorldFailure(`row link ${row.tree}/${row.accountable}`);
      return { ok: true };
    },
  },
];
