// JUDGE-READS-EDGE-RULING — DIRECTOR's «REVIEW-<pr>-EDGE» row says that what a landed head's review left open is an edge case.
// The landing reads those rows; the judge did not, so 205 rulings of 12-23 freed no cell. This reads them for the signing.
import { readFileSync, statSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { seatStateRoot } from '../../seat/seat-identity.js';

/** `at` = the EDGE row (null = DIRECTOR ruled nothing an edge case) · `provenAt` = DIRECTOR's newest PROOF-OK row. */
export interface EdgeRuling { readonly at: string | null; readonly provenAt: string }

interface RulingRow { readonly at: string; readonly kind: string; readonly mark: string; readonly by: string; readonly writer: string }
const read = new Map<string, { key: string; rows: Map<number, RulingRow[]> }>();
const decisionsFile = () => join(dirname(seatStateRoot()), 'seats', 'OP', 'DECISIONS-OP.tsv');

/** The ruling rows by PR. One read per file version: the judge asks this for each of its ~1,800 PRs. */
function rulingRows(pr: number, file: string): readonly RulingRow[] {
  try {
    const st = statSync(file), key = `${st.ino}:${st.mtimeMs}:${st.size}`;
    let hit = read.get(file);
    if (hit?.key !== key) {
      hit = { key, rows: new Map() };
      for (const line of readFileSync(file, 'utf8').split('\n')) {
        const [at = '', name = '', body = '', by = '', writer = ''] = line.split('\t');
        const [, of, kind] = /^REVIEW-(\d+)-(.+)$/u.exec(name) ?? [], mark = /^@([0-9a-f]{12,40})(?![0-9a-f])/u.exec(body)?.[1];
        if (!of || !kind || !mark || !Number.isFinite(Date.parse(at))) continue;
        const rows = hit.rows.get(Number(of)) ?? [];
        rows.push({ at, kind, mark, by: by.trim(), writer: writer.trim() });
        hit.rows.set(Number(of), rows);
      }
      read.set(file, hit);
    }
    return hit.rows.get(pr) ?? [];
  } catch { return []; }
}

/** What a saved fact of this PR depends on: its rows once DIRECTOR sorted it, '' before that (then no row changes the answer).
 *  Without it a new ruling waited for the next refresh of an unchanged PR, six passes later (12-23: 40 of 101 sorted PRs). */
export function rulingStamp(pr: number, file = decisionsFile()): string {
  const rows = rulingRows(pr, file);
  return rows.some(r => r.kind === 'PROOF-OK' && r.by === 'DIRECTOR' && r.writer === 'DIRECTOR') ? JSON.stringify(rows) : '';
}

/** DIRECTOR read exactly this head and wrote «REVIEW-<pr>-EDGE»: the newest row DIRECTOR wrote about it is that one (a later PROOF row only sorts it). */
export function directorEdge(pr: number, head: string, file = decisionsFile()): boolean {
  return rulingRows(pr, file).filter(r => head.startsWith(r.mark) && r.by === 'DIRECTOR' && r.writer === 'DIRECTOR' && !r.kind.startsWith('PROOF-')).at(-1)?.kind === 'EDGE';
}

/** DIRECTOR's ruling for exactly this head · null = none that counts here. A finding that doubts the cell's own proof must not be closed
 *  for a signature, so a ruling counts only after its findings were sorted: a «REVIEW-<pr>-PROOF-OK» row for the head, later than
 *  every «REVIEW-<pr>-PROOF-OPEN» row. Only DIRECTOR rules and says there is no doubt (left); anyone may raise one. An unsorted ruling still lets the PR land. */
export function edgeRuling(pr: number, head: string, file = decisionsFile()): EdgeRuling | null {
  const rows = rulingRows(pr, file).filter(r => head.startsWith(r.mark));
  const own = rows.filter(r => r.by === 'DIRECTOR' && r.writer === 'DIRECTOR'), ruled = own.filter(r => r.kind === 'EDGE').at(-1);
  const last = (of: typeof rows, kind: string) => of.filter(r => r.kind === kind).reduce<RulingRow | null>((a, r) => (!a || Date.parse(r.at) >= Date.parse(a.at) ? r : a), null);
  const sorted = last(own, 'PROOF-OK'), doubt = last(rows, 'PROOF-OPEN');
  return sorted && (!doubt || Date.parse(sorted.at) > Date.parse(doubt.at)) ? { at: ruled?.at ?? null, provenAt: sorted.at } : null;
}
