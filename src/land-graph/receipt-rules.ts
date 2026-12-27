/**
 * Receipt rules shared by the land graph (decide · land-time) and the judge-butler (judgeCell · green-time).
 *
 * S: BUTLER-SIGN-MERGED-PATCHID (11-27): green-triage listed 26 cells «merged + receipt» and the butler signed 0 — it judged
 *    the receipt by its own older copy of the land rule: an L0 doc-only receipt (pregate skipped the focused stage but still
 *    listed one focused file) read as «focused unreadable», and a focused failure that also fails on main
 *    (BASELINE-FAIL-NONBLOCK · 대표 11-27) read as «1 fail». The land graph had already landed those PRs on the same receipts.
 * A: one definition, imported by both — no copy may drift again. Pure, no imports (land-graph.ts ↔ done-when.ts cycle-free).
 */

/** Every file is markdown or under docs/. */
export const isDocOnly = (files: readonly string[]): boolean => files.length > 0 && files.every(f => /\.md$/i.test(f) || f.startsWith('docs/'));

/** The receipt ran no focused stage: an empty focused set, or pregate graded it L0 and skipped the stage. */
export const noFocusedStage = (r: { readonly focusedCount: number; readonly grade?: string | undefined; readonly focusedExit?: number | null | undefined }): boolean =>
  r.focusedCount === 0 || (r.grade === 'L0' && r.focusedExit == null);

/** pregate A244 ③ same-host focused-vs-main: the head has failures, and every one of them also fails on main (0 head-only names). */
export const preexistingOnly = (fb: { readonly mine: number; readonly onMain?: number; readonly newFailures: readonly string[] } | null | undefined): boolean =>
  !!fb && Number.isSafeInteger(fb.mine) && fb.mine > 0 && fb.newFailures.length === 0
  && (fb.onMain === undefined || (Number.isSafeInteger(fb.onMain) && fb.onMain >= fb.mine));

/** Land intake requires the A244 same-host comparison, not only an empty head-only list. */
export const measuredPreexistingOnly = (fb: Parameters<typeof preexistingOnly>[0]): boolean =>
  preexistingOnly(fb) && Number.isSafeInteger(fb?.onMain);


/** Main measurement evidence is collected from immutable git objects, then judged without I/O.
 * Observation: original line provenance and later landed replacements; reasoning: every part survives;
 * repair: a named refusal sends the PR back to its individual pregate. */
export interface MainReceiptFields {
  readonly pr?: number; readonly head: string; readonly measuredOn?: string;
  readonly servers?: readonly string[]; readonly tests?: readonly string[]; readonly scenes?: readonly string[];
}
export type RawMainReceiptFields = { readonly [K in keyof MainReceiptFields]?: unknown };
/** One schema boundary for the writer's raw receipt and both verdict consumers. */
export function mainReceiptFieldsWhy(r: RawMainReceiptFields): string | null {
  if (r.measuredOn === undefined) return null;
  if (!Number.isSafeInteger(r.pr) || (r.pr as number) <= 0 || typeof r.head !== 'string' || !/^[0-9a-f]{40}$/u.test(r.head)
    || typeof r.measuredOn !== 'string' || !/^[0-9a-f]{40}$/u.test(r.measuredOn)) return 'main-receipt-identity';
  if (!Array.isArray(r.servers) || r.servers.length !== 2 || r.servers.some(h => typeof h !== 'string' || !h.trim())) return 'main-receipt-servers';
  if (new Set(r.servers.map(h => String(h).trim().toLowerCase())).size !== 2) return 'main-receipt-servers';
  for (const list of [r.tests, r.scenes]) if (list !== undefined && (!Array.isArray(list) || list.some(x => typeof x !== 'string' || !x.trim()))) return 'main-receipt-scope';
  return null;
}
export interface MainReplacement { readonly commit: string; readonly title: string; readonly body: string }
export interface MainFileProof {
  readonly path: string; readonly currentPath: string; readonly test: boolean; readonly added: boolean; readonly exists: boolean;
  readonly lostAssertions: readonly { readonly text: string; readonly replacement?: MainReplacement }[];
  readonly scenes?: readonly { readonly id: string; readonly exists: boolean }[];
  readonly lostLines?: readonly { readonly line: number; readonly text: string; readonly replacement?: MainReplacement }[];
  readonly sceneChecks?: { readonly landing: number | null; readonly main: number | null };
  readonly retainedLines: number; readonly replacements: readonly MainReplacement[];
}
export interface MainReceiptProof {
  readonly pr: number; readonly head: string; readonly landing: string; readonly measuredOn: string;
  readonly ancestor: boolean; readonly reverted: boolean; readonly files: readonly MainFileProof[];
}
export type MainReceiptVerdict = { readonly accepted: true; readonly reason: 'accepted' | 'legacy'; readonly rewrittenLines?: number }
  | { readonly accepted: false; readonly reason: string; readonly detail?: string };

export function mainReceiptForLanded(i: {
  readonly receipt: MainReceiptFields; readonly pr: number; readonly head: string; readonly cell: string;
  readonly cellContext?: string; readonly excluded?: boolean; readonly securityPaths?: readonly string[]; readonly proof?: MainReceiptProof | null;
  readonly stampedRows?: boolean;
}): MainReceiptVerdict {
  const r = i.receipt, p = i.proof;
  const refuse = (reason: string): MainReceiptVerdict => ({ accepted: false, reason });
  if (r.measuredOn === undefined) return { accepted: true, reason: 'legacy' };
  if (i.securityPaths?.length) return refuse('main-receipt-security-path');
  if (i.excluded || /(?:money|payment|billing|customer|security|delet(?:e|ion)|real[\s_-]*device|금전|결제|고객|보안|삭제|실제\s*기기)/iu.test(i.cellContext ?? i.cell)) return refuse('main-receipt-excluded-cell');
  if (r.pr !== i.pr || r.head !== i.head) return refuse('main-receipt-identity');
  const fieldsWhy = mainReceiptFieldsWhy(r);
  if (fieldsWhy) return refuse(fieldsWhy);
  if (!p || p.pr !== i.pr || p.head !== i.head || p.measuredOn !== r.measuredOn) return refuse('main-receipt-unmeasured');
  if (!p.ancestor) return refuse('main-receipt-landing-missing');
  if (p.reverted) return refuse('main-receipt-reverted');
  const sameCell = (x: MainReplacement | undefined): boolean => !!x &&
    `${x.title}\n${x.body}`.split(/[^A-Za-z0-9_-]+/u).includes(i.cell);
  let rewrittenLines = 0;
  for (const f of p.files) {
    const lostScene = f.scenes?.find(s => !s.exists);
    if (lostScene) return { accepted: false, reason: 'main-receipt-part-lost', detail: `${f.path}: ${lostScene.id}` };
    if (f.test && !f.exists) return refuse('main-receipt-test-deleted');
    if (f.test && f.lostAssertions.some(a => !sameCell(a.replacement))) return refuse('main-receipt-assertion-lost');
    const lost = f.lostLines?.find(a => !sameCell(a.replacement));
    if (!f.test && lost) {
      if (i.stampedRows && f.exists && f.path.startsWith('src/ux-sim/sim-world/') && (!f.sceneChecks || f.sceneChecks.landing === null || f.sceneChecks.main === null || f.sceneChecks.main < f.sceneChecks.landing)) return { accepted: false, reason: 'main-receipt-scene-checks-lost', detail: `${f.path}: ${f.sceneChecks?.landing ?? 'unparseable'} checks at the landing, ${f.sceneChecks?.main ?? 'unparseable'} on main` };
      if (!i.stampedRows || !f.exists) return { accepted: false, reason: 'main-receipt-part-lost', detail: `${f.path}:${lost.line}: ${lost.text}` };
      rewrittenLines += f.lostLines!.filter(a => !sameCell(a.replacement)).length;
    }
    if (!f.test && ((!f.exists && f.added) || (f.lostLines === undefined && f.retainedLines === 0 && !f.replacements.some(sameCell)))) return refuse('main-receipt-part-lost');
  }
  if (p.files.some(f => f.test && !r.tests?.includes(f.currentPath))) return refuse('main-receipt-test-not-run');
  if (p.files.some(f => f.scenes?.some(s => !r.scenes?.includes(s.id)))) return refuse('main-receipt-scene-not-run');
  return { accepted: true, reason: 'accepted', ...(rewrittenLines ? { rewrittenLines } : {}) };
}
