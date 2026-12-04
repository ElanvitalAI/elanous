// kit/writer-seat — WHO a question about a PR or a cell goes to (AUTHOR-RESOLVE · Claude OP 12-01 08:5x).
//
// S: 12-01 08:5x the question ledger (`eln qa ledger --since 2h`) had 85 unanswered of 201 — 35 of them addressed to `AUTHOR`, a
//    placeholder nobody reads: the land graph's refusals (merge-conflict 82 % unanswered in 4 h) and the judge butler's sign
//    refusals (55 %). The land graph already named an owner per refusal case (#40846 resolveOwner), but 150 of 222 cases fell
//    to the coordinator default (TC): `hand-agy-3/…` · `hand10/…` · `hand-06/…` · `hand-cc-1/…` matched no branch rule. The judge
//    butler mailed the cell's owner — a coordinator (OP · TC) for most yellow cells — while the hand that wrote it was the
//    cell's writer. Three doors, three answers, and the view still printed AUTHOR.
// C: the writer of a PR / cell is a lookup over ledgers that already exist (the PR body «작성:» line · the branch name · the
//    board's writer event · the cell owner) — one chain, one place.
// A: {@link resolveWriterSeat} = PR body line → branch rule → the cell's writer → the cell's owner → the fallback (DSP — the one
//    assigner names a writer when nobody is named). Every pick carries its basis and the path it walked (the question row keeps
//    it: «why this seat»). The rules are the land-steward pack's `incident:` section (writer_line · branch_owners ·
//    owner_fallback) — {@link parseWriterRules} is the one parser; the land graph's incident policy and the judge butler read it.
// 세 얼굴: 관측 = the pick's `basis` ⊕ `path` on the case / question row (`eln qa ledger --json` · cases/land-refusal.jsonl why) /
//   판단 근거 = structured fields only (a PR body line · a branch name · board writer / owner fields) / 수복과 인계 = nothing named →
//   the fallback seat (DSP) assigns a writer; a bad rule in the YAML is skipped, never a crash.

import { evidencePrRefs } from '../../release-loop/green-triage.js';

export interface BranchRule { readonly re: RegExp; readonly seat: string }
export interface WriterRules {
  /** PR body line naming the writer seat; capture group 1 = the seat. */
  readonly writerLine: RegExp;
  /** Branch → seat, first match wins; `$1`… in `seat` are the capture groups (upper-cased). */
  readonly branchRules: readonly BranchRule[];
  /** The seat when nothing names a writer (the assigner). */
  readonly fallback: string;
}

export type WriterBasis = 'pr-body' | 'branch' | 'cell-writer' | 'cell-owner' | 'fallback';
export interface WriterPick {
  readonly seat: string;
  readonly basis: WriterBasis;
  /** The chain walked, in order: `pr-body ✗ · branch hand-agy-3/x ✓` — the question row's «why this seat». */
  readonly path: string;
}

export interface WriterInput {
  readonly pr?: { readonly body?: string | null; readonly headRef?: string | null } | null;
  /** The board cell the question is about: its live writer seat and its owner (`OP/claude` → OP). */
  readonly cell?: { readonly writer?: string | null; readonly owner?: string | null } | null;
}

const DEFAULT_WRITER_LINE = '^\\s*(?:작성(?:\\s*자리)?|writer(?:-seat)?)\\s*[:：]\\s*([A-Za-z][A-Za-z0-9-]*)';
const SEAT = /^[A-Z][A-Z0-9_-]{0,63}$/u;
const up = (s: string): string => s.trim().toUpperCase();
/** A board seat field (`OP/claude` · `HAND-03` · `-`) → its seat, or null when it names nobody. */
export const seatOf = (v: string | null | undefined): string | null => {
  const s = up((v ?? '').split('/')[0] ?? '');
  return s && s !== '-' && s !== 'NONE' && SEAT.test(s) ? s : null;
};

/** Parse the writer rules from the land-steward pack's `incident:` section (raw YAML object). Bad regex / missing → defaults;
 *  a branch rule whose regex does not compile is skipped. Never throws. */
export function parseWriterRules(section: unknown, fallbackDefault = 'DSP'): WriterRules {
  const s = section && typeof section === 'object' && !Array.isArray(section) ? section as Record<string, unknown> : {};
  const lineSrc = typeof s.writer_line === 'string' && s.writer_line.trim() ? s.writer_line.trim() : DEFAULT_WRITER_LINE;
  let writerLine: RegExp;
  try { writerLine = new RegExp(lineSrc, 'imu'); } catch { writerLine = new RegExp(DEFAULT_WRITER_LINE, 'imu'); }
  const branchRules: BranchRule[] = [];
  for (const r of Array.isArray(s.branch_owners) ? s.branch_owners : []) {
    const x = (r ?? {}) as { match?: unknown; seat?: unknown };
    if (typeof x.match !== 'string' || typeof x.seat !== 'string' || !x.seat.trim()) continue;
    try { branchRules.push({ re: new RegExp(x.match, 'iu'), seat: x.seat.trim() }); } catch { /* a bad rule is skipped */ }
  }
  const fb = typeof s.owner_fallback === 'string' && SEAT.test(up(s.owner_fallback)) ? up(s.owner_fallback) : fallbackDefault;
  return { writerLine, branchRules, fallback: fb };
}

/** The seat a question about this PR / cell goes to: PR body line → branch rule → cell writer → cell owner → fallback. Pure. */
export function resolveWriterSeat(input: WriterInput, rules: WriterRules): WriterPick {
  const path: string[] = [];
  const done = (seat: string, basis: WriterBasis, note: string): WriterPick => ({ seat, basis, path: [...path, `${basis} ${note} ✓`].join(' · ') });
  const pr = input.pr ?? null;
  if (pr) {
    const m = (pr.body ?? '').match(rules.writerLine);
    const s = m?.[1] ? seatOf(m[1]) : null;
    if (s) return done(s, 'pr-body', s);
    path.push('pr-body ✗');
    const ref = (pr.headRef ?? '').trim();
    if (ref) {
      for (const r of rules.branchRules) {
        const b = ref.match(r.re);
        if (!b) continue;
        const seat = seatOf(r.seat.replace(/\$(\d)/gu, (_, i: string) => b[Number(i)] ?? ''));
        if (seat) return done(seat, 'branch', `${ref} → ${seat}`);
      }
      path.push(`branch ${ref} ✗`);
    } else path.push('branch ✗');
  }
  const cell = input.cell ?? null;
  const writer = seatOf(cell?.writer);
  if (writer) return done(writer, 'cell-writer', writer);
  if (cell) path.push('cell-writer ✗');
  const owner = seatOf(cell?.owner);
  if (owner) return done(owner, 'cell-owner', owner);
  if (cell) path.push('cell-owner ✗');
  return done(rules.fallback, 'fallback', rules.fallback);
}

/** QA-UP-JUDGE-SIGN-REFUSED-B5545E: the cell-shaped minimum the picker reads (structural — judge-butler's CellIn satisfies it). */
export interface RefusalOwnerCellIn { readonly evidence?: string; readonly owner?: string | null; readonly writerSeat?: string | null }
/** QA-UP-JUDGE-SIGN-REFUSED-B5545E: the PR-fact minimum the picker reads (structural — judge-butler's PrFacts satisfies it). */
export interface RefusalOwnerPrIn { readonly body?: string | null; readonly headRef?: string | null }

/** QA-UP-JUDGE-SIGN-REFUSED-B5545E: pick the owner of a judge refusal without bypassing coordinators straight to L0 (OP).
 *  Order: cited PR body «작성:» / branch rule (newest PR first, skipping L0) → cell writer → non-L0 cell owner → fallback (DSP).
 *  Lives in the kit (not judge-butler) so the supervisor roots grow no new export (PLUGIN-FIRST-RATCHET). */
export function resolveJudgeRefusalOwner(
  cell: RefusalOwnerCellIn | null | undefined,
  prFacts: ReadonlyMap<number, RefusalOwnerPrIn>,
  rules: WriterRules,
  l0 = 'OP',
): WriterPick {
  const l0Seat = seatOf(l0) ?? 'OP';
  const prs = evidencePrRefs(cell?.evidence ?? '').slice().reverse();
  const prSkips: string[] = [];
  for (const pr of prs) {
    const f = prFacts.get(pr);
    if (!f || (f.body == null && !f.headRef)) continue;
    const pick = resolveWriterSeat({ pr: { body: f.body, headRef: f.headRef }, cell: null }, rules);
    if ((pick.basis === 'pr-body' || pick.basis === 'branch') && pick.seat !== l0Seat) return pick;
    prSkips.push(`pr#${pr}:${pick.basis === 'pr-body' || pick.basis === 'branch' ? `${pick.seat}(L0-skip)` : '✗'}`);
  }
  const ownerSeat = seatOf(cell?.owner);
  const skipL0Owner = ownerSeat === l0Seat;
  const pick = resolveWriterSeat(
    { cell: cell ? { writer: cell.writerSeat ?? null, owner: skipL0Owner ? null : (cell.owner ?? null) } : null },
    rules,
  );
  const prefix = [...prSkips, ...(skipL0Owner && pick.basis === 'fallback' ? [`cell-owner ${l0Seat} (L0→${rules.fallback}) ✗`] : [])];
  return prefix.length ? { ...pick, path: `${prefix.join(' · ')} · ${pick.path}` } : pick;
}
