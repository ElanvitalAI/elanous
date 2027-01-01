import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';
import { parseFailureAttempts } from '../../../scripts/review-pregate-parser.js';
import { errorPart, TAIL_LINES, TEST_END, TEST_FILE } from '../../worker/error-part.js';
import { isTransientPregateInfraFailure, SETUP_STEPS } from '../../land-graph/red-receipt.js';

const sha256 = (text: string): string => createHash('sha256').update(text).digest('hex');

/** A-RED-KEPT-AT-HQ-IS-READ-AT-HQ (12-31: 23 pull requests ended «its red on <server> can no longer be read»). The check keeps every
 *  red at HQ, in `<lane>/<pr>-<head>-<server>/receipt.json` with its raw output beside it, and a check that is asked again for the
 *  same head answers with that path. The reader asked the row's server for the file; it stands here.
 *  undefined = `path` is not a receipt of HQ's own red lane (ask the server, as before) · null = it is, and cannot be read here
 *  (asking a server for a path of HQ is no use). */
export function redKeptAtHq(path: string, lane: string): { receipt: string; focused: string; focusedJunit?: string } | null | undefined {
  const dir = dirname(path);
  if (basename(path) !== 'receipt.json' || dirname(dir) !== lane || !/^[A-Za-z0-9._-]+$/.test(basename(dir))) return undefined;
  try {
    const receipt = readFileSync(path, 'utf8');
    const beside = (name: string): string => (existsSync(join(dir, name)) ? readFileSync(join(dir, name), 'utf8') : '');
    const focusedJunit = beside('focused.junit.xml');
    return { receipt, focused: beside('focused.raw'), ...(focusedJunit ? { focusedJunit } : {}) };
  } catch { return null; }
}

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
const TYPE_ERROR = String.raw`(\S+\.tsx?\(\d+,\d+\): error TS\d+: .{0,160})`;
/** The type errors of a log: the list the gate ends with. Where it ends without one («could not measure»), what its fast first check said, and of
 *  that only the files the pull request changes, as far as `changed` knows them (12-31: #64483 had its three errors there and «its logs do not say what failed»). */
export function typeErrors(raw: string, changed?: ReadonlySet<string>): string[] {
  const read = (before: string): string[] => [...new Set([...plain(raw).matchAll(new RegExp(before + TYPE_ERROR, 'gmu'))].map(m => m[1]!))];
  const listed = read(String.raw`^\s*`);
  return listed.length ? listed : read(String.raw`^\[tsc-gate\] tsgo 진단: `).filter(e => !changed?.size || changed.has(e.slice(0, e.indexOf('('))));
}
/** The files in which main could not be merged, out of the log of git. */
export const conflictFiles = (raw: string): string[] => [...new Set([...plain(raw).matchAll(/^CONFLICT \([^)\n]*\): (?:.*\bMerge conflict in (.+)|(\S+) (?:deleted|renamed|added)\b.*)$/gmu)].map(m => (m[1] ?? m[2])!.trim()))];

interface RedRow { failure?: string; steps?: { name: string; exit?: number; missing?: string[]; command?: unknown }[]; gradeDetail?: { files?: { path?: string }[] } }
/** The files the pull request changes, as the gate counted them · empty = not known. */
export const changedFiles = (row: Pick<RedRow, 'gradeDetail'>): ReadonlySet<string> => new Set((row.gradeDetail?.files ?? []).flatMap(f => typeof f.path === 'string' ? [f.path] : []));
/** The gate's own server failed before any check of the pull request ran: the code did not come, or the gate program itself broke. */
export function hostFault(row: RedRow): boolean {
  const bad = (row.steps ?? []).filter(s => s.exit !== undefined && s.exit !== 0);
  return bad.length ? bad.every(s => SETUP_STEPS.has(s.name)) : isTransientPregateInfraFailure(row.failure) || /^(?:[A-Z][A-Za-z]*(?:Error|Exception)|TimeoutExpired)$/u.test(row.failure ?? '');
}

/** The install of a pull request that changes no dependency failed (pregate.py calls the step `install` then, else `frozen-install`). */
export const installFailed = (row: RedRow): boolean => hostFault(row) && !!row.steps?.some(s => s.name === 'install' && !!s.exit);

const failedSteps = (row: RedRow, raw: (step: string) => string | null) => (row.steps ?? []).filter(s => s.exit && !s.name.startsWith('baseline-')).map(s => ({ ...s, text: plain(raw(s.name) ?? '') }));
function namesOf(row: RedRow, logs: ReturnType<typeof failedSteps>, raw: (step: string) => string | null): string[] {
  const changed = changedFiles(row);
  const onMain = new Set(['baseline-focused', 'baseline-ratchets'].flatMap(s => testNames(raw(s) ?? '')));
  return [...new Set(logs.flatMap(s => [...testNames(s.text).filter(n => !onMain.has(n)), ...typeErrors(s.text, changed), ...(s.missing ?? []).map(f => `${s.name}: missing ${f}`)]))];
}
/** OWN-FAILURE-HAS-NO-CARRIER (12-30: 109 repair goals waited behind 23 carriers of «the same named failure», 37 of them longer than
 *  twelve hours. The names were test names such as «no two tracked files have names that differ only in case»: each pull request had
 *  its own pair of files, and the repair of the carrier's pull request repaired nobody else's.) These steps judge the pull request's
 *  own tree against its base: what fails there is caused by its own files. */
const OWN_STEPS: ReadonlySet<string> = new Set(['diff-check', 'rules-and-ratchets', 'changed-tsc', 'contract-scenes']);
interface OwnRow extends RedRow { focusedBaseline?: { newFailures?: unknown } }
/** The failing names of a red receipt that the pull request's own files cause: every name of a step that judges its own tree, a file
 *  it lacks, and a failing test that stands in a file the pull request itself changes. A test in a file outside it is not among them. */
export function ownNames(receipt: string, raw: (step: string) => string | null): string[] {
  const row = JSON.parse(receipt) as OwnRow;
  if (hostFault(row)) return [];
  const logs = failedSteps(row, raw), all = new Set(namesOf(row, logs, raw)), changed = changedFiles(row);
  const own = new Set(logs.filter(s => OWN_STEPS.has(s.name)).flatMap(s => [...testNames(s.text), ...typeErrors(s.text, changed)]));
  for (const s of logs) for (const f of s.missing ?? []) own.add(`${s.name}: missing ${f}`);
  const lines = Array.isArray(row.focusedBaseline?.newFailures) ? row.focusedBaseline.newFailures.filter((x): x is string => typeof x === 'string') : [];
  for (const line of lines) {
    const m = /^(\S+?): \(fail\) (.+?)(?: \[[\d.]+m?s\])?\s*$/u.exec(line);
    if (m && changed.has(m[1]!)) own.add(m[2]!);
  }
  return [...own].filter(n => all.has(n));
}

/** What fails in a red receipt and not on main: tests, type errors, missing files. Empty when its logs do not say. */
export function failingNames(receipt: string, raw: (step: string) => string | null): string[] {
  const row = JSON.parse(receipt) as RedRow;
  return hostFault(row) ? [] : namesOf(row, failedSteps(row, raw), raw);
}

/** What main did to the head of a red receipt: the files that conflict, none when it merged · null = the gate did not come to it. */
export function redConflicts(receipt: string, raw: (step: string) => string | null): string[] | null {
  const row = JSON.parse(receipt) as RedRow, merge = row.steps?.find(s => s.name === 'merge-main');
  return hostFault(row) || merge?.exit === undefined ? null : merge.exit === 0 ? [] : conflictFiles(raw('merge-main') ?? '');
}

const TEXT_MAX = 12_000;   // not-policy: the names come first, so the end of a long log is what is cut
const RUN_MAX = 8, SAFE_ARG = /^[\w@%+=:,./·-]+$/u;   // not-policy: how many test files one line of the text names
/** The command that shows this red again, without the gate's own wrappers. Only plain words come through: it is read out of a receipt. */
function repeatCommand(step: { name: string; command?: unknown }, text: string, news: ReadonlySet<string>): string | null {
  if (step.name === 'merge-main') return 'git merge origin/main';
  const files: string[] = [], told = new Set<string>(); let file = '';
  for (const line of text.split('\n')) { const f = TEST_FILE.exec(line), end = TEST_END.exec(line); if (f) file = f[1]!; if (end?.[1] !== 'fail' || !news.has(end[2]!) || told.has(end[2]!)) continue; told.add(end[2]!); if (file && !files.includes(file)) files.push(file); }
  const said = Array.isArray(step.command) ? step.command.filter((x): x is string => typeof x === 'string') : [], bun = said.findIndex(x => /(?:^|\/)bun$/u.test(x));
  const args = files.length ? ['bun', 'test', ...files.slice(0, RUN_MAX)] : bun < 0 ? [] : ['bun', ...said.slice(bun + 1)];
  return args.length > 1 && args.length <= RUN_MAX + 6 && args.every(a => SAFE_ARG.test(a)) ? args.join(' ') : null;
}
/** The commands that show the red steps of a receipt again, in the repository after main was merged. */
export function redCommands(receipt: string, raw: (step: string) => string | null): string[] {
  const row = JSON.parse(receipt) as RedRow;
  if (hostFault(row)) return [];
  const logs = failedSteps(row, raw), news = new Set(namesOf(row, logs, raw));
  return [...new Set(logs.flatMap(s => repeatCommand(s, s.text, news) ?? []))];
}

/** What a repairing body reads of a red receipt, which lies on another server: the failed steps, what fails there and not on main, and how each log ends. */
export function redText(receipt: string, raw: (step: string) => string | null): string {
  const row = JSON.parse(receipt) as RedRow;
  if (hostFault(row)) {
    const log = installFailed(row) ? plain(raw('install') ?? '').trimEnd().split('\n').slice(-TAIL_LINES).join('\n') : '';
    return `No check of the pull request ran: the gate's own server failed (${redCause(receipt)}). There may be nothing to repair in the code. Merge origin/main and commit the merge: a new head gets a new gate.${log ? `\nThe install failed on two servers. End of install:\n${log}` : ''}`.slice(0, TEXT_MAX);
  }
  const logs = failedSteps(row, raw), names = namesOf(row, logs, raw), news = new Set(names);
  return [`${row.failure ?? 'no name'} · failed: ${logs.map(s => s.name).join(', ') || 'no step'}`, ...names.map(n => `- ${n}`),
    ...logs.flatMap(s => s.name === 'merge-main' ? conflictFiles(s.text).map(f => `- conflict with main: ${f}`) : []),
    ...logs.map(s => `${s.name}:\n${errorPart(s.text, news)}`)].join('\n').slice(0, TEXT_MAX);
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
