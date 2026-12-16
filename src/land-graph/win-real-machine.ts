import { Glob } from 'bun';
import { createHash } from 'node:crypto';
import { appendFileSync, mkdirSync, readFileSync, statSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { parse } from 'yaml';
import { redactSecretText } from '../debug/secret-redaction.js';
import { SHA40 } from '../kit/smart-merge/delta.js';

const source = resolve(import.meta.dir, '../../graphs/policies/land-win-real-machine.yaml');
type Policy = {
  enabled: boolean; carry: 'patch_id'; receipt_dir: string; actor: string; public_hosts: string[];
  reason_max: number; windows_paths: string[]; exclude: string[];
};
let cached: { stamp: string; policy: Policy };
export function winPolicy(): Policy {
  const stat = statSync(source);
  const stamp = [stat.ino, stat.mtimeMs, stat.size].join('/');
  if (cached?.stamp === stamp) return cached.policy;
  const policy: Policy = parse(readFileSync(source, 'utf8'));
  if (typeof policy.enabled !== 'boolean' || policy.carry !== 'patch_id' ||
      typeof policy.receipt_dir !== 'string' || !/^[\w-]+(?:\/[\w-]+)*$/.test(policy.receipt_dir) || !policy.actor ||
      !Number.isSafeInteger(policy.reason_max) || policy.reason_max <= 0 ||
      ![policy.windows_paths, policy.exclude, policy.public_hosts].every(a =>
        Array.isArray(a) && a.length && a.every(s => typeof s === 'string' && s.length))) {
    throw new Error('land-win-real-machine.yaml');
  }
  cached = { stamp, policy };
  return policy;
}

type WinInput = { pr: number; head: string } & (
  | { result: 'pass' | 'fail'; host: string; summary: string; log?: string }
  | { result: 'waived'; by: string; reason: string });
type Receipt = { pr: number; head: string; at: string; by: string } & (
  | { result: 'pass' | 'fail'; host: string; rows: string; patchId: string; logSha256?: string }
  | { result: 'waived'; reason: string });
type Candidate = { number: number; head: string; files: readonly string[] };
export type WinDecision = 'not-windows' | 'missing' | 'receipt-pass' | 'receipt-fail' | 'waived';
const hash = (data: string | Buffer) => createHash('sha256').update(data).digest('hex');
function validRows(rows: string, result: string): boolean {
  const counts = /^(\d+) pass *· *(\d+) fail(?: *· *(?:장면|scenes?) (\d+) (GREEN|RED))?$/u.exec(rows);
  if (!counts || !counts.slice(1, 4).every(n => n === undefined || Number.isSafeInteger(Number(n)))) return false;
  return result === 'fail' || (result === 'pass' && Number(counts[2]) === 0 && counts[4] !== 'RED' &&
    (Number(counts[1]) > 0 || Number(counts[3]) > 0));
}

function safeReason(reason: string): boolean {
  return !!reason.trim() && redactSecretText(reason) === reason &&
    !/[\\/@:=\r\n]|token|secret|password|api.key|user(name)?|gh[pousr]_|sk-/i.test(reason);
}

export function winStore(root: string, patch: (head: string) => string | null, policy = winPolicy()) {
  const dir = join(root, policy.receipt_dir);
  const include = policy.windows_paths.map(s => new Glob(s));
  const exclude = policy.exclude.map(s => new Glob(s));
  const applies = (paths: readonly string[]) => policy.enabled && paths.some(path =>
    include.some(g => g.match(path)) && !exclude.some(g => g.match(path)));
  function file(pr: number) {
    if (!Number.isSafeInteger(pr) || pr <= 0) throw new Error('pr');
    return join(dir, pr + '.jsonl');
  }
  function show(pr: number): Receipt[] {
    let raw: string;
    try { raw = readFileSync(file(pr), 'utf8'); }
    catch (e) { if ((e as NodeJS.ErrnoException).code === 'ENOENT') return []; throw e; }
    return raw.trimEnd().split('\n').filter(Boolean).map(line => {
      let row: Receipt;
      try { row = JSON.parse(line); } catch { throw new Error('win-receipt JSON'); }
      if (row.pr !== pr || !SHA40.test(row.head) || row.by !== policy.actor || !Number.isFinite(Date.parse(row.at)) ||
          (row.result === 'waived' ? !safeReason(row.reason) :
            !SHA40.test(row.patchId) || !row.host || !validRows(row.rows, row.result))) {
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
      row = { ...base, result, reason };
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
      row = { ...base, result, patchId, host, rows: input.summary, ...(logSha256 ? { logSha256 } : {}) };
    }
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    appendFileSync(path, JSON.stringify(row) + '\n', { mode: 0o600 });
    return row;
  }
  function decide(pr: Candidate): WinDecision {
    if (!applies(pr.files)) return 'not-windows';
    let current: string | null | undefined;
    try {
      for (const row of show(pr.number).reverse()) {
        if (row.result === 'waived') {
          if (row.head === pr.head) return 'waived';
          continue;
        }
        if (row.head !== pr.head) {
          if (current === undefined) current = patch(pr.head);
          if (policy.carry !== 'patch_id' || !current || current !== row.patchId) continue;
        }
        return row.result === 'pass' ? 'receipt-pass' : 'receipt-fail';
      }
    } catch { return 'missing'; }
    return 'missing';
  }
  return { decide, show, write };
}
