import { createHash } from 'node:crypto';
import { parseFailureAttempts } from '../../../scripts/review-pregate-parser.js';
import { isTransientPregateInfraFailure, SETUP_STEPS } from '../../land-graph/red-receipt.js';

const sha256 = (text: string): string => createHash('sha256').update(text).digest('hex');

export function readPregateRed(ref: string) {
  try {
    const row = JSON.parse(ref.slice(ref.indexOf('{'))) as Record<string, unknown>;
    if (row.status === 'RED' && typeof row.receipt === 'string' &&
        /^\/(?:[\w.-]+\/)*receipt\.json$/.test(row.receipt) &&
        typeof row.receiptSha256 === 'string' && /^[a-f0-9]{64}$/.test(row.receiptSha256)) {
      return { path: row.receipt, digest: row.receiptSha256 };
    }
  } catch { /* no usable receipt pointer */ }
  return null;
}

/** What the gate says went wrong, for the goal that repairs it: the failure's name and the steps that ended badly. */
export function redCause(receipt: string): string {
  const row = JSON.parse(receipt) as { failure?: string; steps?: Array<{ name: string; exit?: number }> };
  const bad = (row.steps ?? []).filter(step => step.exit !== 0).map(step => step.name);
  return `${row.failure ?? 'no name'}${bad.length ? ` (${bad.join(', ')})` : ''}`.slice(0, 300);
}

const plain = (text: string): string => text.replace(/\x1b\[[0-9;]*[A-Za-z]/gu, '');
export const testNames = (raw: string): string[] => [...plain(raw).matchAll(/^\(fail\) (.+?)(?: \[[\d.]+m?s\])?\s*$/gmu)].map(m => m[1]!);
export const typeErrors = (raw: string): string[] => [...plain(raw).matchAll(/^\s*(\S+\.tsx?\(\d+,\d+\): error TS\d+: .{0,160})/gmu)].map(m => m[1]!);

interface RedRow { failure?: string; steps?: { name: string; exit?: number; missing?: string[] }[] }
/** The gate's own server failed before any check of the pull request ran: the code did not come, or the gate program itself broke. */
export function hostFault(row: RedRow): boolean {
  const bad = (row.steps ?? []).filter(s => s.exit !== undefined && s.exit !== 0);
  return bad.length ? bad.every(s => SETUP_STEPS.has(s.name)) : isTransientPregateInfraFailure(row.failure) || /^(?:[A-Z][A-Za-z]*(?:Error|Exception)|TimeoutExpired)$/u.test(row.failure ?? '');
}

/** The install of a pull request that changes no dependency failed (pregate.py calls the step `install` then, else `frozen-install`). */
export const installFailed = (row: RedRow): boolean => hostFault(row) && !!row.steps?.some(s => s.name === 'install' && !!s.exit);

const TEXT_MAX = 12_000, TAIL_LINES = 40;   // not-policy: the names come first, so the end of a long log is what is cut
/** What a repairing body reads of a red receipt, which lies on another server: the failed steps, what fails there and not on main, and how each log ends. */
export function redText(receipt: string, raw: (step: string) => string | null): string {
  const row = JSON.parse(receipt) as RedRow;
  if (hostFault(row)) {
    const log = installFailed(row) ? plain(raw('install') ?? '').trimEnd().split('\n').slice(-TAIL_LINES).join('\n') : '';
    return `No check of the pull request ran: the gate's own server failed (${redCause(receipt)}). There may be nothing to repair in the code. Merge origin/main and commit the merge: a new head gets a new gate.${log ? `\nThe install failed on two servers. End of install:\n${log}` : ''}`.slice(0, TEXT_MAX);
  }
  const onMain = new Set(['baseline-focused', 'baseline-ratchets'].flatMap(s => testNames(raw(s) ?? '')));
  const bad = (row.steps ?? []).filter(s => s.exit && !s.name.startsWith('baseline-')), logs = bad.map(s => ({ ...s, text: plain(raw(s.name) ?? '') }));
  const names = logs.flatMap(s => [...testNames(s.text).filter(n => !onMain.has(n)), ...typeErrors(s.text), ...(s.missing ?? []).map(f => `${s.name}: missing ${f}`)]);
  return [`${row.failure ?? 'no name'} · failed: ${bad.map(s => s.name).join(', ') || 'no step'}`, ...[...new Set(names)].map(n => `- ${n}`),
    ...logs.map(s => `End of ${s.name}:\n${s.text.trimEnd().split('\n').slice(-TAIL_LINES).join('\n')}`)].join('\n').slice(0, TEXT_MAX);
}

function onlyBunTimeouts(raw: string, junit?: string): boolean {
  const clean = raw.replace(/\x1b\[[0-9;]*[A-Za-z]/g, '');
  const summary = [...clean.matchAll(/^[ \t]*(\d+) fail[ \t]*\r?$/gm)];
  const count = Number((junit !== undefined ? summary.at(-1) : summary.length === 1 ? summary[0] : undefined)?.[1]);
  return count > 0 &&
    !/^[ \t]*(?:error:|# Unhandled error|[1-9]\d* errors?[ \t]*\r?$)/im.test(clean) &&
    parseFailureAttempts(clean, undefined, junit).length === count && parseFailureAttempts(clean, 'timeout', junit).length === count;
}

export function classifyPregateRed(
  digest: string, receipt: string, focused: string, pr: number, head: string | null | undefined, focusedJunit?: string,
): 'timeout-only' | 'host' | 'defect' | 'unreadable' {
  if (sha256(receipt) !== digest) return 'unreadable';
  try {
    const row = JSON.parse(receipt) as {
      status?: string; pr?: number; head?: string; failure?: string;
      steps?: Array<{ name: string; exit?: number }>; rawSha256?: Record<string, string>;
    };
    if (!head || row.head !== head || row.pr !== pr || row.status !== 'RED') return 'unreadable';
    if (hostFault(row)) return 'host';
    if (row.failure !== 'focused_RED' && row.failure !== 'FOCUSED_NEW_FAILURE') return 'defect';
    const failed = row.steps?.filter(step => step.exit !== 0) ?? [];
    if (!failed.some(step => step.name === 'focused' && step.exit === 1) ||
        failed.some(step => !['focused', 'baseline-focused'].includes(step.name))) return 'defect';
    if (sha256(focused) !== row.rawSha256?.['focused.raw']) return 'unreadable';
    if (focusedJunit !== undefined && row.rawSha256?.['focused.junit.xml'] && sha256(focusedJunit) !== row.rawSha256['focused.junit.xml']) return 'unreadable';
    return onlyBunTimeouts(focused, focusedJunit) ? 'timeout-only' : 'defect';
  } catch { return 'unreadable'; }
}
