import { readFileSync } from 'node:fs';
import { cancel, launchKey, submit, TERMINAL, type DeskStore, type Job, type JobKinds } from './index.js';
import type { ExecOutcome, PregateRatchet } from './live.js';
import type { CheckResult } from '../../land-graph/train/body.js';
import { carryReceipt } from '../receipt-carry/index.js';

export const testJob = (kind: string) => kind === 'pregate-light' || kind === 'cheap-check';

/** A measured cheap-check answers only an ordinary same-head/current-base pregate.
 * Explicit re-gates and unreadable/torn evidence always go through the normal executor. */
export function answeredByCheapCheck(store: DeskStore, kinds: JobKinds,
  job: Pick<Job, 'kind' | 'params'>, main: string): { receipt: string; why: string } | null {
  if (job.kind !== 'pregate-light' || job.params.merged === 'true' || job.params.regate || job.params.infra_retry
    || !/^[a-f0-9]{40}$/i.test(main)) return null;
  const kind = kinds.kinds.get('cheap-check');
  if (!kind || !job.params.pr || !job.params.head) return null;
  const checked = store.read(launchKey(kind, { pr: job.params.pr, head: job.params.head, main }));
  if (checked?.status !== 'done' || checked.result?.rc !== 0 || !checked.result.receiptPath) return null;
  try {
    const row = JSON.parse(readFileSync(checked.result.receiptPath, 'utf8'));
    if (row.key !== checked.key || row.attempt !== checked.attempt || row.head !== job.params.head
      || row.main !== main || row.rc !== 0 || row.verdict !== 'GREEN'
      || !Array.isArray(row.failures) || row.failures.length) return null;
    return { receipt: checked.result.receiptPath, why: `cheap-check GREEN ${checked.key} at current main ${main}` };
  } catch { return null; }
}

type Car = { pr: number; head: string; cheapJob?: string; files?: string[] | null };

export function cheapPending(store: DeskStore, key: string) {
  const job = store.read(key);
  return !!job && !TERMINAL.has(job.status);
}

export function validCheapReceipt(job: Job): boolean {
  try {
    const row = JSON.parse(readFileSync(job.result!.receiptPath!, 'utf8'));
    return row.key === job.key && row.attempt === job.attempt && row.head === job.params.head && row.main === job.params.main
      && row.rc === job.result?.rc && row.verdict === (row.rc ? 'RED' : 'GREEN')
      && Array.isArray(row.failures) && Number(row.failures.length > 0) === row.rc;
  } catch { return false; }
}

const valid = validCheapReceipt;

/** The newest measured cheap-check row of this exact PR head (and exact main when given). An infra failure measures nothing and never hides an older row. */
export function headVerdict(store: DeskStore, pr: number, head: string, main?: string | null): 'green' | 'red' | 'none' {
  const row = store.list('cheap-check-').filter(j => j.kind === 'cheap-check' && j.status === 'done'
    && j.params.pr === String(pr) && j.params.head === head
    && (main === undefined || (typeof main === 'string' && j.params.main === main))
    && valid(j))
    .sort((a, b) => (b.endedAt ?? b.updatedAt).localeCompare(a.endedAt ?? a.updatedAt))[0];
  return !row ? 'none' : row.result?.rc === 0 ? 'green' : 'red';
}

/** Compare-facing cheap-check verdict: distinguishes pending (queued/running or absent) from terminal unmeasured (failed/lost/invalid). */
export function headCompareVerdict(store: DeskStore, pr: number, head: string, main?: string | null): 'green' | 'red' | 'unmeasured' | 'none' {
  const measured = headVerdict(store, pr, head, main);
  if (measured !== 'none') return measured;
  const jobs = store.list('cheap-check-').filter(j => j.kind === 'cheap-check' && j.params.pr === String(pr) && j.params.head === head
    && (main === undefined || (typeof main === 'string' && j.params.main === main)));
  if (jobs.some(j => !TERMINAL.has(j.status))) return 'none';
  return jobs.length > 0 ? 'unmeasured' : 'none';
}

// Keep main in the execution key. Only validated evidence can cross a main boundary.
export function cheapChecks(store: DeskStore, kinds: JobKinds, main: string,
  cars: readonly Car[], now: number, carry?: Pick<Parameters<typeof carryReceipt>[0], 'repo' | 'stateRoot'> & { maxAgeMs: number }): CheckResult {
  const prior = carry ? store.list('cheap-check-').filter(j => j.kind === 'cheap-check')
    .sort((a, b) => b.queuedAt.localeCompare(a.queuedAt)) : [];
  const carriedFrom: Record<number, string> = {};
  const jobs = cars.map(car => {
    const { pr, head } = car;
    const params = { pr: String(pr), head, main, protocol: 'preland-importers-v1' };
    const ask: { kind: string; by: string; params: Record<string, string> } = { kind: 'cheap-check', by: 'land-train', params };
    const matches = prior.filter(j => j.params.pr === params.pr && j.params.head === head
      && j.key === launchKey(kinds.kinds.get(j.kind)!, j.params));
    const pending = matches.find(j => !TERMINAL.has(j.status));
    // RECEIPT-CARRY-READS: a GREEN whose tests main reached is not carried, but only those tests (and the ratchets) are run again.
    let again: string[] | undefined;
    const carries = (green: Job): boolean => {
      const d = carryReceipt({ repo: carry!.repo, stateRoot: carry!.stateRoot, pr, oldHead: head, newHead: head, kind: 'cheap-check',
        mainRange: { from: green.params.main!, to: main } });
      again = d.verdict === 'rerun' ? d.evidence.tests : undefined;
      return d.verdict === 'carry';
    };
    // GREEN-CARRY-BEFORE-PENDING (12-22): the job key holds main, so each main move queued a fresh check and a queued one returned
    // here before the carry below ever ran — 83 % of 810 checks in 24 h re-measured a head, 62 % after a GREEN on that head.
    // The newest measured row of this PR@head decides: a GREEN the receipt carries to this main answers the car, and a queued
    // re-check it makes redundant is cancelled (a running one is left to finish). A newer RED, an old head, a GREEN past its age,
    // a main range that touches the PR's paths, or an unmeasurable range all fall through to the check as before.
    const measured = matches.filter(j => j.status === 'done' && valid(j))
      .sort((a, b) => (b.endedAt ?? b.updatedAt).localeCompare(a.endedAt ?? a.updatedAt))[0];
    if (carry && measured?.result?.rc === 0 && measured.params.main && measured.params.main !== main && pending?.status !== 'running'
      && now - Date.parse(measured.endedAt ?? '') <= carry.maxAgeMs
      && carries(measured)) {
      if (pending) cancel(store, pending.key, now, undefined, { by: 'land-train', why: `carried: GREEN ${measured.key} on ${measured.params.main.slice(0, 12)} answers main ${main.slice(0, 12)}` });
      carriedFrom[pr] = measured.params.main;
      return measured;
    }
    if (pending) return pending;
    const old = matches.find(j => j.key === car.cheapJob) ?? matches.find(j => j.params.main === main) ?? matches[0];
    if (old && old.key === car.cheapJob && (old.status !== 'done' || (old.result?.rc === 1 && valid(old)))) return old;
    if (carry && !matches.some(j => j.params.main === main) && old?.params.main && old.params.main !== main && old.status === 'done'
      && now - Date.parse(old.endedAt ?? '') <= carry.maxAgeMs
      && old.result?.rc === 0 && valid(old) && old !== measured && carries(old)) {
      carriedFrom[pr] = old.params.main;
      return old;
    }
    if (again) ask.params = { ...params, only: ['ratchets', ...again].join(' ') };
    const { job } = submit(store, kinds, ask, now);
    if (job.status !== 'done' || (job.params.head === head && job.params.pr === params.pr && job.params.main === main && valid(job))) return job;
    return submit(store, kinds, { ...ask, params: { ...ask.params, regate: 'receipt-' + job.attempt } }, now).job;
  });
  const pending = jobs.filter(j => !TERMINAL.has(j.status));
  if (pending.length) return { verdict: 'unmeasured', detail: pending[0]!.key + ' ' + pending[0]!.status,
    waiting: Object.fromEntries(pending.map(j => [j.params.pr, j.key])) };
  for (const job of jobs) {
    if (job.status === 'done' && job.result?.rc === 1)
      return { verdict: 'red', detail: job.result.outTail || job.key, measuredHost: job.host };
  }
  const failed = jobs.find(j => j.status !== 'done' || j.result?.rc !== 0);
  return failed ? { verdict: 'unmeasured', infra: true, detail: failed.key + ' ' + failed.status }
    : { verdict: 'green', detail: jobs.map(j => j.key).join(' '), carriedFrom };
}

export function cheapResult(job: Job, rc: number, stdout: string, stderr = ''): ExecOutcome {
  const invalid = { rc: null, failed: true, why: 'infra invalid cheap-check receipt', outTail: stderr };
  try {
    const row = JSON.parse(stdout.trim().split('\n').at(-1)!);
    if (row.head !== job.params.head || row.main !== job.params.main || !Array.isArray(row.failures)
      || !row.failures.every((s: unknown) => typeof s === 'string' && s)
      || rc !== Number(row.failures.length > 0)) return invalid;
    return { rc, outTail: row.failures.join('\n'), receipt: { head: row.head, main: row.main, failures: row.failures, verdict: rc ? 'RED' : 'GREEN' } };
  } catch { return invalid; }
}

// Executed inside gate-remote's disposable checkout. Keep policy outside the candidate tree.
export function cheapScript({ head, main, only }: Job['params'], policy: PregateRatchet, probe = false) {
  return 'const {head,main,only,policy,probe}=' + JSON.stringify({ head, main, only: only?.split(' ').slice(1), policy, probe }) + ';\n' + String.raw`
const {existsSync, readFileSync, writeSync} = require('node:fs');
const {dirname, relative, resolve} = require('node:path');
let workItem = '';
const run = argv => {
  const r = Bun.spawnSync(argv, {env: {...process.env, NO_COLOR:'1', ELANOUS_GATE_BASE_SHA:main, ...(workItem ? {ELANOUS_REVIEW_WORK_ITEM:workItem} : {})}});
  if (r.signalCode || r.exitedDueToTimeout) throw Error('interrupted measurement');
  return {rc:r.exitCode, out:r.stdout.toString(), err:r.stderr.toString()};
};
const git = (...args) => {
  const r = run(['git', ...args]);
  if (r.rc) throw Error(r.err);
  return r.out.trim();
};
function report(failures) {
  writeSync(1, JSON.stringify({head,main,failures}) + '\n');
  process.exit(Number(failures.length > 0));
}
if (probe) report([]);
if (git('rev-parse','HEAD') !== head || git('rev-parse','origin/main') !== main) throw Error('stale checkout');
git('update-ref','refs/elanous/preland/main',main);
git('checkout','-q','--detach',main);
const merge = run(['git','-c','user.name=gate','-c','user.email=gate@invalid','merge','--no-commit','--no-ff',head]);
if (merge.rc) {
  if (git('ls-files','-u')) report(['merge conflict']);
  throw Error(merge.err);
}
const changed = git('diff','--cached','--name-only','--diff-filter=ACMRD','-z',main).split('\0').filter(Boolean);
// This checkout is detached, so rules-contract cannot read the branch. As in the pregate, the PR's one review record names the work item;
// with none or several the test stays without a name and reports the unreviewed rule itself.
const records = changed.filter(p => existsSync(p)).map(p => /^\.rules\/reviews\/(.+)\.md$/.exec(p)).filter(Boolean);
if (records.length === 1) try { workItem = decodeURIComponent(records[0][1]); } catch {}
const tests = new Set(changed.filter(p => /\.(test|spec)\.[cm]?[jt]sx?$/.test(p)));
for (const path of changed) {
  const sibling = path.replace(/\.[cm]?[jt]sx?$/, '.test.ts');
  if (sibling !== path && existsSync(sibling)) tests.add(sibling);
}
// Reverse import closure includes cross-folder tests, re-exports and literal dynamic imports.
// A parse/read fault is an unmeasured job, never a GREEN receipt.
const tracked = git('ls-files','-z').split('\0').filter(Boolean);
const trackedSet = new Set(tracked.concat(changed));
const reverse = new Map();
for (const path of tracked.filter(p => /\.[cm]?[jt]sx?$/.test(p) && existsSync(p))) {
  const loader = /x$/.test(path) ? 'tsx' : 'ts';
  for (const imp of new Bun.Transpiler({loader}).scanImports(readFileSync(path, 'utf8').replace(/^#![^\n]*(?:\n|$)/, ''))) {
    let target;
    try { target = relative(process.cwd(), Bun.resolveSync(imp.path, dirname(resolve(path)))); }
    catch (error) {
      if (!imp.path.startsWith('.')) continue;
      // Preserve deleted-source edges. A selected importing test will measure the missing module.
      const raw = relative(process.cwd(), resolve(dirname(path), imp.path));
      const stem = raw.replace(/\.[cm]?[jt]sx?$/, '');
      target = [raw, ...['.ts','.tsx','.js','.jsx','.mts','.cts','/index.ts','/index.js'].map(ext => stem + ext)]
        .find(candidate => trackedSet.has(candidate));
      if (!target) continue;
    }
    if (!trackedSet.has(target)) continue;
    const readers = reverse.get(target) || new Set();
    readers.add(path); reverse.set(target, readers);
  }
}
if (only) { tests.clear(); for (const p of only) tests.add(p); }
const affected = new Set(changed), pending = only ? [] : [...changed];
while (pending.length) for (const reader of reverse.get(pending.pop()) || []) {
  if (!affected.has(reader)) { affected.add(reader); pending.push(reader); }
}
if (!only) for (const path of affected) if (/\.(test|spec)\.[cm]?[jt]sx?$/.test(path)) tests.add(path);
for (const pattern of policy.tests) {
  const matches = [...new Bun.Glob(pattern).scanSync('.')];
  // The list can be newer than this pinned main: only a ratchet the candidate removed is RED. receipt-carry re-checks once main has it.
  if (!matches.length && git('ls-tree','-r','--name-only','-z',main).split('\0').some(p => new Bun.Glob(pattern).match(p))) report(['Missing ratchet ' + pattern]);
  for (const path of matches) tests.add(path);
}
// Ratchets inspect committed diffs as well as files. Materialize only in this clone.
git('-c','user.name=gate','-c','user.email=gate@invalid','commit','--allow-empty','-qm','cheap-check');
function measure() {
  const files = [...tests].filter(p => existsSync(p)).map(p => './'+p);
  const failed = [];
  if (files.length) {
    const r = run(['bun','test','--timeout',String(policy.perTestTimeoutSec * 1000),...files]);
    const log = r.err + '\n' + r.out;
    let file = '';
    for (const line of log.split('\n')) {
      // On a long run bun prints every failure again under this header. Counted twice, a real RED read as an unmeasured (infra) run.
      if (/^\d+ tests? failed:$/.test(line)) break;
      if (/\.(test|spec)\.[cm]?[jt]sx?:$/.test(line)) file = line.slice(0,-1);
      if (line.startsWith('(fail) ')) failed.push(file + ' > ' + line.slice(7).replace(/ \[[\d.]+m?s\]$/, ''));
    }
    if (r.rc !== Number(failed.length > 0) || !log.includes('\nRan ') ||
        /\d+ errors?\s*$/m.test(log.replace(/^\s*0 errors?\s*$/gm,'')) ||
        Number(log.match(/^\s*(\d+) fail\s*$/m)?.[1]) !== failed.length)
      throw Error('incomplete test measurement: rc ' + r.rc + ', ' + failed.length + ' failures read, tail: ' + log.trim().split('\n').slice(-6).join(' | ').slice(-400));
  }
  const iso = run(['bun','scripts/ci-isolation-hardcode-gate.ts']);
  const violations = [...iso.err.matchAll(/^  (.+: \d+ → \d+ )\(\+/gm)].map(m => 'isolation ' + m[1]);
  if (iso.rc !== Number(violations.length > 0) || !(iso.err+iso.out).includes('[isolation-gate] ' + (iso.rc?'FAIL':'PASS')))
    throw Error('incomplete isolation measurement');
  return failed.concat(violations);
}
const candidate = measure();
if (!candidate.length) report([]);
git('checkout','-q','--detach',main);
const baseline = measure();
report(candidate.filter(name => {
  const i = baseline.indexOf(name);
  if (i < 0) return true;
  baseline.splice(i,1);
  return false;
}));
`;
}
