import { existsSync, mkdirSync, readFileSync, utimesSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { loadGitLockPolicy, reapGitLocks, reaperAuditPath } from '../../../kit/reap/index.js';
import type { SimWorldScenario } from '../types.js';

const clock = Date.parse('2026-12-14T12:23:00Z');
const old = new Date('2026-12-14T03:23:00Z');

function fixture(home: string, name: string) {
  const policy = loadGitLockPolicy();
  if (!policy) throw new Error('Missing Git lock policy');
  const stateRoot = join(home, name, 'state');
  const repo = join(home, name, 'repo with spaces.git');
  mkdirSync(join(repo, 'objects'), { recursive: true });
  mkdirSync(join(repo, 'refs'));
  writeFileSync(join(repo, 'HEAD'), 'ref: refs/heads/main\n');
  const file = join(repo, 'shallow.lock');
  writeFileSync(file, 'stale contents');
  utimesSync(file, old, old);
  return {
    file, repo, audit: reaperAuditPath(stateRoot),
    input: { stateRoot, home, host: 'host-a', by: 'GUARDIAN', apply: true, nowMs: clock, policy: { ...policy, roots: [repo] } },
  };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'GIT-STALE-LOCK-REAP',
    title: 'Guardian backs up and removes an ownerless nine-hour Git lock',
    async run(ctx) {
      const f = fixture(ctx.universeRoot, 'core');
      const result = reapGitLocks(f.input, () => [{ command: `git -C "${f.repo}-other" fetch` }]);
      const backup = result.removed[0]?.backupPath;
      ctx.recorder.event('git-lock-reap', { candidates: result.candidates.length, removed: result.removed.length });
      if (result.candidates.length !== 1 || result.removed.length !== 1 || result.errors.length || existsSync(f.file)
        || !backup || readFileSync(backup, 'utf8') !== 'stale contents') return { ok: false, diff: 'Expected one removal with an intact backup' };
      return { ok: true };
    },
  },
  {
    id: 'GIT-STALE-LOCK-REAP-EDGES',
    title: 'Active Git owners, recent locks, dry runs and failed backups preserve the lock',
    async run(ctx) {
      const f = fixture(ctx.universeRoot, 'edges');
      const active = reapGitLocks(f.input, () => [{ command: `git --git-dir="${f.repo}" fetch` }]);
      if (active.candidates.length || !existsSync(f.file)) return { ok: false, diff: 'Active Git lock was eligible' };
      utimesSync(f.file, new Date(clock), new Date(clock));
      const fresh = reapGitLocks(f.input, () => []);
      if (fresh.candidates.length || !existsSync(f.file)) return { ok: false, diff: 'Fresh Git lock was eligible' };
      utimesSync(f.file, old, old);
      const dry = reapGitLocks({ ...f.input, apply: false }, () => []);
      if (dry.candidates.length !== 1 || dry.removed.length || existsSync(f.audit) || !existsSync(f.file)) {
        return { ok: false, diff: 'Dry-run must list the lock without writing evidence or removing it' };
      }
      const evidence = join(f.input.stateRoot, 'res', 'reaper');
      mkdirSync(evidence, { recursive: true });
      writeFileSync(join(evidence, 'git-lock-backups'), 'block backup directory');
      const failed = reapGitLocks(f.input, () => []);
      if (failed.candidates.length !== 1 || failed.removed.length || failed.errors.length !== 1
        || existsSync(f.audit) || readFileSync(f.file, 'utf8') !== 'stale contents') {
        return { ok: false, diff: 'Failed backup must preserve the original and report an error' };
      }
      const linked = fixture(ctx.universeRoot, 'linked');
      const admin = join(linked.repo, 'worktrees', 'hand');
      const checkout = join(ctx.universeRoot, 'hand');
      mkdirSync(admin, { recursive: true });
      mkdirSync(checkout);
      writeFileSync(join(admin, 'gitdir'), join(checkout, '.git') + '\n');
      const index = join(admin, 'index.lock');
      writeFileSync(index, 'linked index');
      utimesSync(index, old, old);
      const owner = { command: 'git status', cwd: checkout };
      let snapshots = 0;
      const recheck = reapGitLocks(linked.input, () => snapshots++ === 0 ? [] : [owner]);
      if (recheck.removed.length || !existsSync(index) || !existsSync(linked.file) || recheck.errors.length !== 2) {
        return { ok: false, diff: 'An owner arriving in a linked worktree must prevent both removals' };
      }
      const idle = reapGitLocks(linked.input, () => []);
      if (idle.removed.length !== 2 || existsSync(index)) {
        return { ok: false, diff: 'An idle linked worktree index lock must be eligible' };
      }
      return { ok: true };
    },
  },
  {
    id: 'GIT-STALE-LOCK-REAP-EVENT',
    title: 'Guardian records one removal and one audit event across repeated reap ticks',
    async run(ctx) {
      const f = fixture(ctx.universeRoot, 'event');
      const result = reapGitLocks(f.input, () => []);
      const retry = reapGitLocks(f.input, () => []);
      const rows = readFileSync(f.audit, 'utf8').trim().split('\n').map(line => JSON.parse(line));
      ctx.recorder.event('git-lock-reap-audit', { count: rows.length, kind: rows[0]?.kind });
      const row = rows[0];
      if (result.removed.length !== 1 || retry.candidates.length || rows.length !== 1 || row.kind !== 'git-stale-lock'
        || row.host !== 'host-a' || row.by !== 'GUARDIAN' || row.file !== f.file || row.ageMs !== 32_400_000
        || row.backupPath !== result.removed[0]?.backupPath) return { ok: false, diff: 'Expected exactly one complete audit row' };
      return { ok: true };
    },
  },
];
