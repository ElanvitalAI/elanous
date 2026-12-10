// kit/work-pull/pregate-receipt-deliver — HAND-PREGATE-RECEIPT-HQ-SYNC (0.4.11 P0 · owner GATE-DESK · OP 12-10 14:3x).
//
// S: a remote hand runs `seat-state/RES/tools/pregate <PR> --light` on its own host. pregate.py keeps the PASS lane at
//    `Path.home()/elanous-hq/seat-state/RES/evidence/PREGATE-GREEN/<PR>-<head12>-<host>/` — the HAND HOST's home. The land
//    train's green-intake reads HQ's PREGATE-GREEN only. 12-10 08:00–14:30: 33 hand PASS lanes · 0 at HQ · 0 hand lands;
//    an OP backfill copied them by hand and 27 were already past receipt_max_age_min (90).
// C: nothing carried a lane from the host that made it to HQ. The remote hand's `eln work …` words already reach HQ through
//    the hand's wrapper (src/kit/remote-hand/cli-forward.ts HQ_FEDERATION_WORDS) — that is the door, no new protocol.
// A: `eln work pregate-receipt` — ONE door, two callers:
//    push    the pregate tool, right after it kept a lane: `--pr --head --host --receipt-b64 --summary-b64` (gzip ⊕ base64 of
//            the bytes, unchanged). On a remote hand the word is forwarded to HQ; on HQ it is the same lane → «already».
//    collect HQ pulls lanes a host kept but never delivered (an older pregate copy · a forward that failed): `--collect
//            --from-host <h>` (repeatable · default = the world ledger's hosts.pregate) reads `<remote>/PREGATE-GREEN` over ssh.
//    Both end in {@link deliverReceipt}: HQ verifies before it writes — sha256(receipt bytes) == SUMMARY.receiptSha256 ·
//    receipt.head == SUMMARY.head == --head (full 40) · receipt.pr == --pr · receipt.host == SUMMARY.host == --host ·
//    status PASS for the GREEN lane — then writes receipt.json ⊕ SUMMARY.json atomically into HQ's lane (the bytes as sent).
//    A tampered receipt (bytes changed · head swapped) is refused and recorded, never written.
// 세 얼굴: 관측 = fed fact type green · state receipt-delivered | receipt-refused | receipt-not-delivered (source
//   pregate-receipt) ⊕ the one stdout line · KPI = {@link arrivalRate} «손 PASS 의 HQ 도착률» (collect prints it) ·
//   판단 근거 = {@link verifyReceiptPair} (pure) · 수복과 인계 = the pushing pregate retries 3× and marks
//   receipt-not-delivered on the hand report · collect re-carries what push missed (idempotent: same sha → already).
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { gunzipSync, gzipSync } from 'node:zlib';

export const PASS_STATUSES = ['GATES_PASS_REVIEW_REQUIRED', 'LIGHT_PASS_NOT_FULL_GATE'] as const;
export const RECEIPT_FACT_SOURCE = 'pregate-receipt';
const SHA40 = /^[0-9a-f]{40}$/;
const HOST = /^[A-Za-z0-9][A-Za-z0-9._-]{0,80}$/;
const LANE = /^(\d+)-([0-9a-f]{12})-([A-Za-z0-9][A-Za-z0-9._-]{0,80})$/;

export interface ReceiptPairInput {
  readonly pr: number;
  readonly head: string;
  readonly host: string;
  readonly receipt: Uint8Array;
  readonly summary: Uint8Array;
}

export type DeliverState = 'delivered' | 'already' | 'refused';
export interface DeliverResult { readonly state: DeliverState; readonly lane: string; readonly reason?: string }

const sha256 = (b: Uint8Array): string => createHash('sha256').update(b).digest('hex');
const isObj = (v: unknown): v is Record<string, unknown> => v !== null && typeof v === 'object' && !Array.isArray(v);
const parse = (b: Uint8Array): Record<string, unknown> | null => { try { const v = JSON.parse(Buffer.from(b).toString('utf8')) as unknown; return isObj(v) ? v : null; } catch { return null; } };

/** The lane name pregate.py lane_receipt_path keeps (`<PR>-<head12>-<host>`). */
export const laneName = (pr: number, head: string, host: string): string => `${pr}-${head.slice(0, 12)}-${host}`;

/** Why this receipt ⊕ SUMMARY pair must not enter HQ's lane, or '' (pure). */
export function verifyReceiptPair(i: ReceiptPairInput): string {
  if (!(Number.isSafeInteger(i.pr) && i.pr > 0)) return 'bad-pr';
  if (!SHA40.test(i.head)) return 'bad-head';
  if (!HOST.test(i.host)) return 'bad-host';
  if (!i.receipt.length) return 'receipt-empty';
  const receipt = parse(i.receipt);
  if (!receipt) return 'receipt-not-json';
  const summary = parse(i.summary);
  if (!summary) return 'summary-not-json';
  const expected = typeof summary.receiptSha256 === 'string' ? summary.receiptSha256 : '';
  if (!expected) return 'receipt-sha-missing';
  if (expected !== sha256(i.receipt)) return 'receipt-sha-mismatch';
  if (receipt.head !== i.head || summary.head !== i.head) return 'head-mismatch';
  if (receipt.pr !== undefined && Number(receipt.pr) !== i.pr) return 'pr-mismatch';
  if ((receipt.host !== undefined && receipt.host !== i.host) || (summary.host !== undefined && summary.host !== i.host)) return 'host-mismatch';
  if (receipt.status !== summary.status) return 'status-mismatch';
  if (!(PASS_STATUSES as readonly unknown[]).includes(summary.status)) return 'not-pass';
  return '';
}

/** Verify, then write receipt.json ⊕ SUMMARY.json into `<greenDir>/<lane>/` (atomic rename · the bytes as sent). */
export function deliverReceipt(greenDir: string, i: ReceiptPairInput): DeliverResult {
  const lane = HOST.test(i.host) && SHA40.test(i.head) && i.pr > 0 ? laneName(i.pr, i.head, i.host) : '';
  const why = verifyReceiptPair(i);
  if (why) return { state: 'refused', lane, reason: why };
  const dir = join(greenDir, lane);
  const sha = sha256(i.receipt);
  try {
    const kept = parse(readFileSync(join(dir, 'SUMMARY.json')));
    if (kept?.receiptSha256 === sha && existsSync(join(dir, 'receipt.json')) && sha256(readFileSync(join(dir, 'receipt.json'))) === sha) return { state: 'already', lane };
  } catch { /* no lane yet */ }
  mkdirSync(dir, { recursive: true });
  const put = (name: string, bytes: Uint8Array): void => {
    const tmp = join(dir, `.${name}.${process.pid}.tmp`);
    writeFileSync(tmp, bytes);
    renameSync(tmp, join(dir, name));
  };
  put('receipt.json', i.receipt);   // receipt first: a reader that sees SUMMARY sees the receipt it binds
  put('SUMMARY.json', i.summary);
  return { state: 'delivered', lane };
}

export const packB64 = (b: Uint8Array): string => gzipSync(b).toString('base64');
export const unpackB64 = (s: string): Uint8Array => gunzipSync(Buffer.from(s, 'base64'));

/** The fed fact of one delivery attempt (type green · ref pr:N). */
export function receiptFact(r: { state: DeliverState | 'not-delivered'; pr: number; head: string; host: string; lane: string; reason?: string; via: string }): Record<string, unknown> {
  return { type: 'green', state: r.state === 'refused' ? 'receipt-refused' : r.state === 'not-delivered' ? 'receipt-not-delivered' : 'receipt-delivered',
    ref: `pr:${r.pr}`, to: r.head.slice(0, 12), from: r.host, kind: r.via, receipt: r.lane, source: RECEIPT_FACT_SOURCE,
    ...(r.reason ? { result: r.reason } : {}) };
}

/** KPI «손 PASS 의 HQ 도착률»: of the PASS lanes the hand hosts kept in the window, the share present at HQ (null = none). */
export function arrivalRate(remoteLanes: readonly string[], atHq: (lane: string) => boolean): { pass: number; atHq: number; rate: number | null } {
  const lanes = [...new Set(remoteLanes)];
  const n = lanes.filter(atHq).length;
  return { pass: lanes.length, atHq: n, rate: lanes.length ? n / lanes.length : null };
}

/** What collect needs from one host (live = ssh · scene = another seat-state root on disk). */
export interface ReceiptHostPort {
  /** Lane names under the host's PREGATE-GREEN modified within `sinceMin`. */
  lanes(sinceMin: number): string[];
  /** The two files of one lane (null = unreadable). */
  read(lane: string): { receipt: Uint8Array; summary: Uint8Array } | null;
}

/** HQ-side collect for one host: every PASS lane it kept that HQ lacks (or holds with another sha) → deliverReceipt. */
export function collectFromHost(greenDir: string, port: ReceiptHostPort, sinceMin: number): { lanes: string[]; results: DeliverResult[] } {
  const lanes = port.lanes(sinceMin).filter((l) => LANE.test(l));
  const results: DeliverResult[] = [];
  for (const lane of lanes) {
    const m = LANE.exec(lane)!;
    const files = port.read(lane);
    if (!files) { results.push({ state: 'refused', lane, reason: 'remote-unreadable' }); continue; }
    const summary = parse(files.summary);
    const head = typeof summary?.head === 'string' ? summary.head : '';
    if (!head.startsWith(m[2]!)) { results.push({ state: 'refused', lane, reason: 'lane-head-mismatch' }); continue; }
    results.push(deliverReceipt(greenDir, { pr: Number(m[1]), head, host: m[3]!, receipt: files.receipt, summary: files.summary }));
  }
  return { lanes, results };
}

/** A host port over a seat-state root on this disk (the scene's «remote host» · also usable on a mounted root). */
export function diskHostPort(remoteGreenDir: string, nowMs: () => number = Date.now): ReceiptHostPort {
  return {
    lanes(sinceMin) {
      try {
        return readdirSync(remoteGreenDir).filter((l) => {
          try { return nowMs() - statSync(join(remoteGreenDir, l, 'SUMMARY.json')).mtimeMs <= sinceMin * 60_000; } catch { return false; }
        });
      } catch { return []; }
    },
    read(lane) {
      try { return { receipt: readFileSync(join(remoteGreenDir, lane, 'receipt.json')), summary: readFileSync(join(remoteGreenDir, lane, 'SUMMARY.json')) }; } catch { return null; }
    },
  };
}
