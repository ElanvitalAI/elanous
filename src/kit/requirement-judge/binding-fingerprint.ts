// Kit (plugin-first: shared, not judge-butler body logic) — used by the judge butler's not-signed case ledger.
/** JUDGE-C0-BUILD-SIM-DEVICE-UNSETTLEABLE ⑤ (12-12 cases.jsonl: 5 cells × 22 «not-signed» in 10 h): a «no merged PR of X» verdict
 *  names the foreign PRs whose facts THIS tick loaded — #41554 in one tick, out of the PR-facts cache the next — so the case
 *  fingerprint flipped every tick while the verdict (no merged PR bound to this cell) never changed. The binding verdict per cell is
 *  the fingerprint; the PR list stays in the why. A PR that binds the cell changes the verdict kind and records again. Pure. */
export function notSignedFingerprint(cell: string, v: { readonly kind: string; readonly missing?: readonly string[] }, why: string): string {
  return v.kind === 'missing' && v.missing?.length === 1 && v.missing[0] === `merged PR declaring «칸: ${cell}»` ? `missing:no-bound-merged-pr:${cell}` : why;
}
