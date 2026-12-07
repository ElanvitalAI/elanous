// LAND-OFFBOARD-CELL-AUTO-OPEN — A landed PR whose cell id is on no board opens that cell on the current board with PR evidence
// (cell 0.4.7 · P0 · done-when: 판에 없는 ID를 단 합성 착지 이벤트를 시험 우주에 넣으면 현판에 칸이 열리고 근거
// 'PR #N'이 붙는 시험이 main에 착지하고 통과).
//
// Drives the REAL post-merge sweep — sweepMainCellLinks (src/land-graph/main-cell-link.ts) → matchMerged
// (src/land-graph/cell-link.ts) → planAutoCell (src/land-graph/auto-cell.ts), the same code the live ports of
// src/land-steward/cell-link-live.ts run on a landing — against fake devices in ctx.universeRoot: a fake gh merged
// list carrying the synthetic landing event, a fake ledger door mirroring src/release-loop/checklist.ts addItem
// (same-version duplicate «이미 있는 칸: …» · cross-release refusal «다른 판에 이미 있는 칸: …») and a fake evidence
// door mirroring the live attach (`#N` evidence line). The auto-cell policy and generator caps are the REAL loaders —
// graphs/loop-agents/land-steward/cell-auto.yaml · graphs/policies/generator-caps.yaml. Every expected value below is
// an independent literal; nothing is read back from the product to serve as its own expectation.
//
// · control — the same landing event with no register port wired: the fake devices alone must NOT open any cell
//   (the sweep posts the OP «no cell» line and the board is untouched) → the green below comes from the real
//   auto-cell rule, not from the fakes.
// · needle — the landing event names SIM-UNIVERSE-PROBE on its «칸:» line; that id is on NO board (neither the
//   0.4.7 board in play nor the 0.4.6 board) → the sweep opens SIM-UNIVERSE-PROBE on the 0.4.7 board
//   (source «PR #43721») and attaches the evidence line «#43721».
// · cross — a landing event naming SIM-OLD-RELEASE-CELL, an id that lives on the 0.4.6 board: the door refuses,
//   the sweep falls back to «SIM-OLD-RELEASE-CELL-43722», and the referenced id stays on its own board — proving
//   the needle run really registered an id absent from every board.
import { loadAutoCellPolicy } from '../../../land-graph/auto-cell.js';
import { readSweepRows, sweepMainCellLinks, type MergedPr, type SweepDeps } from '../../../land-graph/main-cell-link.js';
import { loadGeneratorCaps } from '../../../kit/generator-caps/index.js';
import type { ChecklistAddInput, ChecklistItem } from '../../../release-loop/checklist.js';
import { join } from 'node:path';
import type { SimWorldScenario } from '../types.js';

const VERSION = '0.4.7'; // the release in play — the board the cell must open on
const NEEDLE = 'SIM-UNIVERSE-PROBE'; // the cell id the landing PR names on its «칸:» line — on no board
const OLD_CELL = 'SIM-OLD-RELEASE-CELL'; // a cell id that lives on the 0.4.6 board only
const NEEDLE_PR = 43721; // the synthetic landing event's PR number
const CROSS_PR = 43722; // the control event's PR number (names a cell of another board)
const MERGED_AT = '2026-12-07T09:00:00Z'; // merge time — inside the sweep's 60-minute lookback
const NOW = new Date('2026-12-07T09:05:00Z'); // fixed clock: deterministic across seeds and engines

/** The fake ledger's boards: the release in play plus one older release. The needle id sits on none of them. */
const BOARDS: Readonly<Record<string, readonly string[]>> = {
  [VERSION]: ['SIM-KEEP-OPEN-CELL', 'SIM-KEEP-GREEN-CELL'],
  '0.4.6': [OLD_CELL],
};

/** The synthetic landing event: a PR merged to main whose body names `id` on its «칸:» line. */
const landingEvent = (n: number, id: string): MergedPr => ({
  number: n,
  head: '9f3c21ab0e88d4a5c6f7',
  base: 'main',
  draft: false,
  state: 'MERGED',
  title: 'fix(sim): keep the probe sweep honest',
  author: 'TC',
  files: ['src/land-graph/probe.ts'],
  headRef: 'sim/universe-probe',
  body: `칸: ${id}\n\nlands the probe sweep.`,
  mergedAt: MERGED_AT,
});

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'LAND-OFFBOARD-CELL-AUTO-OPEN',
    title: 'A landed PR whose cell id is on no board opens that cell on the current board with PR evidence',
    async run(ctx) {
      // The board in play — the fake ledger's 0.4.7 checklist (its ids come straight from BOARDS above).
      const board: ChecklistItem[] = [
        { id: 'SIM-KEEP-OPEN-CELL', title: 'Sim keeps one open cell on the board', status: 'yellow', updatedAt: MERGED_AT, updatedBy: 'OP' },
        { id: 'SIM-KEEP-GREEN-CELL', title: 'Sim keeps one green cell on the board', status: 'green', evidence: '#43700', updatedAt: MERGED_AT, updatedBy: 'OP' },
      ];
      const olderBoard = new Set<string>(BOARDS['0.4.6']);
      // precondition — the done-when's subject: the id the landing event names is on NO board.
      if (Object.values(BOARDS).some(ids => ids.includes(NEEDLE))) {
        return { ok: false, diff: `precondition broken: ${NEEDLE} already sits on a board`, reason: 'scaffold: scene not implemented' };
      }
      const registered: Array<{ version: string; input: ChecklistAddInput }> = [];
      const attached: Array<{ version: string; cell: string; pr: number }> = [];
      const posted: string[] = [];
      // The fake ledger door — mirrors addItem: same-version duplicate then cross-release («다른 판에 이미 있는 칸») refusal.
      const register = (version: string, input: ChecklistAddInput): void => {
        if (version !== VERSION) throw new Error(`no such board: ${version}`);
        if (board.some(i => i.id === input.id)) throw new Error(`이미 있는 칸: ${input.id} (${version})`);
        if (olderBoard.has(input.id)) throw new Error(`다른 판에 이미 있는 칸: ${input.id} (0.4.6)`);
        registered.push({ version, input });
        board.push({ ...input, status: 'yellow', updatedAt: NOW.toISOString(), updatedBy: 'land-graph' } as ChecklistItem);
      };
      // The fake evidence door — mirrors the live attach: appends the PR evidence line «#N» to the cell.
      const attach = (version: string, cell: string, pr: number): void => {
        const item = board.find(i => i.id === cell);
        if (!item) throw new Error(`no such cell: ${cell} (${version})`);
        item.evidence = item.evidence ? `${item.evidence}\n#${pr}` : `#${pr}`;
        attached.push({ version, cell, pr });
      };
      const deps = (stateRoot: string, events: readonly MergedPr[], withDoor: boolean): SweepDeps => ({
        now: () => new Date(NOW.getTime()),
        stateRoot,
        listMerged: () => events.slice(),
        checklist: () => ({ version: VERSION, items: board }),
        attach,
        post: (to, body) => { posted.push(`${to} ${body}`); },
        // the REAL policy + caps loaders the live ports use; without `register` there is no auto-cell path at all
        ...(withDoor ? { register, autoCellPolicy: () => loadAutoCellPolicy(), generatorCaps: () => loadGeneratorCaps().caps.celllessAutoCell } : {}),
      });

      // ── control: no register port → the devices alone open nothing; the sweep posts the OP «no cell» line ──
      const control = await sweepMainCellLinks(deps(join(ctx.universeRoot, 'state-control'), [landingEvent(NEEDLE_PR, NEEDLE)], false));
      const controlRow = control.rows.find(r => r.pr === NEEDLE_PR);
      ctx.recorder.event('land.offboard.control', { pr: NEEDLE_PR, action: controlRow?.action ?? 'none', posted: control.posted.length });
      if (controlRow?.action !== 'unregistered' || board.find(i => i.id === NEEDLE) !== undefined || registered.find(r => r.input.id === NEEDLE) !== undefined || attached.find(a => a.pr === NEEDLE_PR) !== undefined) {
        return { ok: false, diff: `control: action=${String(controlRow?.action)} opened=${board.find(i => i.id === NEEDLE)?.id ?? 'none'} registered=${registered.find(r => r.input.id === NEEDLE)?.input.id ?? 'none'}` };
      }

      // ── needle: the landing event, real auto-cell path → the cell opens on the current board with PR evidence ──
      const sweep = await sweepMainCellLinks(deps(join(ctx.universeRoot, 'state-needle'), [landingEvent(NEEDLE_PR, NEEDLE)], true));
      const row = sweep.rows.find(r => r.pr === NEEDLE_PR);
      const opened = board.find(i => i.id === NEEDLE);
      const via = registered.filter(r => r.input.id === NEEDLE);
      ctx.recorder.event('land.offboard.needle', {
        pr: NEEDLE_PR, action: row?.action ?? 'none', cells: row?.cells ?? [], basis: row?.basis ?? '',
        registeredOn: via.map(r => r.version), openedStatus: opened?.status ?? 'none',
        evidence: opened?.evidence ?? '', source: opened?.source ?? '',
      });
      // (a) the cell opened ON THE CURRENT BOARD — one registration, through the door, on 0.4.7, yellow, no fallback id.
      if (via.length !== 1 || via[0]?.version !== VERSION || !opened || opened.status !== 'yellow') {
        return { ok: false, diff: `needle: registered=${via.length} on=${via.map(r => r.version).join(',')} opened=${opened?.status ?? 'none'}` };
      }
      // (b) the PR evidence is attached — the door wrote «#43721» and the cell's source names «PR #43721».
      if (opened.evidence !== `#${NEEDLE_PR}` || opened.source !== `PR #${NEEDLE_PR}`) {
        return { ok: false, diff: `needle: evidence=${JSON.stringify(opened.evidence ?? '')} source=${JSON.stringify(opened.source ?? '')}` };
      }
      const attachRows = attached.filter(a => a.pr === NEEDLE_PR);
      if (attachRows.length !== 1 || attachRows[0]?.version !== VERSION || attachRows[0].cell !== NEEDLE) {
        return { ok: false, diff: `needle: attach=${attachRows.map(a => `${a.version}:${a.cell}#${a.pr}`).join(' ')}` };
      }
      // the sweep's own row says the same — action auto-cell, the needle id itself (not the «<id>-<PR>» fallback), named basis.
      if (row?.action !== 'auto-cell' || row.cells.join(',') !== NEEDLE || row.basis !== 'named,owner:default') {
        return { ok: false, diff: `needle: action=${String(row?.action)} cells=${row?.cells.join(',') ?? ''} basis=${row?.basis ?? ''}` };
      }
      // … and so does the sweep's persisted observation inside the universe (cell-link.jsonl).
      const persisted = readSweepRows(join(ctx.universeRoot, 'state-needle')).filter(r => r.pr === NEEDLE_PR);
      if (persisted.length !== 1 || persisted[0]?.action !== 'auto-cell' || persisted[0].cells.join(',') !== NEEDLE || persisted[0].version !== VERSION) {
        return { ok: false, diff: `needle: persisted=${persisted.map(r => `${r.version}:${r.action}:${r.cells.join(',')}`).join(' ')}` };
      }
      // one OP digest line naming the opened cell.
      const opLine = posted.find(p => p.startsWith(`OP [land-graph · auto-cell] #${NEEDLE_PR}`));
      if (!opLine || !opLine.includes(`registered ${NEEDLE}`) || !opLine.includes(`evidence #${NEEDLE_PR}`)) {
        return { ok: false, diff: `needle: op line=${opLine ?? 'none'} (${posted.length} posted)` };
      }

      // ── cross: the named id lives on another board → refused, fallback «<id>-<PR>», the id stays on 0.4.6 ──
      const cross = await sweepMainCellLinks(deps(join(ctx.universeRoot, 'state-cross'), [landingEvent(CROSS_PR, OLD_CELL)], true));
      const crossRow = cross.rows.find(r => r.pr === CROSS_PR);
      ctx.recorder.event('land.offboard.cross', { pr: CROSS_PR, action: crossRow?.action ?? 'none', cells: crossRow?.cells ?? [] });
      if (board.find(i => i.id === OLD_CELL) !== undefined || board.find(i => i.id === `${OLD_CELL}-${CROSS_PR}`)?.evidence !== `#${CROSS_PR}`) {
        return { ok: false, diff: `cross: referencedOnCurrent=${String(board.find(i => i.id === OLD_CELL) !== undefined)} cells=${board.map(i => i.id).join(',')}` };
      }
      if (crossRow?.action !== 'auto-cell' || crossRow.cells.join(',') !== `${OLD_CELL}-${CROSS_PR}`) {
        return { ok: false, diff: `cross: action=${String(crossRow?.action)} cells=${crossRow?.cells.join(',') ?? ''}` };
      }
      return { ok: true };
    },
  },
];