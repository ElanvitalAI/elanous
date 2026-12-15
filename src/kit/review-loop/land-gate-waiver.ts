/**
 * LAND-GATE-WAIVER-NOT-REVIEW-WAIVER (0.4.17 P0 · owner OP · 12-16) — a landing door's gate waiver is never a review.
 *
 * - S: the land train stamps `review-results/opwaiver-<PR>-<head12>.json` ({reviewer «OP-waiver», verdict «pass», mustFix []}) on every
 *   car it lands (train live.ts → op-direct-land-v2.sh → op-waiver.sh · reason «land-train (12-04 05:57 bundled landing) — combined …
 *   passed»). It records that the bundled preflight passed — no reviewer read the diff. 12-16 01:25:42 KST it wrote one for #46741
 *   (three minutes after green intake admitted that head on an overwritten verdict) and one for every landing since.
 * - C: the land admission never read it (review-hold.ts reads the review ledger ⊕ `pr-<n>-<hex>.json` and the waiver ledger only · `pr land`
 *   refuses it: no exact-head test run), but readers that scan every `*-<PR>-*.json` of review-results took it for a review: the green
 *   intake's round cap counted its «pass» as a cleared head (self-review-cli reviewClearedHeads → `pass-on-head`), and the r1 / inter-round
 *   readers took it for a round row (latent — it lost only because the stamp carries no `at`).
 * - A: one predicate here; every review-results scanner skips such a file. An «OP-waiver» record — the gate stamp, or any OP adjudication
 *   saved beside the reviews — is a waiver file, never a review round: a waiver that overrides an open FAIL is a waiver-ledger row from
 *   the crown door or a standing delegation (review-hold.ts reviewAdmission · voided by any later FAIL on the head).
 * 세 얼굴: 관측 = the admission's refusal names the gate waiver beside the open must («gate waiver … not a review waiver») · 판단 근거 = this
 *   predicate ⊕ graphs/policies/land-review-hold.yaml waiver · 수복과 인계 = a clearing review on a new head, or a CROWN / delegation row.
 */

/** File-name prefix of the landing door's gate waiver (op-waiver.sh `opwaiver-<PR>-<head12>.json`). */
export const LAND_GATE_WAIVER_PREFIX = 'opwaiver-';
/** The `reviewer` an OP waiver record carries (gate stamp or OP adjudication alike). */
export const LAND_GATE_WAIVER_REVIEWER = 'OP-waiver';

/** The gate waiver file the landing door writes for one head. */
export function landGateWaiverFile(pr: number | string, head: string): string {
  return `${LAND_GATE_WAIVER_PREFIX}${pr}-${head.slice(0, 12).toLowerCase()}.json`;
}

/** Is this review-results entry an OP waiver file (by name, or by its parsed record) — never a review round, a clear or a verdict? */
export function isLandGateWaiver(name: string, row?: unknown): boolean {
  if (name.startsWith(LAND_GATE_WAIVER_PREFIX)) return true;
  return !!row && typeof row === 'object' && !Array.isArray(row) && (row as { reviewer?: unknown }).reviewer === LAND_GATE_WAIVER_REVIEWER;
}
