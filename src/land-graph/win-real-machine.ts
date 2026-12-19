import { Glob } from 'bun';
import { createHash } from 'node:crypto';
import { appendFileSync, mkdirSync, readFileSync, statSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { parse } from 'yaml';
import { redactSecretText } from '../debug/secret-redaction.js';
import { carryReceipt, runnerBaseline } from '../kit/receipt-carry/index.js';
import { gitAt } from '../git-fs/smart-run.js';
import { ownBase, loadReceiptIdentityPolicy } from '../kit/receipt-identity/index.js';
import { SHA40 } from '../kit/smart-merge/delta.js';

const source = resolve(import.meta.dir, '../../graphs/policies/land-win-real-machine.yaml');
type Policy = {
  enabled: boolean; carry: 'receipt-carry'; receipt_dir: string; actor: string; public_hosts: string[];
  reason_max: number; windows_paths: string[]; exclude: string[];
};
function stamp(file: string) {
  const stat = statSync(file);
  return [stat.ino, stat.mtimeMs, stat.size].join('/');
}

let cached: { source: string; stamps: Map<string, string>; policy: Policy };
export function winPolicy(file = source): Policy {
  if (cached?.source === file && Array.from(cached.stamps).every(([path, prior]) => stamp(path) === prior)) {
    return cached.policy;
  }
  const stamps = new Map<string, string>();
  function read(path: string) {
    stamps.set(path, stamp(path));
    return parse(readFileSync(path, 'utf8'));
  }
  const { runner_file, scenario_file, ...gate } = read(file);
  function section(key: 'runner' | 'scenario', name: unknown) {
    if (key in gate || typeof name !== 'string' || !/^[\w-]+\.yaml$/.test(name)) {
      throw new Error(`Invalid Windows policy reference: ${key}`);
    }
    const part = read(join(dirname(file), name));
    const value = part?.[key];
    if (!value || typeof value !== 'object' || Array.isArray(value) || Object.keys(part).length !== 1) {
      throw new Error(`Expected only ${key} in ${name}`);
    }
    return value;
  }
  const policy = { ...gate, runner: section('runner', runner_file), scenario: section('scenario', scenario_file) };
  if (typeof policy.enabled !== 'boolean' || policy.carry !== 'receipt-carry' ||
      typeof policy.receipt_dir !== 'string' || !/^[\w-]+(?:\/[\w-]+)*$/.test(policy.receipt_dir) || !policy.actor ||
      !Number.isSafeInteger(policy.reason_max) || policy.reason_max <= 0 ||
      ![policy.windows_paths, policy.exclude, policy.public_hosts].every(a =>
        Array.isArray(a) && a.length && a.every(s => typeof s === 'string' && s.length))) {
    throw new Error('land-win-real-machine.yaml');
  }
  cached = { source: file, stamps, policy };
  return policy;
}

type WinInput = { pr: number; head: string } & (
  | { result: 'pass' | 'fail'; host: string; summary: string; log?: string; arch?: 'arm64' | 'x86_64' }
  | { result: 'waived'; by: string; reason: string; baseline?: boolean; decisionId?: string; check?: string });
type Receipt = { pr: number; head: string; at: string; by: string } & (
  | { result: 'pass' | 'fail'; host: string; rows: string; patchId: string; logSha256?: string; arch?: 'arm64' | 'x86_64' }
  | { result: 'waived'; reason: string; baseline?: boolean; decisionId?: string; check?: string });
type Candidate = { number: number; head: string; check?: string; files: readonly string[] };
export type WinDecision = 'not-windows' | 'missing' | 'receipt-pass' | 'receipt-fail' | 'waived';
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

export function winStore(root: string, patch: (head: string) => string | null, policy = winPolicy(), repo?: string) {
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
      row = { ...base, result, patchId, host, rows: input.summary, ...(logSha256 ? { logSha256 } : {}), ...(arch ? { arch } : {}) };
    }
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    appendFileSync(path, JSON.stringify(row) + '\n', { mode: 0o600 });
    return row;
  }
  function decide(pr: Candidate): WinDecision {
    if (!applies(pr.files)) return 'not-windows';
    try {
      const rows = read(pr.number, true).reverse();
      const result = (row: Receipt): WinDecision => row.result === 'waived' ? (row.reason ? 'waived' : 'missing')
        : row.result === 'pass' ? 'receipt-pass' : 'receipt-fail';
      const exact = rows.find(row => row.head === pr.head);
      if (exact?.result === 'waived' && exact.baseline === true) {
        const base = repo && ownBase(gitAt(repo), exact.head, loadReceiptIdentityPolicy());
        if (!base || !base.ok || !runnerBaseline(root, pr.number, exact.head, base.mergeBase)) return 'missing';
      }
      if (exact) return result(exact);
      if (!repo || policy.carry !== 'receipt-carry') return 'missing';
      // A newer refusal or unreadable result must never expose a superseded PASS.
      const row = rows[0];
      if (!row) return 'missing';
      const decision = carryReceipt({ repo, stateRoot: root, pr: pr.number, oldHead: row.head, newHead: pr.head,
        kind: 'win', ...(row.result === 'waived' ? { waiverReason: row.reason, baseline: row.baseline } : { recordedPatchId: row.patchId }) });
      return decision.verdict === 'carry' ? result(row) : 'missing';
    } catch { return 'missing'; }
  }
  return { decide, show: (pr: number) => read(pr), write };
}
