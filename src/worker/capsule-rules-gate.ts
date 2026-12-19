// CAPSULE-RULES-GATE-BEFORE-PR (0.4.5 P0 · fleet 12-04: capsule PRs came out RED in pregate on rules-and-ratchets — NUMGUARD
// lines without a source comment · diff-check whitespace — and waited for the land graph's autofix lane after a full pregate).
//
// S: a capsule's PR (the child's own · or the parent's salvage draft) leaves the capsule for the conductor's harvest → pregate.
//    The capsule's own gate never ran test/rules-contract.test.ts nor `git diff --check`, which pregate's rules step runs.
// C: the mechanical reds are named by line and fixed without judgement (src/land-graph/autofix.ts · #42761) — yet each one cost a
//    pregate round and a landing slot before the land graph fixed it.
// Q: how does a capsule hand over a PR whose rules step is already green — or say exactly why it is not?
// A: before the capsule ends (its PR is still draft · not harvested yet), the parent runs the rules step in the checkout at the
//    PR head: `git diff --check <merge-base>` ⊕ the rules test with ELANOUS_GATE_BASE_SHA=<merge-base>. A RED goes through the
//    land autofix planner/fixers (planAutofix · editsFor — the same functions, no copy), one commit, rerun (≤ autofix_rounds),
//    and only a green head is pushed (plain push, never forced). Still red → the line «rules-gate red: …» rides the end.
//    The PR number is needed by the NUMGUARD fixer (`// 출처: #<PR>`), so the gate runs right after the draft opens.
//    Numbers / names: graphs/policies/worker-fleet.yaml drivers.child-harness.rules_gate.
// 세 얼굴: 관측 = the gate line (capsule output ⊕ the end reason / reply) · 판단 근거 = the diff-check output ⊕ the rules test
//          output ⊕ the autofix plan · 수복과 인계 = mechanical reds fixed and pushed · the rest named «rules-gate red: …» for the
//          conductor's autopsy and the land graph's autofix lane · a gate that cannot run says «unmeasured» and never blocks.
import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { parse as parseYaml } from 'yaml';
import { gitAt, SMART_MERGE_IDENTITY } from '../git-fs/smart-run.js';
import { addedLines, AUTOFIX_TRAILER, editsFor, failBlocks, planAutofix, type LandAutofixPolicy } from '../land-graph/autofix.js';
import { ratchetGuides } from './capsule-pre-push.js';
import type { ChildHarnessContinueResult } from './child-harness-continue.js';

export interface RulesGatePolicy {
  readonly remote: string;
  readonly mainRef: string;
  /** The rules step argv, run with cwd = the checkout and ELANOUS_GATE_BASE_SHA = the merge-base. */
  readonly testArgv: readonly string[];
  readonly timeoutMin: number;
  /** How many autofix commit → rerun rounds before the gate says red. */
  readonly autofixRounds: number;
}

export function parseRulesGatePolicy(raw: unknown): { policy: RulesGatePolicy | null; errors: string[] } {
  const b = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>;
  const errors: string[] = [];
  const key = (k: string): string => `drivers.child-harness.rules_gate.${k}`;
  const str = (k: string): string => {
    const v = b[k];
    if (typeof v === 'string' && v.trim()) return v.trim();
    errors.push(`${key(k)}: a non-empty string is required`);
    return '';
  };
  const posInt = (k: string): number => {
    const v = b[k];
    if (typeof v === 'number' && Number.isInteger(v) && v > 0) return v;
    errors.push(`${key(k)}: a positive integer is required`);
    return 0;
  };
  const argv = Array.isArray(b.test_argv) && b.test_argv.length > 0 && b.test_argv.every((x) => typeof x === 'string' && x.trim())
    ? (b.test_argv as string[]).map((x) => x.trim()) : (errors.push(`${key('test_argv')}: a non-empty list of strings is required`), []);
  const policy = { remote: str('remote'), mainRef: str('main_ref'), testArgv: argv, timeoutMin: posInt('timeout_min'), autofixRounds: posInt('autofix_rounds') };
  return errors.length > 0 ? { policy: null, errors } : { policy, errors };
}

export function loadRulesGatePolicy(path: string): RulesGatePolicy {
  if (!existsSync(path)) throw new Error(`worker-fleet policy missing: ${path}`);
  const doc = parseYaml(readFileSync(path, 'utf8')) as { drivers?: Record<string, { rules_gate?: unknown } | undefined> } | null;
  const parsed = parseRulesGatePolicy(doc?.drivers?.['child-harness']?.rules_gate);
  if (!parsed.policy) throw new Error(parsed.errors.join('; '));
  return parsed.policy;
}

/** The checkout operations — production: git ⊕ the rules test in the capsule checkout; a sim fakes them. Never throws on a
 *  non-zero exit (diff-check and the test answer through their status). */
export interface RulesGateOps {
  git(args: readonly string[]): { readonly status: number | null; readonly stdout: string; readonly stderr: string };
  /** The rules step with ELANOUS_GATE_BASE_SHA = base — exit code (null = did not finish) ⊕ stdout+stderr. */
  rulesTest(base: string): { readonly code: number | null; readonly out: string };
  read(file: string): string | null;
  write(file: string, text: string): void;
}

export interface RulesGateResult {
  /** green = nothing red · fixed = red, autofixed, green, pushed · red = still red (or the fix could not be pushed) ·
   *  unmeasured = the gate could not run (never blocks). */
  readonly state: 'green' | 'fixed' | 'red' | 'unmeasured';
  readonly line: string;
  /** The pushed autofix head (state fixed). */
  readonly head?: string;
}

type Red = { step: string; text: string | null };
const firstLine = (s: string): string => (s.trim().split('\n')[0] ?? '').slice(0, 160);

/** One measure of the rules step on HEAD: the red steps, or why it could not be measured. */
function measure(ops: RulesGateOps, base: string): { red: Red[] } | { unmeasured: string } {
  const red: Red[] = [];
  const dc = ops.git(['diff', '--check', base, 'HEAD']);
  if (dc.status === null) return { unmeasured: 'git diff --check did not finish' };
  if (dc.status !== 0) red.push({ step: 'diff-check', text: dc.stdout });
  const t = ops.rulesTest(base);
  if (t.code === null) return { unmeasured: 'rules test did not finish' };
  if (t.code !== 0) {
    // a run with no failing test and no redaction message is a run that did not start (missing deps · bun) — not a rules RED
    if (failBlocks(t.out).length === 0 && !/private redaction would change code identifiers/.test(t.out)) {
      return { unmeasured: `rules test exit ${t.code} without a failing test: ${firstLine(t.out) || 'no output'}` };
    }
    red.push({ step: 'rules-and-ratchets', text: t.out });
  }
  return { red };
}

const redNames = (red: readonly Red[]): string => red.map((r) => {
  if (r.step !== 'rules-and-ratchets' || !r.text) return r.step;
  const names = [...new Set(failBlocks(r.text).map((f) => f.name))];
  const label = names.length ? `${r.step} (${names.slice(0, 3).join(' · ').slice(0, 200)})` : r.step;
  const guides = Object.entries(ratchetGuides).filter(([name]) => r.text!.toUpperCase().includes(name));
  return [label, ...guides.map(([name, guide]) => name + ': ' + guide)].join(' · ');
}).join(' · ');

/** Run the rules step at the PR head in this checkout, autofix the mechanical reds, push a green fix to `branch`. */
export function capsuleRulesGate(input: {
  readonly pr: number;
  readonly branch: string;
  readonly policy: RulesGatePolicy;
  readonly ops: RulesGateOps;
  readonly landPolicy?: LandAutofixPolicy;
}): RulesGateResult {
  const { ops, policy, pr } = input;
  const unmeasured = (why: string): RulesGateResult => ({ state: 'unmeasured', line: `rules-gate unmeasured (#${pr}): ${why}` });
  try {
    if (ops.git(['fetch', '-q', policy.remote, policy.mainRef]).status !== 0) return unmeasured(`fetch ${policy.remote} ${policy.mainRef} failed`);
    const mb = ops.git(['merge-base', `${policy.remote}/${policy.mainRef}`, 'HEAD']);
    const base = mb.stdout.trim();
    if (mb.status !== 0 || !base) return unmeasured('merge-base unreadable');
    let m = measure(ops, base);
    if ('unmeasured' in m) return unmeasured(m.unmeasured);
    if (m.red.length === 0) return { state: 'green', line: `rules-gate green (#${pr})` };
    const applied: string[] = [];
    for (let round = 0; round < policy.autofixRounds && m.red.length > 0; round++) {
      const plan = planAutofix(m.red, input.landPolicy);
      const diff = ops.git(['diff', '-U0', '--no-color', '--no-ext-diff', base, 'HEAD']);
      if (diff.status !== 0) return { state: 'red', line: `rules-gate red (#${pr}): ${redNames(m.red)} — PR diff unreadable` };
      const e = editsFor(plan, pr, addedLines(diff.stdout), (f) => ops.read(f));
      if ('semantic' in e) return { state: 'red', line: `rules-gate red (#${pr}): ${redNames(m.red)} — not mechanical: ${e.semantic.slice(0, 300)}` };
      for (const [f, t] of e.files) ops.write(f, t);
      const kinds = [...new Set(e.applied.map((a) => a.kind))].map((k) => `${k} ${e.applied.filter((a) => a.kind === k).length}`).join(' · ');
      applied.push(kinds);
      if (ops.git(['add', '--', ...e.files.keys()]).status !== 0) return { state: 'red', line: `rules-gate red (#${pr}): ${redNames(m.red)} — git add failed` };
      const cm = ops.git([...SMART_MERGE_IDENTITY, 'commit', '-q', '--no-verify', '-m', `autofix(capsule): mechanical rules-gate RED on #${pr} — ${kinds}`,
        '-m', `The capsule rules gate (CAPSULE-RULES-GATE-BEFORE-PR) fixed only the lines the ratchets named:\n${e.applied.map((a) => `- ${a.kind} ${a.file}:${a.line}`).slice(0, 40).join('\n')}`,
        '-m', `${AUTOFIX_TRAILER}: ${kinds}`]);
      if (cm.status !== 0) return { state: 'red', line: `rules-gate red (#${pr}): ${redNames(m.red)} — autofix commit failed: ${firstLine(cm.stderr || cm.stdout)}` };
      m = measure(ops, base);
      if ('unmeasured' in m) return unmeasured(`after autofix: ${m.unmeasured}`);
    }
    if (m.red.length > 0) return { state: 'red', line: `rules-gate red (#${pr}) after autofix (${applied.join(' · ')}): ${redNames(m.red)}` };
    const head = ops.git(['rev-parse', 'HEAD']).stdout.trim();
    // plain push: a fast-forward of the PR branch — never forced
    const push = ops.git(['push', '-q', policy.remote, `HEAD:refs/heads/${input.branch}`]);
    if (push.status !== 0) return { state: 'red', line: `rules-gate red (#${pr}): autofix green locally but push refused: ${firstLine(push.stderr || push.stdout)}` };
    return { state: 'fixed', head, line: `rules-gate green after autofix (#${pr} · ${applied.join(' · ')}) · pushed ${head.slice(0, 12)} to ${input.branch}` };
  } catch (error) {
    return unmeasured(firstLine(error instanceof Error ? error.message : String(error)));
  }
}

/** The end carries the gate's line (green says nothing): a done reply keeps its LAST line (a CHILD_RESULT / end line) last. */
export function endAfterRulesGate(end: ChildHarnessContinueResult, r: RulesGateResult): ChildHarnessContinueResult {
  if (r.state === 'green') return end;
  const lines = end.reply.split('\n');
  let last = lines.length - 1;
  while (last > 0 && !lines[last]!.trim()) last -= 1;
  const reply = end.state === 'done' && end.reply.trim() ? [...lines.slice(0, last), r.line, ...lines.slice(last)].join('\n') : end.reply;
  return { ...end, reason: `${end.reason} · ${r.line}`, reply };
}

/** Production ops: git and the rules test in `cwd` (the capsule checkout at the PR head). */
export function liveRulesGateOps(cwd: string, policy: RulesGatePolicy): RulesGateOps {
  const timeoutMs = policy.timeoutMin * 60_000; // not-policy: minutes → ms
  const OUTPUT_BYTES = 256 * 1024 * 1024; // not-policy: the same output ceiling gitAt uses
  const git = gitAt(cwd, { timeoutMs });
  return {
    git: (args) => git(args),
    rulesTest(base) {
      const r = spawnSync(policy.testArgv[0]!, policy.testArgv.slice(1), {
        cwd, encoding: 'utf8', maxBuffer: OUTPUT_BYTES, timeout: timeoutMs, env: { ...process.env, ELANOUS_GATE_BASE_SHA: base },
      });
      return { code: r.error ? null : r.status, out: `${r.stdout ?? ''}${r.stderr ?? ''}` };
    },
    read(file) { try { return readFileSync(join(cwd, file), 'utf8'); } catch { return null; } },
    write(file, text) { writeFileSync(join(cwd, file), text); },
  };
}
