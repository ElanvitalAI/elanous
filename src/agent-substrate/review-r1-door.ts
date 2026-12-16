// REVIEW-TRIAGE-AT-HAND-DOOR (0.4.16 P0 · owner REVIEW-LOOP · 대표 12-14 19:0x «1라운드에서 평가하고 한 번만») — the hand's review door
// (`eln self review` · self-review-cli.ts) applies the r1 evaluation (kit/review-loop/r1-eval.ts · graphs/policies/review-r1-eval.yaml):
//   first FAIL of the PR → the evaluation (r1 cores · edges with disposition) is saved on that row and printed; the row's must list is
//     the r1 cores only (scene edges ride as edges with their proof scene · rejected / cell / post-land leave the must list)
//   any later round → the r1 gate: FAIL only while an r1 core is open (or comes back) · a new finding never blocks
//   past the round cap → a round only while an r1 core is open (r1CapState)
// The classification is the waiver judge's own reader (review-finding-triage.ts) — no second classifier.
// 세 얼굴: 관측 = the row fields `r1Eval` · `r1Gate` · `modelVerdict` ⊕ review-triage/r1-eval.jsonl ⊕ review-triage/status.json /
//          판단 근거 = review-r1-eval.yaml ⊕ review-finding-triage.yaml ⊕ the PR's first FAIL row /
//          수복과 인계 = core → the author · scene → the proof scene · reject → the PR comment · requirement → a decision.
import { edgeRecipes } from '../kit/review-loop/proof.js';
import {
  appendR1Ledger, evaluateRound1, findR1, gateLaterRound, isLateFindingConfirmation, openR1Core, readPrReviewRows, readR1Eval, rejectComment, renderR1Eval, renderR1Gate,
  sameClaimWith, tryLoadR1EvalPolicy, writeR1Status, type LedgerRow, type R1Eval, type R1EvalPolicy, type R1Gate, type SameClaim,
} from '../kit/review-loop/r1-eval.js';
import { tryLoadReviewTriagePolicy, type ReviewTriagePolicy } from '../land-graph/review-finding-triage.js';

export interface R1DoorPolicies { readonly r1: R1EvalPolicy; readonly triage: ReviewTriagePolicy; readonly same: SameClaim }

/** Both policies readable and on · null = the door keeps its old behavior (never a silent pass). */
export function loadR1DoorPolicies(): R1DoorPolicies | null {
  const r1 = tryLoadR1EvalPolicy();
  const triage = tryLoadReviewTriagePolicy();
  if (!r1?.enabled || !triage?.enabled) return null;
  return { r1, triage, same: sameClaimWith(r1, triage) };
}

/** The proof scene id of an edge — the existing recipe (kit/review-loop/proof.ts · review-core-edge.yaml), never a new id scheme. */
export const edgeSceneOf = (owner: string) => (text: string): string => edgeRecipes([{ text, class: 'edge' }], owner)[0]?.scene ?? '';

/** Diff size for the split suggestion (files ⊕ changed lines) · null = no diff. */
export function diffSize(diff: string | undefined, files: number): { files: number; lines: number } | null {
  if (!diff) return null;
  let lines = 0;
  for (const l of diff.split('\n')) if ((l.startsWith('+') && !l.startsWith('+++')) || (l.startsWith('-') && !l.startsWith('---'))) lines += 1;
  return { files, lines };
}

export interface R1CapState { readonly open: number; readonly r1Head: string; readonly lateWarningHead?: string; readonly openCores: readonly string[] }

/** Past the round cap: the PR's r1 cores still open after its latest saved round · null = no r1 evaluation (old cap release). */
export function r1CapState(pr: string, root: string, owner: string, pol: R1DoorPolicies | null = loadR1DoorPolicies()): R1CapState | null {
  if (!pol) return null;
  const rows = readPrReviewRows(pr, root);
  const found = findR1(rows);
  if (!found) return null;
  const open = openR1Core(rows, found, pol.same);
  const latest = rows.at(-1);
  return { open: open.length, r1Head: found.row.head, openCores: open,
    ...(latest && !open.length && isLateFindingConfirmation(latest.row) ? { lateWarningHead: latest.head } : {}) };
}

export interface R1DoorReview {
  readonly verdict: string;
  readonly mustFix: string[];
  readonly shouldFix: string[];
  readonly findings?: unknown;
}
export interface R1DoorResult {
  /** r1 = the first FAIL evaluated now · r1-repeat = the r1 head reviewed again (the saved evaluation applied · no new comment) ·
   *  gate = a later round. */
  readonly mode: 'r1' | 'r1-repeat' | 'gate';
  readonly r1: R1Eval;
  readonly gate?: R1Gate;
  readonly modelVerdict: string;
  /** The review after the door (verdict · must · should · structured findings). */
  readonly review: { verdict: string; mustFix: string[]; shouldFix: string[]; findings?: unknown };
  /** Fields the saved row carries. */
  readonly fields: Record<string, unknown>;
  readonly print: string;
  readonly rejectComment: string | null;
  /** Is a text one of the r1 cores (the only findings that may stay core on this row)? */
  readonly isCore: (text: string) => boolean;
  /** Is a text an r1 core still open after this round (r1 mode: every core)? */
  readonly isOpen: (text: string) => boolean;
}

/** Rewrite structured findings (`[{text, class}]`): keep only `core` texts as core · `edge` texts as edges · drop the rest. */
function rewriteFindings(findings: unknown, core: readonly string[], edge: readonly string[]): unknown {
  if (!Array.isArray(findings)) return findings;
  return findings.flatMap((f) => {
    if (!f || typeof f !== 'object' || typeof (f as { text?: unknown }).text !== 'string') return [f];
    const text = (f as { text: string }).text;
    if (core.includes(text)) return [{ ...(f as object), class: 'core' }];
    if (edge.includes(text)) return [{ ...(f as object), class: 'edge' }];
    return [];
  });
}

/** The door on one reviewed result (pure over the saved rows · the caller persists, prints and appends the ledger row). */
export function applyR1Door(i: { pr: string; head: string; at: string; root: string; owner: string; review: R1DoorReview;
  size: { files: number; lines: number } | null;
  /** The reviewer's own verdict before a delta round recomputed it (#46362 terra r1 #4) · absent = review.verdict. */
  modelVerdict?: string; modelCoreFindings?: readonly string[] }, pol: R1DoorPolicies | null = loadR1DoorPolicies()): R1DoorResult | null {
  if (!pol) return null;
  const sceneOf = edgeSceneOf(i.owner);
  const head = i.head.toLowerCase();
  // Every saved row of the PR, this head's too: a re-review of the r1 head finds its saved evaluation (#46362 terra r1 #1).
  const found = findR1(readPrReviewRows(i.pr, i.root));
  const modelVerdict = String(i.modelVerdict ?? i.review.verdict).toLowerCase();
  const pr = Number(i.pr);
  if (found && found.r1.head.toLowerCase() === head) {
    // The r1 head again: the saved evaluation decides (never a second evaluation · never a second reject comment).
    const r1 = found.r1;
    const core = i.review.mustFix.filter(m => r1.core.some(c => pol.same(c.text, m)));
    const keep = [...i.review.shouldFix, ...i.review.mustFix.filter(m => !core.includes(m) && r1.edges.some(e => e.disposition === 'scene' && pol.same(e.text, m)))];
    const isCore = (t: string) => r1.core.some(c => pol.same(c.text, t));
    return {
      mode: 'r1-repeat', r1, modelVerdict, isCore, isOpen: isCore,
      review: { verdict: i.review.verdict, mustFix: core, shouldFix: keep,
        ...(i.review.findings !== undefined ? { findings: rewriteFindings(i.review.findings, core, keep) } : {}) },
      fields: { r1Eval: r1, modelVerdict, r1Door: { mode: 'r1-repeat', source: found.source } },
      print: renderR1Eval(r1, pol.r1),
      rejectComment: null,
    };
  }
  if (!found) {
    if (modelVerdict !== 'fail') return null;
    const r1 = evaluateRound1({ pr, head, at: i.at, mustFix: i.review.mustFix, shouldFix: i.review.shouldFix, size: i.size, sceneOf }, pol.triage, pol.r1);
    const core = r1.core.map(c => c.text);
    const sceneMust = r1.edges.filter(e => e.source === 'must' && e.disposition === 'scene').map(e => e.text);
    const keptShould = r1.edges.filter(e => e.source === 'should' && e.disposition === 'scene').map(e => e.text);
    const isCore = (t: string) => core.includes(t);
    return {
      mode: 'r1', r1, modelVerdict, isCore, isOpen: isCore,
      // The reviewer's verdict stands on r1 (no r1 to gate against): a FAIL with no r1 core goes to the waiver judge (DELEGATION).
      review: { verdict: i.review.verdict, mustFix: core, shouldFix: [...keptShould, ...sceneMust],
        ...(i.review.findings !== undefined ? { findings: rewriteFindings(i.review.findings, core, [...keptShould, ...sceneMust]) } : {}) },
      fields: { r1Eval: r1, modelVerdict, r1Door: { mode: 'r1', source: 'saved' } },
      print: renderR1Eval(r1, pol.r1),
      rejectComment: rejectComment(r1),
    };
  }
  const demotedCore = (modelVerdict === 'fail' || modelVerdict === 'warn' ? i.modelCoreFindings ?? [] : [])
    .filter(text => found.r1.core.some(c => pol.same(c.text, text)) && !i.review.mustFix.some(m => pol.same(m, text)));
  const gate = gateLaterRound(found.r1, [...i.review.mustFix, ...demotedCore], pol.same, pol.triage, pol.r1, sceneOf);
  const verdict = gate.blocking.length ? 'fail' : 'pass';
  const lateScene = gate.late.filter(e => e.disposition === 'scene').map(e => e.text);
  const should = [...i.review.shouldFix.filter(s => !gate.blocking.includes(s)), ...lateScene];
  return {
    mode: 'gate', r1: found.r1, gate, modelVerdict, isCore: (t: string) => found.r1.core.some(c => pol.same(c.text, t)),
    isOpen: (t: string) => gate.open.some(o => pol.same(o, t)),
    review: { verdict, mustFix: [...gate.blocking], shouldFix: should,
      ...(i.review.findings !== undefined ? { findings: rewriteFindings(i.review.findings, gate.blocking, should) } : {}) },
    // Every later row carries the r1 evaluation too (a same-head re-save never loses it).
    fields: { r1Eval: found.r1, r1Gate: gate, modelVerdict, r1Door: { mode: 'gate', source: found.source } },
    print: renderR1Gate(gate, modelVerdict, verdict),
    rejectComment: null,
  };
}

/** The ledger rows of one saved review row (the fields the door wrote · a row without them = a plain round). */
export function ledgerRowsOf(row: Record<string, unknown>, pr: number, head: string, at: string): LedgerRow[] {
  const verdict = String(row.verdict ?? '').toLowerCase();
  const modelVerdict = String(row.modelVerdict ?? row.verdict ?? '').toLowerCase();
  const door = row.r1Door && typeof row.r1Door === 'object' ? (row.r1Door as { mode?: unknown }).mode : undefined;
  const r1 = readR1EvalField(row.r1Eval);
  const gate = row.r1Gate && typeof row.r1Gate === 'object' ? row.r1Gate as { open?: unknown; late?: unknown } : null;
  if (door === 'r1' && r1) return [{ at, kind: 'r1-eval', pr, head, counts: { ...r1.counts }, splitSuggested: r1.splitSuggested, source: 'saved' },
    { at, kind: 'round', pr, head, modelVerdict, verdict, gated: false, open: r1.core.length }];
  if (door === 'gate' && gate) return [{ at, kind: 'round', pr, head, modelVerdict, verdict, gated: true,
    open: Array.isArray(gate.open) ? gate.open.length : 0, late: Array.isArray(gate.late) ? gate.late.length : 0 }];
  return [{ at, kind: 'round', pr, head, modelVerdict, verdict, gated: false }];
}
const readR1EvalField = (v: unknown): R1Eval | null => readR1Eval(v);

/** After a review row was saved: its ledger rows ⊕ the status file ⊕ (r1 evaluation with rejected edges) one PR comment.
 *  Best effort — returns what happened, never throws (the observation never changes the verdict). */
export function observeR1Round(i: { root: string; row: Record<string, unknown>; pr: string; head: string; now: Date;
  gh?: (args: string[], timeoutMs: number) => { status: number | null } }, pol: R1DoorPolicies | null = loadR1DoorPolicies()): { error?: string; commented?: number | null } {
  if (!pol || i.row.reviewed !== true) return {};
  const error = recordR1Door(i.root, pol, ledgerRowsOf(i.row, Number(i.pr), i.head.toLowerCase(), i.now.toISOString()), i.now);
  let commented: number | null | undefined;
  const door = i.row.r1Door && typeof i.row.r1Door === 'object' ? (i.row.r1Door as { mode?: unknown }).mode : undefined;
  const r1 = readR1Eval(i.row.r1Eval);
  const comment = door === 'r1' && r1 ? rejectComment(r1) : null;
  if (comment && i.gh) { try { commented = i.gh(['pr', 'comment', i.pr, '--body', comment], 30_000).status; } catch { commented = null; } }
  return { ...(error ? { error } : {}), ...(commented !== undefined ? { commented } : {}) };
}

/** Observation after a saved round: the ledger row(s) ⊕ the status file · best effort (returns the error text, never throws). */
export function recordR1Door(root: string, pol: R1DoorPolicies, rows: readonly LedgerRow[], now: Date): string | null {
  try {
    for (const row of rows) appendR1Ledger(root, pol.r1, row);
    writeR1Status(root, pol.r1, now);
    return null;
  } catch (error) { return error instanceof Error ? error.message : String(error); }
}
