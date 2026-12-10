import { expect, test } from 'bun:test';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { isInsideOpsRoot } from '../../../instance/test-write-guard.js';
import { runSimWorldPackInProcess, SIM_WORLD_PACK_ROOT } from '../kernel.js';
import type { SimWorldScenarioContext } from '../types.js';
import {
  judgeWorktree,
  reclaimWorktrees,
  type WorktreeReclaimPolicy,
} from '../../../kit/reap/worktree-reclaim.js';
import { simWorldScenarios } from './worktree-reap.js';

for (const engine of ['legacy', 'graph'] as const) {
  for (const seed of [1, 2, 3, 4, 5]) {
    test(`WORKTREE-REAP · seed ${seed} green · ${engine}`, async () => {
      const runDir = mkdtempSync(join(tmpdir(), `sim-wt-reap-${engine}-s${seed}-`));
      try {
        const events: Array<{ kind: string; data: unknown }> = [];
        const ctx = {
          world: 'guardian',
          scenarioId: 'WORKTREE-REAP',
          seed,
          engine,
          universeRoot: runDir,
          recorder: { event: (kind: string, data: unknown) => { events.push({ kind, data }); } },
          random: () => 0.5,
          device: () => { throw new Error('no device'); },
        } as unknown as SimWorldScenarioContext;
        const out = await simWorldScenarios[0]!.run(ctx);
        expect(out).toEqual({ ok: true });
        const ev = events.find(e => e.kind === 'worktree-reap')?.data as { removed: number; kept: Record<string, number>; maintLine: string; postRestartRemoved: number } | undefined;
        expect(ev?.removed).toBe(3);
        expect(ev?.kept['tracked changes']).toBe(2);
        expect(ev?.kept['a process works in it']).toBe(1);
        expect(ev?.kept['HEAD not in origin/main']).toBe(1);
        expect(ev?.maintLine).toContain('worktree-reclaim removed=3');
        expect(ev?.postRestartRemoved).toBe(2);
      } finally {
        rmSync(runDir, { recursive: true, force: true });
      }
    }, 60_000);
  }
}

test('guardian/WORKTREE-REAP pack passes in-process SimWorld runner', async () => {
  const scratch = isInsideOpsRoot(tmpdir()) ? '/tmp' : tmpdir();
  const runDir = mkdtempSync(join(scratch, 'pack-wt-reap-'));
  try {
    const { rows } = await runSimWorldPackInProcess({
      world: 'guardian',
      only: 'WORKTREE-REAP',
      runDir,
      seed: 1,
      engine: 'both',
      packRoot: SIM_WORLD_PACK_ROOT,
      expectBaseFile: null,
      expectFile: join(SIM_WORLD_PACK_ROOT, 'expect/guardian/worktree-reap.json'),
    });
    expect(rows.map(r => [r.verdict, r.diffFirstLine])).toEqual([['pass', null], ['pass', null]]);
  } finally {
    rmSync(runDir, { recursive: true, force: true });
  }
}, 60_000);

test('maxPerRun bounds single sweep oldest-first and untracked dirty trees are preserved on dry-run', () => {
  const root = mkdtempSync(join(tmpdir(), 'wt-reap-max-'));
  try {
    const repo = join(root, 'repo');
    mkdirSync(repo, { recursive: true });
    const git = (cwd: string, args: string[]) => {
      const r = spawnSync('git', ['-C', cwd, ...args], {
        encoding: 'utf8',
        env: { ...process.env, GIT_AUTHOR_NAME: 'T', GIT_AUTHOR_EMAIL: 't@e', GIT_COMMITTER_NAME: 'T', GIT_COMMITTER_EMAIL: 't@e' },
      });
      if (r.status !== 0) throw new Error(r.stderr);
      return r.stdout.trim();
    };
    git(root, ['init', repo]);
    git(repo, ['checkout', '-b', 'main']);
    writeFileSync(join(repo, 'f.txt'), 'ok\n');
    git(repo, ['add', 'f.txt']);
    git(repo, ['commit', '-m', 'init']);
    const head = git(repo, ['rev-parse', 'HEAD']);
    git(repo, ['update-ref', 'refs/remotes/origin/main', head]);

    const t1 = join(root, 'wt-1');
    const t2 = join(root, 'wt-2');
    const tDirty = join(root, 'wt-dirty');
    git(repo, ['worktree', 'add', '-b', 'b1', t1, head]);
    git(repo, ['worktree', 'add', '-b', 'b2', t2, head]);
    git(repo, ['worktree', 'add', '-b', 'b3', tDirty, head]);
    writeFileSync(join(tDirty, 'untracked.txt'), 'keep me\n');

    const nowMs = Date.parse('2026-12-10T10:00:00Z');
    const age = (t: string, h: number) => {
      const s = (nowMs - h * 3_600_000) / 1000;
      utimesSync(t, s, s);
      const gd = /^gitdir: (.+)$/mu.exec(readFileSync(join(t, '.git'), 'utf8'))?.[1]?.trim();
      if (gd) for (const f of ['index', 'HEAD']) { try { utimesSync(join(gd, f), s, s); } catch { /* */ } }
    };
    age(tDirty, 14);
    age(t1, 12);
    age(t2, 8);

    const policy: WorktreeReclaimPolicy = { minAgeH: 3, maxPerRun: 1, keepPrefixes: [], countMax: 120 };
    const dry = reclaimWorktrees({
      repoGit: join(repo, '.git'), originMain: 'refs/remotes/origin/main',
      stateRoot: join(root, 'state'), policy, apply: false, nowMs, cwds: () => [],
    });
    expect(dry.removed).toEqual([`(dry) ${realpathSync(t1)}`]);
    expect(dry.kept['tracked changes']).toBe(1);
    expect(existsSync(t1)).toBe(true);
    expect(existsSync(t2)).toBe(true);
    expect(existsSync(tDirty)).toBe(true);
    expect(judgeWorktree({ path: t1, head, branch: 'b1', locked: false, mtimeMs: nowMs - 4 * 3_600_000, dirty: false, merged: true, inUse: false }, nowMs, policy)).toEqual({ reclaim: true });
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}, 30_000);
