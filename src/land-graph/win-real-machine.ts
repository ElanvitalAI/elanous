import { Glob } from 'bun';
import { createHash } from 'node:crypto';
import { appendFileSync, mkdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { winPolicy } from './win-real-machine-policy.js';
export { winPolicy } from './win-real-machine-policy.js';
import { redactSecretText } from '../debug/secret-redaction.js';
import { carryReceipt, deniesBaseline, recordWinReplay, runnerBaseline, winCheck } from '../kit/receipt-carry/index.js';
import { gitAt } from '../git-fs/smart-run.js';
import { ownBase, loadReceiptIdentityPolicy } from '../kit/receipt-identity/index.js';
import { SHA40 } from '../kit/smart-merge/delta.js';

type FarmLink = { farmReceipt?: string; cells?: string[] };
type WinInput = { pr: number; head: string } & FarmLink & (
  | { result: 'pass' | 'fail'; host: string; summary: string; log?: string; arch?: 'arm64' | 'x86_64' }
  | { result: 'waived'; by: string; reason: string; baseline?: boolean; decisionId?: string; check?: string });
type Receipt = { pr: number; head: string; at: string; by: string } & FarmLink & (
  | { result: 'pass' | 'fail'; host: string; rows: string; patchId: string; logSha256?: string; arch?: 'arm64' | 'x86_64' }
  | { result: 'waived'; reason: string; baseline?: boolean; decisionId?: string; check?: string });
type Candidate = { number: number; head: string; check?: string; files: readonly string[] };
export type WinDecision = 'not-windows' | 'suppressed' | 'missing' | 'receipt-pass' | 'receipt-fail' | 'waived';
const hash = (data: string | Buffer) => createHash('sha256').update(data).digest('hex');
function validRows(rows: string, result: string): boolean {
  const counts = /^(\d+) pass *· *(\d+) fail(?: *· *(?:장면|scenes?) (\d+) (GREEN|RED))?$/u.exec(rows);
  if (!counts || !counts.slice(1, 4).every(n => n === undefined || Number.isSafeInteger(Number(n)))) return false;
  return result === 'fail' || (result === 'pass' && Number(counts[2]) === 0 && counts[4] !== 'RED' &&
    (Number(counts[1]) > 0 || Number(counts[3]) > 0));
}

function safeReason(reason: unknown): reason is string {
  return typeof reason === 'string' && !!reason.trim() && redactSecretText(reason) === reason &&
    !/[\\/@:=\r\n]|token|secret|password|api.key|user(name)?|gh[pousr]_|sk-/i.test(reason);
}

// The review gate forwards this reader unchanged. Keep its Git evidence tied to the same repository.
type PatchReader = ((head: string) => string | null) & { repo?: string };
export function winPatchReader(repo: string, patch: PatchReader): PatchReader {
  return Object.assign((head: string) => patch(head), { repo });
}
export function winStore(root: string, patch: PatchReader, policy = winPolicy(), repo = patch.repo) {
  const dir = join(root, policy.receipt_dir);
  const include = policy.windows_paths.map(s => new Glob(s));
  const exclude = policy.exclude.map(s => new Glob(s));
  const applies = (paths: readonly string[]) => policy.enabled && paths.some(path =>
    include.some(g => g.match(path)) && !exclude.some(g => g.match(path)));
  function file(pr: number) {
    if (!Number.isSafeInteger(pr) || pr <= 0) throw new Error('pr');
    return join(dir, pr + '.jsonl');
  }
  function read(pr: number, forDecision = false): Receipt[] {
    let raw: string;
    try { raw = readFileSync(file(pr), 'utf8'); }
    catch (e) { if ((e as NodeJS.ErrnoException).code === 'ENOENT') return []; throw e; }
    return raw.trimEnd().split('\n').filter(Boolean).map(line => {
      let row: Receipt;
      try { row = JSON.parse(line); } catch { throw new Error('win-receipt JSON'); }
      if (row.pr !== pr || !SHA40.test(row.head) || row.by !== policy.actor || !Number.isFinite(Date.parse(row.at))) {
        throw new Error('win-receipt schema');
      }
      if (row.result === 'waived') {
        // Preserve order and audit the refusal without exposing an unsafe reason.
        if (!safeReason(row.reason)) {
          if (!forDecision) throw new Error('win-receipt schema');
          row.reason = '';
        }
      } else if (!SHA40.test(row.patchId) || !row.host || !validRows(row.rows, row.result)) {
        throw new Error('win-receipt schema');
      }
      return row;
    });
  }
  function write(input: WinInput): Receipt {
    const { pr, head, result } = input;
    const path = file(pr);
    if (!SHA40.test(head)) throw new Error('--head');
    const base = { pr, head, at: new Date().toISOString(), by: policy.actor };
    let row: Receipt;
    if (result === 'waived') {
      const reason = input.reason.trim().slice(0, policy.reason_max);
      if (input.by !== policy.actor || !safeReason(input.reason) || !safeReason(reason)) {
        throw new Error('--by / --reason');
      }
      if (input.baseline === true && (deniesBaseline(input.reason) || reason !== input.reason.trim())) throw new Error('--reason');
      row = { ...base, result, reason, ...(input.baseline === true ? { baseline: true } : {}) };
    } else {
      if (!input.host.trim() || !validRows(input.summary, result)) throw new Error('--host / --result / --summary');
      const patchId = patch(head);
      if (!patchId || !SHA40.test(patchId)) throw new Error('git patch-id');
      // Retain only known lab aliases and evidence digests, never a workstation name, log path or raw output.
      const host = policy.public_hosts.includes(input.host) ? input.host : hash(input.host);
      let logSha256: string | undefined;
      if (input.log) {
        try { logSha256 = hash(readFileSync(input.log)); } catch { throw new Error('--log'); }
      }
      // WIN-TEST-HOST-PARALLELS-REGISTER: the machine's arch is part of the evidence (arm64 VM ≠ x64 proof).
      const arch = input.arch === 'arm64' || input.arch === 'x86_64' ? input.arch : undefined;
      const farm = input.farmReceipt ? { farmReceipt: input.farmReceipt, cells: input.cells } : {};
      row = { ...base, ...farm, result, patchId, host, rows: input.summary, ...(logSha256 ? { logSha256 } : {}), ...(arch ? { arch } : {}) };
    }
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    appendFileSync(path, JSON.stringify(row) + '\n', { mode: 0o600 });
    return row;
  }
  function decide(pr: Candidate, mode: 'decide' | 'inspect' | 'reserve' = 'decide'): WinDecision {
    if (!applies(pr.files)) return 'not-windows';
    try {
      const rows = read(pr.number, true).reverse();
      const result = (row: Receipt): WinDecision => row.result === 'waived' ? (row.reason ? 'waived' : 'missing')
        : row.result === 'pass' ? 'receipt-pass' : 'receipt-fail';
      const exact = rows.find(row => row.head === pr.head);
      const latest = rows[0];
      const check = pr.check ?? winCheck;
      // A newer measured failure of the same patch still supersedes an older PASS.
      if (exact?.result === 'pass' && latest?.result === 'fail' &&
          repo && policy.carry === 'receipt-carry' &&
          (carryReceipt({ repo, stateRoot: root, pr: pr.number, oldHead: latest.head, newHead: pr.head,
            kind: 'win', check, recordedPatchId: latest.patchId }).verdict === 'carry' ||
           carryReceipt({ repo, stateRoot: root, pr: pr.number, oldHead: pr.head, newHead: latest.head,
            kind: 'win', check, recordedPatchId: exact.patchId }).verdict === 'carry')) return 'receipt-fail';
      if (exact?.result === 'waived' && exact.baseline === true) {
        if (!repo || policy.carry !== 'receipt-carry' || deniesBaseline(exact.reason)) return 'missing';
        const base = ownBase(gitAt(repo), exact.head, loadReceiptIdentityPolicy());
        if (!base || !base.ok || !runnerBaseline(root, pr.number, exact.head, base.mergeBase)) return 'missing';
      }
      if (exact) {
        const verdict = result(exact);
        if (verdict !== 'missing' && rows.some(row => row.head !== pr.head)) {
          try { recordWinReplay(root, pr.number, pr.head, check, exact.result); }
          catch { /* A failed audit cannot invalidate an exact receipt and requeue the machine. */ }
        }
        return verdict;
      }
      if (!repo || policy.carry !== 'receipt-carry') return 'missing';
      // A newer refusal or unreadable result must never expose a superseded PASS.
      // The shared carry policy also measures irrelevant descendant changes for real-machine rows.
      const row = rows[0];
      if (!row) return 'missing';
      const decision = carryReceipt({ repo, stateRoot: root, pr: pr.number, oldHead: row.head, newHead: pr.head,
        kind: 'win', check, inspectOnly: mode === 'inspect', reserve: mode === 'reserve', ...(row.result === 'waived' ? { waiverReason: row.reason, baseline: row.baseline } : { recordedPatchId: row.patchId }) });
      if (decision.verdict === 'suppressed') return 'suppressed';
      if (decision.verdict === 'carry') return result(row);
      // An intermediate receipt for another patch preserves a valid baseline waiver across main merge.
      if (row.result !== 'waived') {
        for (const earlier of rows.slice(1)) {
          if (earlier.result !== 'waived' || !earlier.baseline || !earlier.reason) continue;
          const d = carryReceipt({ repo, stateRoot: root, pr: pr.number, oldHead: earlier.head, newHead: pr.head,
            kind: 'win', check, waiverReason: earlier.reason, baseline: earlier.baseline });
          if (d.verdict === 'carry') return 'waived';
        }
      }
      return 'missing';
    } catch { return 'missing'; }
  }
  return {
    applies,
    decide: (pr: Candidate) => decide(pr, 'decide'),
    inspect: (pr: Candidate) => decide(pr, 'inspect'),
    reserve: (pr: Candidate) => decide(pr, 'reserve'),
    show: (pr: number) => read(pr),
    write,
  };
}
