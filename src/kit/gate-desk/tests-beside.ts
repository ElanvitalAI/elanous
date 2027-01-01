// TESTS-BESIDE-END-IN-TIME (12-26). S: the light check ran every test in the folder of every changed file. C: one scene in sim-world/supervisors stood
// for 1,911 test files, so from 12-25 15:00 on 1 to 10 checks an hour finished and 30 to 67 ran out of time, some heads for the 33rd time. Q: which tests
// beside a change belong to it, and for how long? A: those that import a changed file, the small ones first, until their time is over.
// Observation: `beside` on the step and `selection` on the receipt name what was left out; it goes to the check after landing (wide-check-due.jsonl).
// Recovery: a check that ran out of time twice with the same rules on one head is not started a third time; a new head or new rules start it again.
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { parse } from 'yaml';
import { policiesDir, withOpsValues } from '../ops-values/reader.js';

const policyPath = () => resolve(policiesDir(), 'pregate-light.yaml');
/** Seconds the tests beside the change may take in one check. The PR's own tests, the tests named like a changed file and the required scenes are never cut. */
export const besideBudgetSec = (path = policyPath()): number => seconds('beside_budget_sec', path);
/** Seconds one file of the PR's own tests or required scenes may take. */
export const ownTestMaxSec = (path = policyPath()): number => seconds('own_test_max_sec', path);
function seconds(key: string, path: string): number {
  const n = (withOpsValues('pregate-light.yaml', parse(readFileSync(path, 'utf8'))) as Record<string, unknown> | null)?.[key];
  if (!Number.isSafeInteger(n) || (n as number) < 1) throw new Error(`pregate-light policy: positive ${key} required`);
  return n as number;
}

/** Ships in the check's script (needs run, range, testRun, testRunBeside, existsSync, dirname, join). Both the full check and the one after a receipt use it. */
export const TESTS_BESIDE_JS = String.raw`
const isTestFile = f => /\.(?:test|spec)\.[cm]?[jt]sx?$/u.test(f);
/** The tests a change must run to their end: the ones it changes, and the ones named like a file it changes. */
const ownTests = files => {
  const own = new Set();
  for (const f of files) {
    if (isTestFile(f) && existsSync(f)) { own.add(f); continue; }
    const stem = f.replace(/\.[cm]?[jt]sx?$/u, ''), dir = dirname(f);
    for (const cand of [stem + '.test.ts', stem + '.test.tsx', stem + '.sim.test.ts', stem + '.sim.test.tsx', join(dir, dir.split('/').pop() + '.test.ts')]) if (existsSync(cand)) own.add(cand);
  }
  return own;
};
/** The tests that import a changed file, the smallest first (bun keeps no length of a file; its size stands for it). A pull request of scenes alone has none. */
const testsBeside = () => {
  const fs = require('node:fs');
  const diff = run('git', ['diff', '-z', '--name-only', range]);
  if (diff.status !== 0) throw new Error('tests beside: diff failed');
  const bare = f => f.replace(/\.[cm]?[jt]sx?$/u, '').replace(/\/index$/u, '');
  const changed = diff.stdout.split('\0').filter(f => /\.[cm]?[jt]sx?$/u.test(f) && !isTestFile(f) && !/^(docs|evidence|graphs)\//u.test(f));
  if (changed.every(f => f.startsWith('src/ux-sim/sim-world/'))) return [];
  const wanted = new Set(changed.map(bare)), found = new Map();
  // './index' names the same file as its folder does
  const names = [...new Set([...[...wanted].map(p => '/' + p.split('/').pop()), ...changed.filter(f => /\/index\.[cm]?[jt]sx?$/u.test(f)).flatMap(() => ['/index', "'..'", '".."', "'.'", '"."'])])];
  const listed = run('git', ['grep', '-lIzF', ...names.flatMap(n => ['-e', n]), '--', '*.ts', '*.tsx', '*.js', '*.mjs', '*.cjs']);
  if (listed.status !== 0 && listed.status !== 1) throw new Error('tests beside: search failed');
  for (const file of listed.stdout.split('\0')) {
    if (!isTestFile(file) || !existsSync(file)) continue;
    const text = fs.readFileSync(file, 'utf8');
    for (const m of text.matchAll(/(?:\bfrom|\bimport|\brequire|\bimport\s*\(|\brequire\s*\()\s*\(?\s*['"](\.[^'"]*)['"]/gu))
      if (wanted.has(bare(join(dirname(file), m[1])))) { found.set(file, text.length); break; }
  }
  return [...found].sort((a, b) => a[1] - b[1] || (a[0] < b[0] ? -1 : 1)).map(([file]) => file);
};
/** The tests that belong to the change run to their end, each file in its own process and within ownMs. The ones beside it follow in small groups;
 *  none starts, and none goes on, past their time. */
const testRunWithin = (must, beside, budgetMs, ownMs, atOnce) => {
  const parts = must.length ? [testRunBeside(['test'], must, { timeout: ownMs * must.length, each: ownMs }, atOnce)] : [], ran = [...must], left = [], began = Date.now();
  let cut;
  const broken = r => r.error || r.signal || !r.junit;
  for (let i = 0; i < beside.length; i += 4) {
    const group = beside.slice(i, i + 4), room = budgetMs - (Date.now() - began);
    const r = room > 0 && !parts.some(broken) ? testRun(['test'], group, { timeout: room, killSignal: 'SIGKILL' }) : null;
    if (r && r.error && r.error.code === 'ETIMEDOUT') cut = r;
    if (!r || r === cut) { left.push(...group); continue; }
    parts.push(r); ran.push(...group);
  }
  // not one test came to its end: that is no answer, never a pass
  if (cut && !parts.length) return { ...cut, files: ran, beside: { of: beside.length, left } };
  const bad = parts.find(broken), last = bad || parts.find(r => r.status !== 0) || parts[0] || { status: 0 };
  const all = key => parts.map(r => r[key] || '').join('\n');
  return { status: last.status, signal: last.signal, error: last.error, stdout: all('stdout'), stderr: all('stderr'), log: all('log'),
    junit: parts.every(r => r.junit) ? parts.length ? all('junit') : '<testsuites></testsuites>' : null, files: ran, stood: parts[0]?.stood, parts: parts.flatMap(r => r.parts || [r]).map(r => ({ log: r.log, junit: r.junit, files: r.files })), beside: { of: beside.length, left } };
};`;

/** What the receipt says of the tests that were left out · null = all ran. */
export function besideSelection(steps: readonly { readonly name: string; readonly beside?: unknown }[], focused: number): { tests: number; of: number; cut: true; late: string[]; omitted: string[] } | null {
  const b = steps.find(s => s.name === 'focused')?.beside as { left?: unknown } | undefined;
  const left = Array.isArray(b?.left) ? b.left.filter((f): f is string => typeof f === 'string') : [];
  return left.length ? { tests: focused, of: focused + left.length, cut: true, late: left, omitted: left } : null;
}

export const LIGHT_TIMED_OUT = 'light check ran out of time twice on this head';
/** The rules this check runs by. With other rules, a head that ran out of time is worth another start. */
export function lightRules(): string {
  const text = ['live.ts', 'tests-beside.ts'].map(f => readFileSync(resolve(import.meta.dir, f), 'utf8'));
  return createHash('sha256').update(JSON.stringify([...text, withOpsValues('pregate-light.yaml', parse(readFileSync(policyPath(), 'utf8')))])).digest('hex').slice(0, 12);
}
/** The answer for a check that ran out of time: the first goes to another server, the second ends it for these rules. */
export function lightTimedOut(job: { readonly host?: string; readonly stoppedHosts?: Readonly<Record<string, readonly string[]>> }, why: string, rules = lightRules()): { why: string; stoppedWhy: string } {
  const stoppedWhy = `ran out of time by rules ${rules}`, before = job.stoppedHosts?.[stoppedWhy] ?? [];
  return { stoppedWhy, why: before.length ? `${LIGHT_TIMED_OUT} by rules ${rules} (${[...before, job.host].join(', ')}) · not started a third time without a change` : why };
}
export const lightEnded = (why: string | undefined, rules: () => string = lightRules): boolean => !!why?.startsWith(LIGHT_TIMED_OUT) && why.includes(` by rules ${rules()} `);
