// WORK-NEXT-HINTED-COORD-CELL-PULL (0.4.13 P0) — 12-12 S: 942 ready cells, 1064 coordinator-owned (OP 538 · TC 407 · UX 51),
// all 23 DSP hints on coordinator cells, 3–7 idle hands — and every hand pull came back empty: the hand-pull filter (#43484)
// dropped coordinator-owned cells even when DSP had hinted them to that very hand (OP-PULL-HINT · work-pull.yaml «the
// coordinator's cell is the board, the hand is the writer»). The scene pins: the hinted hand takes it as WRITER (owner stays) ·
// another hand still exits 3 · an expired hint, a hint under another case / old seat name, the coordinator's own hold.
import { workNextAcrossBoards } from '../../../kit/work-pull/board-walk.js';
import { freshPullHint, legacyPullPolicy } from '../../../kit/work-pull/index.js';
import { setSeatAliasReader } from '../../../msg/msg-store.js';
import type { BoardCell, WorkNextDeps } from '../../../steward/space/work-next.js';
import type { SimWorldScenario, SimWorldScenarioContext, SimWorldScenarioOutcome } from '../types.js';

const ID = 'WORK-NEXT-HINTED-COORD-CELL-PULL';
const VERSION = '0.4.13';
const NOW = Date.parse('2026-12-12T12:00:00Z');
const FRESH = '2026-12-12T13:00:00Z';
const COORDINATORS = new Set(['OP', 'TC', 'UX']);
type Hint = { seat: string; until: string; by?: string };

function pull(hand: string, cells: readonly BoardCell[], hints: Record<string, Hint>, holdMin = 0) {
  const writes: string[] = [];
  const rows: Record<string, unknown>[] = [];
  const deps: WorkNextDeps = {
    version: VERSION,
    now: () => NOW,
    cells: () => cells,
    scopeOf: () => 'OP',
    isCoordinator: (s) => COORDINATORS.has(s),
    isJudge: () => false,
    lastActiveMs: () => undefined,
    policy: () => ({ ...legacyPullPolicy(), coordinatorHoldMin: holdMin }),
    // The live reader (work-next-cli) drops a hint past its `until` through the same helper.
    hintOf: (c) => freshPullHint(hints[c.id], NOW),
    record: (row) => { rows.push(row); },
    swap: (id) => { writes.push(`owner:${id}`); return { outcome: 'swapped' }; },
    setWriter: (id) => { writes.push(`writer:${id}`); return { outcome: 'swapped' }; },
  };
  const result = workNextAcrossBoards(hand, { versions: [VERSION], depsFor: () => deps });
  return { result, writes, rows };
}

const cell = (id: string, owner: string, extra: Partial<BoardCell> = {}): BoardCell =>
  ({ id, title: id, priority: 'P0', status: 'yellow', owner, updatedAt: '2026-12-12T10:00:00Z', updatedBy: 'DSP', ...extra } as BoardCell);

async function run({ recorder }: SimWorldScenarioContext): Promise<SimWorldScenarioOutcome> {
  const fail = (reason: string, diff: unknown): SimWorldScenarioOutcome => ({ ok: false, reason, diff: JSON.stringify(diff) });
  // U1 — 0.4.13 board: three coordinator-owned ready cells · two idle hands · one DSP hint.
  const board = [cell('OP-CELL', 'OP'), cell('TC-CELL', 'TC'), cell('UX-CELL', 'UX')];
  const hints: Record<string, Hint> = { 'TC-CELL': { seat: 'HAND-1', until: FRESH, by: 'DSP' } };
  recorder.event('board', { version: VERSION, cells: board.map((c) => `${c.id}:${c.owner}`), hints });
  // C1 — the hinted hand gets the cell as writer; the coordinator stays owner.
  const hinted = pull('HAND-1', board, hints);
  recorder.event('hinted-hand', hinted);
  if (hinted.result.code !== 0 || hinted.result.cell.id !== 'TC-CELL' || hinted.writes.join() !== 'writer:TC-CELL') return fail('C1: hinted hand did not take the coordinator cell as writer', hinted);
  // C2 — the other idle hand (no hint) gets nothing from the coordinators' cells.
  const other = pull('HAND-2', board, hints);
  recorder.event('other-hand', other);
  if (other.result.code !== 3 || other.writes.length) return fail('C2: an unhinted hand pulled a coordinator cell', other);
  // E1 — an expired hint is no hint.
  const expired = pull('HAND-1', board, { 'TC-CELL': { seat: 'HAND-1', until: '2026-12-12T11:59:00Z', by: 'DSP' } });
  recorder.event('expired-hint', expired);
  if (expired.result.code !== 3 || expired.writes.length) return fail('E1: an expired hint still handed the cell out', expired);
  // E2 — lower case and the seat's old name are the same hand.
  setSeatAliasReader(() => new Map([['HAND-OLD', 'HAND-1']]));
  try {
    for (const seat of ['hand-1', 'HAND-OLD']) {
      const r = pull('HAND-1', board, { 'TC-CELL': { seat, until: FRESH, by: 'DSP' } });
      recorder.event('hint-seat-alias', { seat, ...r });
      if (r.result.code !== 0 || r.writes.join() !== 'writer:TC-CELL') return fail(`E2: hint seat «${seat}» was not HAND-1`, r);
    }
  } finally { setSeatAliasReader(null); }
  // E3 — inside the coordinator's own hold the hinted cell still waits (named coordinator-hold on the row).
  const heldBoard = [cell('TC-CELL', 'TC', { updatedBy: 'TC', updatedAt: '2026-12-12T11:55:00Z' })];
  const held = pull('HAND-1', heldBoard, hints, 30);
  recorder.event('coordinator-hold', held);
  const skipped = (held.rows.at(-1)?.skipped ?? {}) as Record<string, unknown>;
  if (held.result.code !== 3 || held.writes.length || JSON.stringify(skipped['coordinator-hold']) !== '["TC-CELL"]') return fail('E3: the coordinator hold did not keep the hinted cell', held);
  return { ok: true };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: ID,
  title: 'A coordinator cell DSP hinted to a hand is that hand\'s to write on its pull',
  run,
}];
