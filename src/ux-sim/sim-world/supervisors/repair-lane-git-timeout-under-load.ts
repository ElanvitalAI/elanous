import { chmodSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { parse } from 'yaml';
import { gitAt, type GitRun } from '../../../git-fs/smart-run.js';
import { appendRepairRow, boardOf, excludedHeads, loadRepairPolicy, readRepairRows, repairPr, selectTargets } from '../../../kit/smart-merge/repair-lane.js';
import type { SimWorldScenario } from '../types.js';

// The child-process lower bound comes from graphs/policies/kit-host-exec.yaml.
const timeout = (parse(readFileSync(join(import.meta.dir, '../../../../graphs/policies/kit-host-exec.yaml'), 'utf8')) as { min_timeout_ms: number }).min_timeout_ms;
const id = ['-c', 'user.name=sim', '-c', 'user.email=sim@invalid', '-c', 'commit.gpgsign=false'];

function runCase(root: string, operation: 'fetch' | 'worktree' | 'rev-parse' | 'push', mode: 'timeout' | 'failure') {
  mkdirSync(root, { recursive: true });
  const origin = join(root, 'origin.git');
  const author = join(root, 'author');
  const land = join(root, 'land');
  const bin = join(root, 'bin');
  const git = Bun.which('git');
  if (!git) throw new Error('git unavailable');
  const must = (cwd: string, args: string[]) => {
    const r = gitAt(cwd)(args);
    if (r.status !== 0) throw new Error(`git ${args.join(' ')}: ${r.stderr}`);
    return r.stdout.trim();
  };
  must(root, ['init', '--bare', '-q', '-b', 'main', origin]);
  must(root, ['clone', '-q', origin, author]);
  must(author, ['checkout', '-q', '-b', 'main']);
  writeFileSync(join(author, 'base.txt'), 'base\n');
  must(author, ['add', '.']); must(author, [...id, 'commit', '-q', '-m', 'base']);
  must(author, ['push', '-q', 'origin', 'main']);
  must(author, ['checkout', '-q', '-b', 'feature']);
  writeFileSync(join(author, 'feature.txt'), 'feature\n');
  must(author, ['add', '.']); must(author, [...id, 'commit', '-q', '-m', 'feature']);
  const head = must(author, ['rev-parse', 'HEAD']);
  must(author, ['push', '-q', 'origin', 'feature']);
  must(author, ['checkout', '-q', 'main']);
  writeFileSync(join(author, 'main.txt'), 'main\n');
  must(author, ['add', '.']); must(author, [...id, 'commit', '-q', '-m', 'main']);
  must(author, ['push', '-q', 'origin', 'main']);
  must(root, ['clone', '-q', origin, land]);
  for (const [key, value] of [['user.name', 'sim'], ['user.email', 'sim@invalid'], ['commit.gpgsign', 'false']]) must(land, ['config', key!, value!]);
  mkdirSync(bin);
  writeFileSync(join(bin, 'git'), '#!/bin/sh\nif [ "$3" = "$SIM_OPERATION" ] && { [ "$3" != worktree ] || [ "$4" = add ]; }; then\n  if [ "$SIM_MODE" = timeout ]; then exec /usr/bin/tail -f /dev/null; else echo injected-failure >&2; exit 1; fi\nfi\nexec "$SIM_REAL_GIT" "$@"\n');
  chmodSync(join(bin, 'git'), 0o755);
  const policy = loadRepairPolicy();
  if (!policy) throw new Error('repair policy unavailable');
  let inject = true;
  let calls = 0;
  let attemptedArgs: readonly string[] = [];
  const gitFor = (cwd: string): GitRun => {
    const real = gitAt(cwd);
    return (args, opts) => {
      const match = args[0] === operation && (operation !== 'worktree' || args[1] === 'add');
      if (match) { calls++; if (inject && calls === 1) attemptedArgs = [...args]; }
      return match && inject ? real(args, { ...opts, timeoutMs: timeout, env: { ...opts?.env, PATH: `${bin}:${process.env.PATH}`, SIM_REAL_GIT: git, SIM_OPERATION: operation, SIM_MODE: mode } }) : real(args, opts);
    };
  };
  const req = { repo: land, pr: 1, head, branch: 'feature', lockDir: join(root, 'locks'), gitFor, handBusyCheck: () => null, push: operation === 'push' };
  const deps = { exec: () => ({ ok: true, out: '' }), focused: () => ({ ok: true, why: '' }) };
  const first = repairPr(req, policy, deps, true);
  appendRepairRow(root, { at: new Date().toISOString(), pr: first.pr, head, result: first.result, why: first.why });
  if (mode === 'timeout') {
    for (let tick = 1; tick < policy.maxFailures; tick++) {
      const prior = readRepairRows(root);
      const targets = selectTargets({ prs: [{ number: first.pr, head, branch: 'feature' }], landRows: [], triage: [], repairRows: prior, behind: () => policy.staleBehind, policy, nowMs: Date.now() }).targets;
      if (targets.length !== 1) throw new Error('timeout excluded before next tick');
      const retry = repairPr(req, policy, deps, true);
      if (retry.result !== 'transient') throw new Error(`timeout retry: ${retry.result} ${retry.why}`);
      appendRepairRow(root, { at: new Date().toISOString(), pr: retry.pr, head, result: retry.result, why: retry.why });
    }
  }
  const rows = readRepairRows(root);
  const excluded = excludedHeads(rows, policy).has(`${first.pr}@${head}`);
  const board = boardOf(rows, new Map([[first.pr, head]]), 1, policy, new Date());
  const selected = selectTargets({ prs: [{ number: first.pr, head, branch: 'feature' }], landRows: [], triage: [], repairRows: rows, behind: () => policy.staleBehind, policy, nowMs: Date.now() }).targets;
  inject = false;
  if (selected.length !== 1) throw new Error(`next tick did not select target: ${JSON.stringify(selected)}`);
  const second = repairPr(req, policy, deps, true);
  return { first, second, excluded, unrepairable: board.unrepairable, calls, attemptedArgs, expectedCalls: (mode === 'timeout' ? policy.maxFailures : 1) + 1 };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'REPAIR-LANE-GIT-TIMEOUT-UNDER-LOAD',
  title: 'confirmed git timeout retries on the next repair tick',
  async run(ctx) {
    try {
      const rows = [];
      for (const op of ['fetch', 'worktree', 'rev-parse', 'push'] as const) {
        for (const mode of ['timeout', 'failure'] as const) {
          if ((op === 'rev-parse' && mode === 'failure') || (op === 'push' && mode === 'timeout')) continue;
          const row = runCase(join(ctx.universeRoot, `${ctx.seed}-${op}-${mode}`), op, mode);
          const expectedFirst = mode === 'timeout' ? 'transient' : 'failed';
          if (row.first.result !== expectedFirst || row.excluded || row.unrepairable !== 0 || (op !== 'rev-parse' && row.calls !== row.expectedCalls) || row.second.result !== 'repaired') {
            return { ok: false, reason: `${op}-${mode}`, diff: JSON.stringify(row) };
          }
          if (mode === 'timeout' && op !== 'rev-parse' && row.first.why !== `git timeout ${timeout} · ${row.attemptedArgs.join(' ')}`) return { ok: false, reason: `${op}-reason`, diff: row.first.why };
          if (op === 'rev-parse' && (row.first.smart !== 'head-moved' || !row.first.why.startsWith('remote moved — nothing pushed: branch feature is at ?'))) return { ok: false, reason: 'other-command-changed', diff: JSON.stringify(row.first) };
          if (mode === 'failure' && op === 'fetch' && row.first.why !== 'fetch failed: injected-failure') return { ok: false, reason: 'fetch-failure-changed', diff: row.first.why };
          if (mode === 'failure' && op === 'worktree' && row.first.why !== 'worktree add failed') return { ok: false, reason: 'worktree-failure-changed', diff: row.first.why };
          if (op === 'push' && row.first.why !== 'push refused: injected-failure') return { ok: false, reason: 'push-failure-changed', diff: row.first.why };
          rows.push({ op, mode, first: row.first.result, why: row.first.why, excluded: row.excluded, next: row.second.result, calls: row.calls });
        }
      }
      ctx.recorder.event('repair-lane-git-timeout-under-load', { rows });
      return { ok: true };
    } catch (e) { return { ok: false, reason: 'fixture-error', diff: String(e) }; }
  },
}];
