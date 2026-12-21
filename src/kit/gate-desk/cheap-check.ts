import { readFileSync } from 'node:fs';
import { submit, type DeskStore, type Job, type JobKinds } from './index.js';
import type { ExecOutcome, PregateRatchet } from './live.js';
import type { CheckResult } from '../../land-graph/train/body.js';

export const testJob = (kind: string) => kind === 'pregate-light' || kind === 'cheap-check';

// Submit the whole bundle before inspecting results so the desk sees full demand.
export function cheapChecks(store: DeskStore, kinds: JobKinds, main: string,
  cars: readonly { pr: number; head: string }[], now: number): CheckResult {
  const jobs = cars.map(({ pr, head }) => {
    const params = { pr: String(pr), head, main };
    const ask = { kind: 'cheap-check', by: 'land-train', params };
    const { job } = submit(store, kinds, ask, now);
    if (job.status !== 'done') return job;
    try {
      const row = JSON.parse(readFileSync(job.result!.receiptPath!, 'utf8'));
      if (row.key === job.key && row.attempt === job.attempt && row.head === head && row.main === main
        && row.rc === job.result?.rc && row.verdict === (row.rc ? 'RED' : 'GREEN')
        && Array.isArray(row.failures) && Number(row.failures.length > 0) === row.rc) return job;
    } catch { /* Re-measure missing or torn evidence. */ }
    return submit(store, kinds, { ...ask, params: { ...params, regate: 'receipt-' + job.attempt } }, now).job;
  });
  for (const job of jobs) {
    if (job.status === 'done' && job.result?.rc === 1)
      return { verdict: 'red', detail: job.result.outTail || job.key, measuredHost: job.host };
  }
  const waiting = jobs.find(j => j.status !== 'done' || j.result?.rc !== 0);
  return waiting ? { verdict: 'unmeasured', infra: true, detail: waiting.key + ' ' + waiting.status }
    : { verdict: 'green', detail: jobs.map(j => j.key).join(' ') };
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
export function cheapScript({ head, main }: Job['params'], policy: PregateRatchet, probe = false) {
  return 'const {head,main,policy,probe}=' + JSON.stringify({ head, main, policy, probe }) + ';\n' + String.raw`
const {existsSync,writeSync} = require('node:fs');
const run = argv => {
  const r = Bun.spawnSync(argv, {env: {...process.env, NO_COLOR:'1', ELANOUS_GATE_BASE_SHA:main}});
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
git('checkout','-q','--detach',main);
const merge = run(['git','-c','user.name=gate','-c','user.email=gate@invalid','merge','--no-commit','--no-ff',head]);
if (merge.rc) {
  if (git('ls-files','-u')) report(['merge conflict']);
  throw Error(merge.err);
}
const changed = git('diff','--cached','--name-only','--diff-filter=ACMR','-z',main).split('\0').filter(Boolean);
const tests = new Set(changed.filter(p => /\.(test|spec)\.[cm]?[jt]sx?$/.test(p)));
for (const path of changed) {
  const sibling = path.replace(/\.[cm]?[jt]sx?$/, '.test.ts');
  if (sibling !== path && existsSync(sibling)) tests.add(sibling);
}
for (const pattern of policy.tests) {
  const matches = [...new Bun.Glob(pattern).scanSync('.')];
  if (!matches.length) report(['Missing ratchet ' + pattern]);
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
      if (/\.(test|spec)\.[cm]?[jt]sx?:$/.test(line)) file = line.slice(0,-1);
      if (line.startsWith('(fail) ')) failed.push(file + ' > ' + line.slice(7).replace(/ \[[\d.]+m?s\]$/, ''));
    }
    if (r.rc !== Number(failed.length > 0) || !log.includes('\nRan ') ||
        /\d+ errors?\s*$/m.test(log.replace(/^\s*0 errors?\s*$/gm,'')) ||
        Number(log.match(/^\s*(\d+) fail\s*$/m)?.[1]) !== failed.length) throw Error('incomplete test measurement');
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
