import { execFileSync } from 'node:child_process';
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { ElanBrain } from '../../../kit/elan-organ/brain.js';
import { runUnionImplementation } from '../../../kit/elan-organ/union-impl.js';
import type { LiveOrganDeps } from '../../../kit/elan-organ/live.js';
import type { SimWorldScenario, SimWorldScenarioContext, SimWorldScenarioOutcome } from '../types.js';

function gitAt(cwd: string, ...args: string[]): string {
  return execFileSync('git', args, { cwd, encoding: 'utf8', timeout: 15_000 }).trim();
}

function commitOnWorktree(origin: string, scratch: string, baseSha: string, branch: string, file: string, content: string): string {
  const wt = join(scratch, `wt-${branch.replace(/\W+/g, '-')}`);
  gitAt(origin, 'worktree', 'add', '--detach', wt, baseSha);
  try {
    gitAt(wt, 'config', 'user.name', 'Sim');
    gitAt(wt, 'config', 'user.email', 'sim@example.test');
    gitAt(wt, 'checkout', '-b', branch);
    mkdirSync(join(wt, file, '..'), { recursive: true });
    writeFileSync(join(wt, file), content);
    gitAt(wt, 'add', file);
    gitAt(wt, 'commit', '-m', `add ${file}`);
    const head = gitAt(wt, 'rev-parse', 'HEAD');
    gitAt(wt, 'push', origin, `${head}:refs/heads/${branch}`);
    return head;
  } finally {
    rmSync(wt, { recursive: true, force: true });
  }
}

async function run(ctx: SimWorldScenarioContext): Promise<SimWorldScenarioOutcome> {
  const fail = (reason: string, data: unknown): SimWorldScenarioOutcome => ({ ok: false, reason, diff: JSON.stringify(data) });
  const root = join(ctx.universeRoot, 'union-fixed-base');
  const origin = join(root, 'origin.git');
  const captain = join(root, 'captain');
  const staleHost = join(root, 'stale-host');
  const scratch = join(root, 'scratch');
  mkdirSync(root, { recursive: true });
  mkdirSync(scratch, { recursive: true });

  // 1. Create bare origin, push an old commit, and clone staleHost at that old commit.
  gitAt(root, 'init', '--bare', origin);
  gitAt(root, 'clone', origin, captain);
  gitAt(captain, 'checkout', '-b', 'main');
  gitAt(captain, 'config', 'user.name', 'Sim');
  gitAt(captain, 'config', 'user.email', 'sim@example.test');
  writeFileSync(join(captain, 'stale-old.ts'), 'export const old = 1;\n');
  gitAt(captain, 'add', 'stale-old.ts');
  gitAt(captain, 'commit', '-m', 'stale base');
  gitAt(captain, 'push', '-u', 'origin', 'main');
  gitAt(origin, 'symbolic-ref', 'HEAD', 'refs/heads/main');

  gitAt(root, 'clone', origin, staleHost);

  // 2. Advance origin/main without updating staleHost's local main or origin/main.
  writeFileSync(join(captain, 'upstream-main.ts'), 'export const upstream = 2;\n');
  gitAt(captain, 'add', 'upstream-main.ts');
  gitAt(captain, 'commit', '-m', 'upstream main');
  gitAt(captain, 'push', 'origin', 'main');
  const mergeBaseSha = gitAt(captain, 'rev-parse', 'origin/main');

  const captured: Record<string, { goal: string; base: string; hostFiles?: string[] }> = {};
  let seq = 0;

  const start: LiveOrganDeps['start'] = async (req) => {
    const unit = req.units[0]!;
    const unitBase = unit.base!;
    const role = req.role;
    const host = role === 'review' ? 'host-review' : role === 'verify' ? 'host-check' : 'host-make';
    const bodyKind = role === 'review' ? 'codex' : 'claude';
    const branch = `member-${++seq}-${unit.id}`;
    const fileMap: Record<string, string> = {
      r1: 'research-note.md',
      m1: 'src/union-a.ts',
      m2: 'src/union-b.ts',
      v1: 'verify-receipt.txt',
      w1: 'review-receipt.txt',
    };
    const file = fileMap[unit.id] ?? `${unit.id}.txt`;
    const head = commitOnWorktree(origin, scratch, unitBase, branch, file, `// ${unit.id}\n`);

    if (role === 'verify' || role === 'review') {
      // Simulate the remote host fetching only the union commit while its local main/origin/main stays stale.
      gitAt(staleHost, 'fetch', 'origin', `${head}:refs/heads/${branch}`);
      const hostFiles = gitAt(staleHost, 'diff', '--name-only', `${mergeBaseSha}..${head}`)
        .split('\n').filter(Boolean).filter(f => f !== file).sort();
      captured[role] = { goal: req.goal, base: unitBase, hostFiles };
    }

    return {
      host,
      branch,
      elan: bodyKind,
      done: Promise.resolve({
        verdict: 'done' as const,
        reason: '',
        artifacts: [],
        pid: seq,
        bodyKind,
        selectedBrain: req.brain.model,
        brainMeasured: true,
        minutes: 1,
        gbHours: 0.1,
        code: {
          kind: 'CODE' as const,
          branch,
          base: unitBase,
          head,
          files: [file],
          tests: { head, command: 'bun test', exitCode: 0, receipt: 'PASS' },
        },
      }),
    };
  };

  const result = await runUnionImplementation(root, 'UNION-REVIEW-COMPARES-TO-FIXED-BASE', 'Pin union review base', {
    git: args => gitAt(captain, ...args),
    start,
    hosts: () => ['host-make', 'host-check', 'host-review'],
    clock: { now: () => 1_700_000_000_000, wait: async () => {} },
    decompose: async () => [
      { id: 'r1', role: 'research', goal: 'Research scope' },
      { id: 'm1', role: 'make', goal: 'Make A' },
      { id: 'm2', role: 'make', goal: 'Make B' },
      { id: 'v1', role: 'verify', goal: 'Verify union' },
      { id: 'w1', role: 'review', goal: 'Review union' },
    ],
    brain: (role) => ({
      family: role === 'review' ? 'codex' : 'claude',
      model: role === 'review' ? 'gpt-5' : 'claude-4',
      route: role === 'review' ? 'r-review' : 'r-make',
    } as ElanBrain),
    door: {
      open: async (_need, brain, launch) => {
        const handle = await launch();
        return 'refused' in handle ? handle : { body: brain.family, host: handle.host, handle };
      },
      release: () => {},
    },
    pr: async () => 101,
    autopsy: async () => 'retry',
    accept: async (pr, head) => ({ pr, head, url: 'https://github.com/joosung80/elanous-agent/pull/101', checks: 'passed', landed: true, mergeSha: head }),
  }, 'fixedbase');

  if (!result.ok || result.status !== 'PASS' || result.acceptance?.landed !== true || result.acceptance.mergeSha !== result.acceptance.head) return fail('union-run-failed', result);

  for (const role of ['verify', 'review'] as const) {
    const entry = captured[role];
    if (!entry) return fail(`missing-${role}-goal`, captured);
    if (entry.goal.includes('origin/main')) return fail(`${role}-mentions-origin-main`, entry);
    if (!entry.goal.includes(mergeBaseSha)) return fail(`${role}-missing-merge-base`, { mergeBaseSha, entry });
    if (!entry.goal.includes(entry.base)) return fail(`${role}-missing-combined-head`, entry);
    const expectedFiles = role === 'verify'
      ? ['research-note.md', 'src/union-a.ts', 'src/union-b.ts']
      : ['research-note.md', 'src/union-a.ts', 'src/union-b.ts', 'verify-receipt.txt'];
    for (const f of expectedFiles) {
      if (!entry.goal.includes(f)) return fail(`${role}-missing-changed-file`, { f, entry });
    }
    if (entry.goal.includes('stale-old.ts') || entry.goal.includes('upstream-main.ts')) {
      return fail(`${role}-includes-stale-or-upstream-file`, entry);
    }
    const staleHostDiff = gitAt(staleHost, 'diff', '--name-only', `${mergeBaseSha}..${entry.base}`).split('\n').filter(Boolean).sort();
    if (JSON.stringify(staleHostDiff) !== JSON.stringify(expectedFiles)) {
      return fail(`${role}-stale-host-diff-mismatch`, { staleHostDiff, expectedFiles });
    }
  }

  ctx.recorder.event('union-fixed-base', { mergeBaseSha, verifyBase: captured.verify?.base, reviewBase: captured.review?.base });
  return { ok: true };
}

export const simWorldScenarios: SimWorldScenario[] = [
  { id: 'UNION-REVIEW-COMPARES-TO-FIXED-BASE', title: 'Union verify and review compare against fixed merge-base and head SHAs', run },
];
