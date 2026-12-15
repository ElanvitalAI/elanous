// RECEIPT-WRITE-IDENTITY (0.4.11 P0 · owner GATE-DESK · OP 대행 12-11) — the WRITE side of the smart receipt (내부 문서 `SMART-RECEIPT` §4.1 · §4.5).
//
// S: the identity door (kit/receipt-identity) decides «does a GREEN of an older head stand for this head?» for the land graph, the
//    train and the intake. It needs two things the receipt must carry: the main it was measured on (`base` — no-spin refuses a carry
//    without it: land-graph/no-spin/verdict-carry.ts «A receipt without a measured base never carries») and the PR-own patch-id it
//    measured (`patchIdVerbatim` — the door's recorded fallback when the old head cannot be read).
// C: 12-10 실측 — of the last 300 PREGATE-GREEN lanes, 57 % came from the gate desk's `pregate-light` job (kit/gate-desk/live.ts
//    runPregateLightJob) and carried NEITHER field (pregate.py A161 records both since PATCHID-1127 / 12-06). Those GREENs could never
//    be carried to a main-merge head: every new head = a fresh pregate. And no pregate writer put a row into the receipt ledger
//    (RECEIPT-LEDGER-ONE #44536 · 0 `pregate` rows).
// A: one helper for every pregate writer (gate desk · HQ receipt sync · pregate.py through `eln receipt put-pregate`):
//    {@link pregateIdentityFields} — the identity door's measure of the head → `base` ⊕ `patchIdBase` ⊕ the patch-id in the policy's
//    whitespace mode · {@link putPregateLedgerRow} — one `pregate` row through the ledger's one write door (putReceiptRow).
//    Switch = graphs/policies/receipt-ledger.yaml `pregate_identity` (record · ledger_row · false = the old shape, nothing else moves).
// 세 얼굴: 관측 = receipt.json `base`/`patchIdVerbatim`/`identityError` ⊕ receipts.jsonl `pregate` rows ⊕ land ledger `receipt.carried` ·
//          판단 근거 = kit/receipt-identity (one definition) ⊕ the YAML switch · 수복과 인계 = an unmeasurable head writes `identityError`
//          (the receipt still lands — the readers fail closed on it) · a failed ledger put never blocks the receipt.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { parse } from 'yaml';
import type { OwnIdentity } from '../receipt-identity/index.js';
import { putReceiptRow, readPregateReceipt, type ReceiptPutOutcome } from './index.js';
import { defaultReceiptLedgerPolicy } from './rollup.js';

const SHA40 = /^[0-9a-f]{40}$/u;
/** The ledger odi of an EMPTY own diff (the identity door's patchId «empty» · e.g. a head that only carries main): sha1 of the empty
 *  string — 40-hex like every odi, the same for every empty diff (so a re-put folds as a twin), never a real `git patch-id`. */
export const EMPTY_OWN_DIFF_ODI = 'da39a3ee5e6b4b0d3255bfef95601890afd80709';
/** The statuses pregate writes for a GREEN lane (pregate.py · gate desk). */
const PASS = new Set(['GATES_PASS_REVIEW_REQUIRED', 'LIGHT_PASS_NOT_FULL_GATE']);

export interface PregateIdentitySwitch {
  /** receipt.json carries base ⊕ the PR-own patch-id (false = the pre-12-11 shape). */
  readonly record: boolean;
  /** each pregate receipt puts one `pregate` row into the receipt ledger. */
  readonly ledgerRow: boolean;
}

/** `pregate_identity:` of graphs/policies/receipt-ledger.yaml · absent section = both off (the old behaviour) · a present key must be boolean. */
export function parsePregateIdentitySwitch(text: string): PregateIdentitySwitch {
  const raw = (parse(text) as { pregate_identity?: unknown } | null)?.pregate_identity;
  if (raw === undefined || raw === null) return { record: false, ledgerRow: false };
  if (typeof raw !== 'object' || Array.isArray(raw)) throw new Error('receipt-ledger.yaml pregate_identity must be a map');
  const o = raw as Record<string, unknown>;
  for (const k of ['record', 'ledger_row']) if (typeof o[k] !== 'boolean') throw new Error(`receipt-ledger.yaml pregate_identity.${k} must be true/false`);
  return { record: o.record as boolean, ledgerRow: o.ledger_row as boolean };
}

export function loadPregateIdentitySwitch(path = defaultReceiptLedgerPolicy): PregateIdentitySwitch {
  return parsePregateIdentitySwitch(readFileSync(path, 'utf8'));
}

/** The identity fields a pregate receipt records for `head`, measured by the ONE identity door (`of` = ReceiptIdentity.of).
 *  `whitespaceCounts` = the policy's mode: true → `patchIdVerbatim` (what the readers take first) · false → `patchId` (--stable).
 *  An empty own diff records the base only · an unreadable head records `identityError` (fail closed downstream). Never throws. */
export function pregateIdentityFields(of: (head: string) => OwnIdentity, whitespaceCounts: boolean, head: string, pr?: number): Record<string, unknown> {
  let id: OwnIdentity;
  try { id = of(head); } catch (e) { return { identityError: `identity error: ${String(e).slice(0, 120)}` }; }
  if (!id.ok) return { identityError: id.reason.slice(0, 160) };
  const out: Record<string, unknown> = { base: id.mergeBase, patchIdBase: id.mergeBase };
  const pid = SHA40.test(id.patchId) ? id.patchId : undefined;
  if (pid) out[whitespaceCounts ? 'patchIdVerbatim' : 'patchId'] = pid;
  // The per-PR identity block every receipt shares with the direct-land batch receipt (field names agreed 12-11 with that graph):
  // identities[<pr>] = {ownDiffId, patchIdVerbatim, base} — direct-land hands patchIdVerbatim to the door as `recorded`.
  if (pr !== undefined && pid) out.identities = { [String(pr)]: { ownDiffId: pid, ...(whitespaceCounts ? { patchIdVerbatim: pid } : {}), base: id.mergeBase } };
  return out;
}

export type PregateRowResult = ({ readonly put: true } & ReceiptPutOutcome) | { readonly put: false; readonly why: string };

/**
 * One `pregate` row for the lane `laneDir` (its receipt.json): odi = the patch-id the receipt recorded in the policy's mode, else the
 * door's measure of its head (`of` · a remote receipt whose bytes are bound by SUMMARY.receiptSha256 cannot be re-written, so HQ
 * measures). status GREEN | RED · ref = the receipt file (it stays where it is) · goal null (the contract row binds the goal on the
 * same {pr, odi}). Never throws — a refusal comes back as `why`.
 */
export function putPregateLedgerRow(laneDir: string, o: {
  readonly ledgerPath: string;
  readonly shape: { readonly kinds: readonly string[]; readonly rowFields: readonly string[] };
  readonly whitespaceCounts: boolean;
  readonly of?: (head: string) => OwnIdentity;
  readonly put?: typeof putReceiptRow;
}): PregateRowResult {
  try {
    const r = readPregateReceipt(laneDir);
    if (!r || !SHA40.test(r.head.toLowerCase())) return { put: false, why: 'receipt unreadable' };
    if (typeof r.pr !== 'number' || !Number.isSafeInteger(r.pr) || r.pr <= 0) return { put: false, why: 'receipt names no PR' };
    const head = r.head.toLowerCase();
    let odi = (o.whitespaceCounts ? r.patchIdVerbatim : r.patchId)?.toLowerCase();
    if (!odi && o.of) {
      const id = o.of(head);
      if (!id.ok) return { put: false, why: `identity unmeasured: ${id.reason.slice(0, 120)}` };
      odi = id.patchId;
    }
    if (odi === 'empty') odi = EMPTY_OWN_DIFF_ODI;
    if (!odi || !SHA40.test(odi)) return { put: false, why: 'no own-diff identity' };
    const out = (o.put ?? putReceiptRow)(o.ledgerPath, {
      kind: 'pregate', goal: null, pr: r.pr, odi, head, status: PASS.has(r.status ?? '') ? 'GREEN' : 'RED', ref: join(laneDir, 'receipt.json'),
    }, o.shape);
    return { put: true, ...out };
  } catch (e) {
    return { put: false, why: String(e instanceof Error ? e.message : e).slice(0, 160) };
  }
}
