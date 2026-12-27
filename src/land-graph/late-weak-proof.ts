// LATE-WEAK-PROOF-REMEASURES-CELL (DIRECTOR 12-23). A landed PR is reviewed after it lands, sometimes after its cell was signed: #51070 was signed at
// 05:36 KST and at 11:26 its review said the scene answers for the product it should call. The judge reads that mark only before it signs.
//
// 세 얼굴: 관측 = <stateRoot>/land-graph/late-weak-proof.json → the post-land line of `eln land graph status` · 판단 근거 = the newest review of the very head the
// green cell was signed on, or a PROOF-OPEN row for it · 수복과 인계 = one line on the cell and one ownerless goal that measures it again. The cell stays
// green until that goal has run. A read or a write that fails is tried again on the next pass.
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { cellHoldMark, isUnfinished } from '../kit/review-loop/proof.js';
import type { ChecklistItem } from '../release-loop/checklist.js';
import { OTHER_BOARD, type RepairCellDeps } from './repair-cell.js';

export interface LateWeakProofPorts {
  readonly stateRoot: string;
  /** The text of the rulings file (DECISIONS-OP.tsv) · null = it cannot be read. */
  rulings(): string | null;
  /** Every board with its cells. */
  boards(): readonly { readonly version: string; readonly items: readonly ChecklistItem[] }[];
  /** Adds the line to the cell's evidence · false = not written. */
  note(version: string, id: string, line: string): boolean;
  readonly cells: Pick<RepairCellDeps, 'board' | 'add'>;
}
export interface LateWeakProofState {
  readonly at: string; readonly unmeasured: string | null;
  /** Green cells whose signed head has an open doubt on its proof · of those with no goal yet (0 is normal). */
  readonly doubted: readonly string[]; readonly missing: readonly string[]; readonly opened: readonly string[];
}
type Doubt = { readonly finding: string };

const stateFile = (root: string): string => join(root, 'land-graph', 'late-weak-proof.json');
const headKey = (pr: number | string, head: string): string => `${pr}@${head.slice(0, 12)}`;
export const remeasureIdOf = (cell: string): string => `REMEASURE-${cell}`;

/** The doubts of the newest completed review of each head. A later review of the same head that has none ends them. */
export function ledgerDoubts(text: string): Map<string, Doubt> {
  const out = new Map<string, Doubt>();
  for (const line of text.split('\n')) {
    if (!line.includes('"result"')) continue;
    let row: { phase?: unknown; meta?: { pr?: unknown; head?: unknown; reviewed?: unknown; findings?: unknown } };
    try { row = JSON.parse(line) as typeof row; } catch { continue; } // a torn row is the review's own reader's to report
    const m = row.meta;
    if (row.phase !== 'result' || m?.reviewed !== true || typeof m.head !== 'string' || !Array.isArray(m.findings)) continue;
    const doubt = (m.findings as { text?: unknown; fixed?: true }[]).find(f => typeof f.text === 'string' && isUnfinished({ text: f.text, fixed: f.fixed === true ? true : undefined }));
    const key = headKey(String(m.pr), m.head);
    if (doubt) out.set(key, { finding: String(doubt.text) }); else out.delete(key);
  }
  return out;
}

/** `REVIEW-<pr>-PROOF-OPEN` doubts a head whoever wrote it. `-PROOF-OK` ends a doubt only when the DIRECTOR wrote it: both author columns say so. */
export function ruledDoubts(text: string): { open: Map<string, Doubt>; ok: Set<string> } {
  const open = new Map<string, Doubt>(), ok = new Set<string>();
  for (const line of text.split('\n')) {
    const [, id = '', said = '', ...by] = line.split('\t');
    const pr = /^REVIEW-(\d+)-PROOF-(OPEN|OK)$/.exec(id), head = /@([0-9a-f]{12})/.exec(said)?.[1];
    if (!pr || !head) continue;
    if (pr[2] === 'OPEN') open.set(headKey(pr[1]!, head), { finding: said });
    else if (by.length === 2 && by.every(b => b.trim() === 'DIRECTOR')) ok.add(headKey(pr[1]!, head));
  }
  return { open, ok };
}

function remeasureInput(cell: string, version: string, pr: string, head: string, doubt: Doubt): Parameters<RepairCellDeps['add']>[1] {
  const id = remeasureIdOf(cell), proof = { kind: 'sim', ref: `judge/GOAL-${id}-PROOF`, status: 'new' } as const;
  return {
    id, source: `PR #${pr}`, dispatchKind: 'code', priority: 'P0',
    title: `Measure the signed cell ${cell} again through the real entrance`,
    body: [`${cell} (board ${version}) is signed green on #${pr}@${head}. A review that ended after the signature doubts its proof:`, '', `- ${doubt.finding}`, '',
      'Read it on current main first. Write the scene that goes through the real entrance and stands in only for what is outside the product, then take the change out once and see the scene turn red.',
      `The cell stays green until this is measured. If the new scene is red on main, ${cell} goes back from green with that result as its reason, and the product is repaired (DIRECTOR 12-23).`].join('\n'),
    contract: {
      contract: 'goal-contract@1', sim: { device: 'judge', status: 'exists' },
      core: [{ id: 'C1', claim: `What ${cell} promises happens through the real entrance on main, and the scene is red when the change is taken out`, security4: 'none', proof }],
      edges: [{ id: 'E1', case: 'The new scene is red on main', expect: 'fixed', proof }],
      universe: [{ id: 'U1', universe: 'test', event: `The real entrance of ${cell} runs with only its outside stood in for`, proof }],
    },
  };
}

export function readLateWeakProof(root: string): LateWeakProofState | null {
  try { return JSON.parse(readFileSync(stateFile(root), 'utf8')) as LateWeakProofState; } catch { return null; }
}
/** '' = nothing doubted. */
export function lateWeakProofStatus(root: string): string {
  const s = readLateWeakProof(root);
  if (!s) return '';
  if (s.unmeasured) return ` · 서명 뒤 증명 부족 미측정 (${s.unmeasured})`;
  return s.doubted.length ? ` · 서명 뒤 증명 부족 ${s.doubted.length} · 다시 재기 칸 없음 ${s.missing.length}` : '';
}

/** One pass: a green cell signed on a head whose proof is doubted gets its line and its goal, once. null = the last pass that
 *  could measure is younger than `gapSec`. */
export function remeasureLateWeakProofs(p: LateWeakProofPorts, now: Date, o: { gapSec: number; perPass: number }): LateWeakProofState | null {
  const last = readLateWeakProof(p.stateRoot);
  if (last && !last.unmeasured && now.getTime() - Date.parse(last.at) < o.gapSec * 1000) return null;
  const save = (s: Omit<LateWeakProofState, 'at'>): LateWeakProofState => {
    const row = { at: now.toISOString(), ...s }, file = stateFile(p.stateRoot);
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(`${file}.${process.pid}`, JSON.stringify(row)); renameSync(`${file}.${process.pid}`, file);
    return row;
  };
  try {
    const rulings = p.rulings();
    if (rulings === null) throw new Error('rulings unreadable');
    const ledger = join(p.stateRoot, 'stage-ledger', 'review.jsonl'), { open, ok } = ruledDoubts(rulings);
    // the file before the last rotation comes first: the newest review of a head wins
    const doubts = new Map([...open, ...ledgerDoubts([`${ledger}.1`, ledger].filter(existsSync).map(f => readFileSync(f, 'utf8')).join('\n'))].filter(([k]) => !ok.has(k)));
    if (!doubts.size) return save({ unmeasured: null, doubted: [], missing: [], opened: [] });
    const board = p.cells.board();
    if (!board) throw new Error('no current board');
    const boards = p.boards(), have = new Set([...board.ids, ...boards.flatMap(b => b.items.map(i => i.id))]);
    const doubted: string[] = [], missing: string[] = [], opened: string[] = [];
    for (const { version, items } of boards) for (const cell of items) {
      if (cell.status !== 'green' || doubted.includes(cell.id)) continue;
      const signed = [...(cell.evidence ?? '').matchAll(/#(\d+)@([0-9a-f]{12})/g)].find(m => doubts.has(headKey(m[1]!, m[2]!)));
      if (!signed) continue;
      const [, pr, head] = signed as unknown as [string, string, string], doubt = doubts.get(headKey(pr, head))!, id = remeasureIdOf(cell.id);
      doubted.push(cell.id);
      if (!have.has(id)) {
        if (opened.length >= o.perPass) { missing.push(cell.id); continue; }
        try { p.cells.add(board.version, remeasureInput(cell.id, version, pr, head, doubt)); opened.push(id); }
        catch (e) { if (!OTHER_BOARD.test(String(e))) { missing.push(cell.id); continue; } }
      }
      p.note(version, cell.id, `${cellHoldMark(doubt.finding) ?? '증명 부족:'} #${pr} 의 뒤 리뷰가 증명을 의심한다 · 다시 재는 칸 ${id} · 결과가 나올 때까지 초록`);
    }
    return save({ unmeasured: null, doubted, missing, opened });
  } catch (e) { return save({ unmeasured: String(e).slice(0, 160), doubted: last?.doubted ?? [], missing: last?.missing ?? [], opened: [] }); }
}
