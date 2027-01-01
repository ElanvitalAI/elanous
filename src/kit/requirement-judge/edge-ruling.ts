// JUDGE-READS-EDGE-RULING — DIRECTOR's «REVIEW-<pr>-EDGE» row says that what a landed head's review left open is an edge case.
// The landing reads those rows; the judge did not, so 205 rulings of 12-23 freed no cell. This reads them for the signing.
import { statSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { seatStateRoot } from '../../seat/seat-identity.js';
import { readJsonlTail, type JsonlTailState } from '../incremental-tail/index.js';

/** `at` = the EDGE row (null = DIRECTOR ruled nothing an edge case) · `provenAt` = DIRECTOR's newest PROOF-OK row · `scenes` = the scenes that
 *  row names («scene: <world>/<ID>»). */
export interface EdgeRuling { readonly at: string | null; readonly provenAt: string; readonly scenes?: readonly string[] }

interface RulingRow { readonly at: string; readonly kind: string; readonly mark: string; readonly by: string; readonly writer: string; readonly scenes?: readonly string[] }
type ParsedDecisionLine =
  | { readonly kind: 'ruling'; readonly pr: number; readonly row: RulingRow }
  | { readonly kind: 'scene-proof'; readonly key: string }
  | { readonly kind: 'refusal'; readonly cell: string; readonly stands: boolean }
  | { readonly kind: 'no-edge'; readonly cell: string }
  | { readonly kind: 'again'; readonly cell: string; readonly at: string };

interface DecisionIndex {
  cursor: JsonlTailState<ParsedDecisionLine> | null;
  changed?: number;
  rows: Map<number, RulingRow[]>;
  sceneProofs: Set<string>;
  noEdges: Set<string>;
  refused: Set<string>;
  again: Map<string, string>;
}
const read = new Map<string, DecisionIndex>();
const decisionsFile = () => join(dirname(seatStateRoot()), 'seats', 'OP', 'DECISIONS-OP.tsv');

function decodeDecisionLine(line: string): ParsedDecisionLine | null {
  if (!line.trim()) return null;
  const [at = '', name = '', body = '', by = '', writer = ''] = line.split('\t');
  const trimmedBy = by.trim(), trimmedWriter = writer.trim();
  // Explicit approval to remove a named boundary, scoped to one exact cell.
  if (name.startsWith('NO-EDGE-') && name.length > 8 && trimmedBy === 'DIRECTOR' && trimmedWriter === 'DIRECTOR' && Number.isFinite(Date.parse(at)))
    return { kind: 'no-edge', cell: name.slice(8) };
  // DIRECTOR read a sensitive cell and lets exactly this one go again after a start that failed.
  const [, againCell] = /^GREEN-AGAIN-(.+)-OK$/u.exec(name) ?? [];
  if (againCell && trimmedBy === 'DIRECTOR' && trimmedWriter === 'DIRECTOR' && Number.isFinite(Date.parse(at))) return { kind: 'again', cell: againCell, at };
  // DIRECTOR read the proof of a cell and refused it by name, or took that back.
  const [, refusedCell, said] = /^SCENE-PROOF-(.+)-(NO|NO-LIFTED)$/u.exec(name) ?? [];
  if (refusedCell && trimmedBy === 'DIRECTOR' && trimmedWriter === 'DIRECTOR' && Number.isFinite(Date.parse(at))) return { kind: 'refusal', cell: refusedCell, stands: said === 'NO' };
  if (name.startsWith('SCENE-PROOF-') && name.endsWith('-OK') && trimmedBy === 'DIRECTOR' && trimmedWriter === 'DIRECTOR') {
    const proofMark = /^@([0-9a-f]{12})(?![0-9a-f])/u.exec(body)?.[1];
    if (proofMark) return { kind: 'scene-proof', key: `${name}\0${proofMark}` };
  }
  const [, of, kind] = /^REVIEW-(\d+)-(.+)$/u.exec(name) ?? [], mark = /^@([0-9a-f]{12,40})(?![0-9a-f])/u.exec(body)?.[1];
  if (!of || !kind || !mark || !Number.isFinite(Date.parse(at))) return null;
  const scenes = kind === 'PROOF-OK' ? [...new Set([...body.matchAll(/\bscene:\s*([^\s;,]+)/gu)].map(m => m[1]!))] : [];
  return { kind: 'ruling', pr: Number(of), row: { at, kind, mark, by: trimmedBy, writer: trimmedWriter, ...(scenes.length ? { scenes } : {}) } };
}

function decisionIndex(file: string): DecisionIndex | null {
  try {
    let hit = read.get(file);
    const st = statSync(file, { throwIfNoEntry: false });
    const priorBytes = hit?.cursor ? hit.cursor.offset + hit.cursor.partial.length : -1;
    const reset = !!(st && hit?.cursor && st.size === priorBytes && hit.changed !== st.ctimeMs);
    const tail = readJsonlTail(file, reset ? null : hit?.cursor, { decode: decodeDecisionLine, decodeTrailing: decodeDecisionLine });
    if (!tail.state) { read.delete(file); return null; }
    if (!hit || tail.kind === 'full') hit = { cursor: null, rows: new Map(), sceneProofs: new Set(), noEdges: new Set(), refused: new Set(), again: new Map() };
    for (let i = tail.rows.length - tail.added; i < tail.rows.length; i++) {
      const item = tail.rows[i]!;
      if (item.kind === 'scene-proof') { hit.sceneProofs.add(item.key); continue; }
      if (item.kind === 'refusal') { if (item.stands) hit.refused.add(item.cell); else hit.refused.delete(item.cell); continue; }
      if (item.kind === 'again') { if (Date.parse(item.at) > Date.parse(hit.again.get(item.cell) ?? '1970-01-01')) hit.again.set(item.cell, item.at); continue; }
      if (item.kind === 'no-edge') { hit.noEdges.add(item.cell); continue; }
      const rows = hit.rows.get(item.pr) ?? [];
      rows.push(item.row);
      hit.rows.set(item.pr, rows);
    }
    hit.changed = st?.ctimeMs;
    hit.cursor = { ...tail.state, rows: [] };
    read.set(file, hit);
    return hit;
  } catch { return null; }
}

/** The ruling rows by PR. Incremental tail read per file version: the judge asks this for each of its ~1,800 PRs. */
function rulingRows(pr: number, file: string): readonly RulingRow[] {
  return decisionIndex(file)?.rows.get(pr) ?? [];
}

/** What a saved fact of this PR depends on: its rows once DIRECTOR sorted it, '' before that (then no row changes the answer).
 *  Without it a new ruling waited for the next refresh of an unchanged PR, six passes later (12-23: 40 of 101 sorted PRs). */
export function rulingStamp(pr: number, file = decisionsFile()): string {
  const rows = rulingRows(pr, file);
  return rows.some(r => r.kind === 'PROOF-OK' && r.by === 'DIRECTOR' && r.writer === 'DIRECTOR') ? JSON.stringify(rows) : '';
}

/** Cells whose scene proof DIRECTOR read himself: «SCENE-PROOF-<CELL>-OK» with «@<mark of the reading>». Money, secrets, deletion and
 *  customer cells are signed by a scene proof only with that row. A changed reading has another mark and waits again. */
export function directorReadProof(cell: string, mark: string, file = decisionsFile()): boolean {
  return decisionIndex(file)?.sceneProofs.has(`SCENE-PROOF-${cell}-OK\0${mark}`) ?? false;
}

/** DIRECTOR refused this cell by name: «SCENE-PROOF-<CELL>-NO», until «SCENE-PROOF-<CELL>-NO-LIFTED». A later «-OK» signs one reading and lifts nothing. */
export function directorRefused(cell: string, file = decisionsFile()): boolean {
  return decisionIndex(file)?.refused.has(cell) ?? false;
}

/** When DIRECTOR last wrote «GREEN-AGAIN-<CELL>-OK»: a sensitive cell whose start failed may go again. The door counts each row once. */
export function directorAgain(cell: string, file = decisionsFile()): string | undefined {
  return decisionIndex(file)?.again.get(cell);
}

/** DIRECTOR read exactly this head and wrote «REVIEW-<pr>-EDGE»: the newest row DIRECTOR wrote about it is that one (a later PROOF row only sorts it). */
export function directorEdge(pr: number, head: string, file = decisionsFile()): boolean {
  return rulingRows(pr, file).filter(r => head.startsWith(r.mark) && r.by === 'DIRECTOR' && r.writer === 'DIRECTOR' && !r.kind.startsWith('PROOF-')).at(-1)?.kind === 'EDGE';
}

/** A DIRECTOR decision explicitly allowing this cell's named edge to be removed. */
export function directorAllowsNoEdge(cell: string, file = decisionsFile()): boolean {
  return decisionIndex(file)?.noEdges.has(cell) ?? false;
}

/** DIRECTOR's ruling for exactly this head · null = none that counts here. A finding that doubts the cell's own proof must not be closed
 *  for a signature, so a ruling counts only after its findings were sorted: a «REVIEW-<pr>-PROOF-OK» row for the head, later than
 *  every «REVIEW-<pr>-PROOF-OPEN» row. Only DIRECTOR rules and says there is no doubt (left); anyone may raise one. An unsorted ruling still lets the PR land. */
export function edgeRuling(pr: number, head: string, file = decisionsFile()): EdgeRuling | null {
  const rows = rulingRows(pr, file).filter(r => head.startsWith(r.mark));
  const own = rows.filter(r => r.by === 'DIRECTOR' && r.writer === 'DIRECTOR'), ruled = own.filter(r => r.kind === 'EDGE').at(-1);
  const last = (of: typeof rows, kind: string) => of.filter(r => r.kind === kind).reduce<RulingRow | null>((a, r) => (!a || Date.parse(r.at) >= Date.parse(a.at) ? r : a), null);
  const sorted = last(own, 'PROOF-OK'), doubt = last(rows, 'PROOF-OPEN');
  return sorted && (!doubt || Date.parse(sorted.at) > Date.parse(doubt.at)) ? { at: ruled?.at ?? null, provenAt: sorted.at, ...(sorted.scenes ? { scenes: sorted.scenes } : {}) } : null;
}
