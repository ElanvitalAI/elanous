// GOAL-CONTRACT-AT-REGISTRATION (0.4.18 P0 · 대표 12-17 06:4x «세 가지 근본 수리 다 칸으로») — a code cell is «pickable» only with a
// complete goal-contract@1, but registration and pickability were two doors: the cell door refused a contractless add outright (BRD's
// own cell-add row has no --contract, so BRD could never add a code cell) while rollover / move / legacy cells reached the board
// without one (12-17 06:3x: 0.4.18 38 · 0.4.19 18 contractless yellows · the fleet conductor «Skipped (missing contract)» 10 · eligible 0).
// One pure function decides, for a cell without a contract, either a DRAFT contract (only what the cell's own fields support · the
// proof scene is a proposed name the cell's PR writes) or NEEDS-CONTRACT with the reason — the BRD queue row.
//   add door      addItem / addItems attach the draft before the cell door (src/release-loop/checklist.ts)
//   intake        `eln release checklist contract-intake` drafts the board's contractless cells (--apply) and writes the BRD queue
//   conductor     admitBoardCells names the cells it skipped as needs-contract (candidates.json · the BRD queue's live read)
// Never inferred: security4 (대표 12-17 06:5x · 12-07 «보안 4종은 사후 리뷰») — a word list always has holes, so the door never writes
// `none` by guessing. A draft carries the writer's declaration (`--security4`) or `unknown`; the cell stays pickable (security-4 is
// not a pre-land gate) and, once its PR lands, `unknown` is one input of the existing post-land security scorer (land-graph ·
// security-review.yaml weights ⊕ threshold — no number here). The proposed scene is a scene to WRITE (status new) — the judge settles
// the cell only from that scene's receipt on a real PR (대표 12-09). World-general: no host, seat or HQ path literals.
import { appendFileSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import type { GoalContract } from '../goal-contract/index.js';
import { planCellNew, type CellDoorPolicy } from '../cell-door/index.js';
import { supplyPaths } from '../supply-watermark/index.js';
import type { ChecklistItem } from '../../release-loop/checklist.js';
import { draftRows } from '../goal-contract/copied-rows.js';

export const NEEDS_CONTRACT = 'needs-contract';
/** the marker a drafted contract leaves on the cell's source line (the BRD review reads it · never a contract field) */
export const DRAFT_MARK = 'contract-draft@1';

type DraftCell = Pick<ChecklistItem, 'id' | 'title'> & Partial<Pick<ChecklistItem, 'body' | 'doneCriterion' | 'refs' | 'dataPointer' | 'dispatchKind' | 'kind' | 'contract' | 'status' | 'priority' | 'owner'>>;

export type ContractDraft =
  | { readonly outcome: 'drafted'; readonly contract: GoalContract; readonly doneProof: { universe: 'sim' | 'test'; command: string }; readonly scene: string; readonly paths: readonly string[]; readonly security4: Security4 }
  | { readonly outcome: typeof NEEDS_CONTRACT; readonly reason: string; readonly scene?: string };

export type Security4 = GoalContract['core'][number]['security4'];
export const SECURITY4: readonly Security4[] = ['none', 'secret', 'authz', 'exec-approval', 'data-loss', 'unknown'];
/** the land row hit a landed PR of an `unknown` contract carries (scored at the scorer's `unknown` weight · land-graph decide) */
export const CONTRACT_UNKNOWN_HIT = 'unknown:contract-security4';

/** A code cell: no dispatch kind (legacy = code) or `code` · a postpub check is not fleet work. */
export const isCodeCell = (c: Pick<DraftCell, 'dispatchKind' | 'kind'>): boolean => (!c.dispatchKind || c.dispatchKind === 'code') && c.kind !== 'postpub';

/** Draft a goal-contract@1 for a contractless code cell, or say why it needs one written (pure · no ledger · no scene registry read:
 *  the proposed scene is always a new one the cell's PR writes — `<default_world>/<ID>`). */
export function draftCellContract(cell: DraftCell, policy: CellDoorPolicy, security4?: Security4): ContractDraft {
  if (!isCodeCell(cell)) return { outcome: NEEDS_CONTRACT, reason: `dispatch kind ${cell.dispatchKind ?? cell.kind} — not a code cell` };
  const done = (cell.doneCriterion ?? '').replace(/\s+/gu, ' ').trim();
  if (!done) return { outcome: NEEDS_CONTRACT, reason: 'no done-when — the core claim is not written' };
  const paths = supplyPaths(cell as ChecklistItem);
  if (!paths.length) return { outcome: NEEDS_CONTRACT, reason: 'no target path (src/ · graphs/ · scripts/ … in title · body · refs)' };
  if (security4 !== undefined && !SECURITY4.includes(security4)) return { outcome: NEEDS_CONTRACT, reason: `security4 ${String(security4)} — one of ${SECURITY4.join('|')}` };
  const own = draftRows(done);
  let plan: ReturnType<typeof planCellNew>;
  try {
    plan = planCellNew({ id: cell.id, claims: [done], edges: [own.edge], dispatchKind: 'code',
      universeEvent: own.event }, policy);
  } catch (e) {
    return { outcome: NEEDS_CONTRACT, reason: `draft refused: ${e instanceof Error ? e.message : String(e)}` };
  }
  const scene = plan.newScenes[0] ?? `${policy.defaultWorld}/${cell.id}`;
  // not declared → unknown (never `none` by guess) · the post-land scorer reads it after the land
  const declared: Security4 = security4 ?? 'unknown';
  const contract: GoalContract = { ...plan.contract, core: plan.contract.core.map(row => ({ ...row, security4: declared })) };
  return { outcome: 'drafted', contract, doneProof: plan.e4, scene, paths, security4: declared };
}

export interface IntakeRow { readonly id: string; readonly version: string; readonly priority: string | null; readonly owner: string | null; readonly outcome: ContractDraft['outcome']; readonly reason?: string; readonly scene?: string }

/** The board's yellow contractless code cells → one row each (drafted · needs-contract with its reason). Pure. */
export function intakeBoard(version: string, items: readonly DraftCell[], policy: CellDoorPolicy, security4?: Security4): { rows: IntakeRow[]; drafts: Map<string, Extract<ContractDraft, { outcome: 'drafted' }>> } {
  const rows: IntakeRow[] = [];
  const drafts = new Map<string, Extract<ContractDraft, { outcome: 'drafted' }>>();
  for (const c of items) {
    if (c.status !== 'yellow' || c.contract || !isCodeCell(c)) continue;
    const d = draftCellContract(c, policy, security4);
    const base = { id: c.id, version, priority: c.priority ?? null, owner: c.owner ?? null };
    if (d.outcome === 'drafted') { drafts.set(c.id, d); rows.push({ ...base, outcome: d.outcome, scene: d.scene }); }
    else rows.push({ ...base, outcome: d.outcome, reason: d.reason, ...(d.scene ? { scene: d.scene } : {}) });
  }
  return { rows, drafts };
}

/** The draft mark on the cell's source: the proposed scene is one the cell's PR must WRITE (green only from its receipt). */
export const draftMark = (scene: string, security4: Security4 = 'unknown'): string => `${DRAFT_MARK} · 만들어야 할 장면 ${scene}(status new · 실제 PR 에 실려 GREEN 일 때만 초록) · security4 ${security4} · BRD 검토`;

/** The BRD queue file (one JSON document · rewritten each intake run) — BRD's rights turn reads it as context. */
export const needsContractQueuePath = (stateRoot: string): string => join(stateRoot, 'loop-agents', 'brd', 'needs-contract.json');
/** The undo ledger (one row per intake write · before ⊕ after) — `--undo` and BRD's act door revert exactly these writes. */
export const intakeUndoPath = (stateRoot: string): string => join(stateRoot, 'loop-agents', 'brd', 'contract-intake.jsonl');

export interface IntakeFields { readonly contract: GoalContract | null; readonly doneProof: { universe: string; command: string } | null; readonly doneCriterion: string | null; readonly source: string | null }
/** `phase: before` = written BEFORE the write (the cell as it is) · `phase: after` = the cell as the write left it (read back) ·
 *  a refused write appends its refusal on a before row. */
export interface IntakeUndoRow { readonly version: string; readonly cell: string; readonly phase: 'before' | 'after'; readonly before: IntakeFields; readonly after?: IntakeFields; readonly scene: string; readonly refused?: string }
type IntakePatch = { contract: GoalContract | null; doneProof?: { universe: string; command: string } | null; doneCriterion?: string | null; source: string | null };
export interface IntakeApplyPorts {
  /** the checklist's own set door (src/release-loop/checklist setItems) — a refusal throws and the cell stays needs-contract */
  readonly set: (id: string, patch: IntakePatch) => void;
  /** the undo ledger: a before row BEFORE the write, then an after row read back from the board */
  readonly undo: (row: IntakeUndoRow) => void;
  /** the cell as stored now (the after row's read-back) · absent → no after row (the undo then refuses that cell) */
  readonly read?: (id: string) => Partial<Pick<ChecklistItem, 'contract' | 'doneProof' | 'doneCriterion' | 'source'>> | undefined;
}
type IntakeItem = DraftCell & { doneProof?: { universe: string; command: string }; source?: string };
const fieldsOf = (x: Partial<Pick<ChecklistItem, 'contract' | 'doneProof' | 'doneCriterion' | 'source'>> | undefined): IntakeFields => ({
  contract: (x?.contract as GoalContract | undefined) ?? null, doneProof: (x?.doneProof as IntakeFields['doneProof'] | undefined) ?? null,
  doneCriterion: x?.doneCriterion ?? null, source: x?.source ?? null,
});
/** Attach up to `max` drafts through the set door · each write leaves its before row first and its read-back after row · a refused
 *  write names its reason · `capped` = drafts left for the next run (over `max`). */
export function applyIntake(version: string, items: readonly DraftCell[], drafts: ReadonlyMap<string, Extract<ContractDraft, { outcome: 'drafted' }>>, max: number, ports: IntakeApplyPorts): { applied: string[]; failed: Record<string, string>; capped: number } {
  const applied: string[] = []; const failed: Record<string, string> = {};
  const todo = [...drafts].slice(0, Math.max(0, max));
  for (const [id, d] of todo) {
    const item = items.find(i => i.id === id) as IntakeItem | undefined;
    if (!item) { failed[id] = 'cell not on the board'; continue; }
    const mark = draftMark(d.scene, d.security4);
    const source = item.source?.trim() ? `${item.source}\n${mark}` : mark;
    const row: IntakeUndoRow = { version, cell: id, phase: 'before', before: fieldsOf(item as never), scene: d.scene };
    ports.undo(row);
    try {
      ports.set(id, { contract: d.contract, ...(item.doneProof ? {} : { doneProof: d.doneProof }), source });
      applied.push(id);
    } catch (e) {
      failed[id] = e instanceof Error ? e.message : String(e);
      ports.undo({ ...row, refused: failed[id]!.slice(0, 300) });
      continue;
    }
    // the set door may also fill doneCriterion / doneProof — the after row keeps what it actually stored
    const back = ports.read?.(id);
    if (back) ports.undo({ ...row, phase: 'after', after: fieldsOf(back) });
  }
  return { applied, failed, capped: drafts.size - todo.length };
}

/** Revert exactly the intake writes of the named cells on THIS board: the latest after row of (version, cell) restores its before
 *  fields — only while every field still equals what that write left (a later edit of any of them is never clobbered · `changed`). */
export function undoIntake(rows: readonly IntakeUndoRow[], version: string, items: readonly Pick<ChecklistItem, 'id' | 'contract' | 'doneProof' | 'doneCriterion' | 'source'>[], cells: readonly string[], set: IntakeApplyPorts['set']): { reverted: string[]; changed: string[]; missing: string[] } {
  const out = { reverted: [] as string[], changed: [] as string[], missing: [] as string[] };
  for (const id of cells) {
    const row = [...rows].reverse().find(r => r.cell === id && r.version === version && r.phase === 'after' && r.after);
    const item = items.find(i => i.id === id);
    if (!row || !item) { out.missing.push(id); continue; }
    if (JSON.stringify(fieldsOf(item)) !== JSON.stringify(row.after)) { out.changed.push(id); continue; }
    set(id, { contract: null, doneProof: row.before.doneProof, doneCriterion: row.before.doneCriterion, source: row.before.source });
    out.reverted.push(id);
  }
  return out;
}

/** The bound cells (ids the PR names) whose goal contract declares security4 `unknown` on the given boards (first board wins). Pure. */
export function contractUnknownCells(ids: Iterable<string>, boards: ReadonlyArray<readonly { readonly id: string; readonly contract?: unknown }[]>): string[] {
  const out: string[] = [];
  for (const id of ids) {
    const cell = boards.map(items => items.find(x => x.id === id)).find(Boolean);
    const core = (cell?.contract as GoalContract | undefined)?.core;
    if (Array.isArray(core) && core.some(row => row?.security4 === 'unknown')) out.push(id);
  }
  return out.sort();
}

export interface ContractIntakeRun {
  readonly version: string; readonly items: readonly ChecklistItem[]; readonly policy: CellDoorPolicy; readonly stateRoot: string; readonly actor: string; readonly now: Date;
  readonly cells?: readonly string[]; readonly security4?: Security4; readonly apply: boolean; readonly undo: boolean; readonly max: number;
  readonly set: IntakeApplyPorts['set'];
  /** the cell as stored now (after-row read-back) */
  readonly read: NonNullable<IntakeApplyPorts['read']>;
}
export interface ContractIntakeOut {
  readonly version: string; readonly contractless: number; readonly drafted: number; readonly applied: string[]; readonly capped: number;
  readonly failed: Record<string, string>; readonly needsContract: IntakeRow[]; readonly undo?: ReturnType<typeof undoIntake>; readonly exitCode: 0 | 1;
}
function readUndoRows(file: string): IntakeUndoRow[] {
  let text = '';
  try { text = readFileSync(file, 'utf8'); } catch (e) { if ((e as NodeJS.ErrnoException).code === 'ENOENT') return []; throw e; }
  // a torn ledger refuses the undo (never a partial revert from a half-read file)
  return text.split('\n').filter(Boolean).map(line => JSON.parse(line) as IntakeUndoRow);
}
/** One intake run (the CLI body · BRD's act door): dry-run · apply (undo row first) · undo — and the BRD queue file (whole-board runs). */
export function runContractIntake(r: ContractIntakeRun): ContractIntakeOut {
  const items = r.cells?.length ? r.items.filter(i => r.cells!.includes(i.id)) : r.items;
  const undoFile = intakeUndoPath(r.stateRoot);
  if (r.undo) {
    const undo = undoIntake(readUndoRows(undoFile), r.version, items, r.cells ?? [], r.set);
    return { version: r.version, contractless: 0, drafted: 0, applied: [], capped: 0, failed: {}, needsContract: [], undo, exitCode: undo.changed.length || undo.missing.length ? 1 : 0 };
  }
  const { rows, drafts } = intakeBoard(r.version, items, r.policy, r.security4);
  let applied: string[] = []; let failed: Record<string, string> = {}; let capped = 0;
  if (r.apply && drafts.size) {
    mkdirSync(dirname(undoFile), { recursive: true });
    ({ applied, failed, capped } = applyIntake(r.version, items, drafts, r.max, {
      set: r.set, read: r.read,
      undo: row => appendFileSync(undoFile, `${JSON.stringify({ at: r.now.toISOString(), kind: 'contract-intake', by: r.actor, ...row })}\n`),
    }));
  }
  const needsContract = rows.filter(x => x.outcome === NEEDS_CONTRACT || failed[x.id])
    .map(x => failed[x.id] ? { ...x, outcome: NEEDS_CONTRACT, reason: `draft write refused: ${failed[x.id]}` } as IntakeRow : x);
  if (!r.cells?.length) {
    const file = needsContractQueuePath(r.stateRoot);
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, `${JSON.stringify({ at: r.now.toISOString(), version: r.version, needsContract, drafted: rows.filter(x => x.outcome === 'drafted').map(x => x.id), applied, capped }, null, 1)}\n`);
  }
  return { version: r.version, contractless: rows.length, drafted: drafts.size, applied, capped, failed, needsContract, exitCode: Object.keys(failed).length ? 1 : 0 };
}
export function formatContractIntake(o: ContractIntakeOut): string {
  if (o.undo) return `contract-intake undo ${o.version} · 되돌림 ${o.undo.reverted.length}${o.undo.changed.length ? ` · 그 뒤 바뀜(안 건드림) ${o.undo.changed.join(' ')}` : ''}${o.undo.missing.length ? ` · undo 행 없음 ${o.undo.missing.join(' ')}` : ''}`;
  return [`contract-intake ${o.version} · 계약 없는 code 칸 ${o.contractless} · 초안 ${o.drafted} · 붙임 ${o.applied.length}${o.capped ? ` · 상한 넘어 다음 차례 ${o.capped}` : ''} · needs-contract ${o.needsContract.length}`,
    ...o.needsContract.map(x => `  needs-contract ${x.id} (${x.priority ?? '-'} · ${x.owner ?? '주인 없음'}): ${x.reason}`),
    ...Object.entries(o.failed).map(([id, why]) => `  ✗ ${id}: ${why}`)].join('\n');
}
