import { existsSync, mkdirSync, readFileSync, utimesSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { GUARDIAN_DEMOTERS, GUARDIAN_ID, GUARDIAN_SEAT, GUARDIAN_SUPERVISOR, runGuardian } from '../../../guardian-agent/body.js';
import { fileMemory } from '../../../judge-butler/memory.js';
import { loadGitLockPolicy, reapGitLocks } from '../../../kit/reap/index.js';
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
    file, repo, audit: join(stateRoot, 'res', 'reaper', 'audit.jsonl'),
    input: { stateRoot, home, host: 'host-a', by: 'GUARDIAN', apply: true, nowMs: clock, policy: { ...policy, roots: [repo] } },
  };
}

function sanitize(f: ReturnType<typeof fixture>, processes: NonNullable<Parameters<typeof reapGitLocks>[1]>) {
  const report = runGuardian({
    now: new Date(clock), probes: [], procs: new Map([['host-a', []]]), registry: new Map(), ready: null, hands: null,
  }, {
    memory: fileMemory(f.input.stateRoot, { agent: GUARDIAN_ID, supervisor: GUARDIAN_SUPERVISOR, demoters: GUARDIAN_DEMOTERS }),
    reapGitLocks: host => reapGitLocks({ ...f.input, host, by: GUARDIAN_SEAT }, processes),
    kill: () => { throw new Error('Unexpected process kill'); },
    writeRoute: () => {}, post: () => null, audit: () => {},
  }, new Set(['sanitize']));
  const result = report.gitLocks?.['host-a'];
  if (!result) throw new Error('Guardian skipped Git lock sanitization on host-a');
  return result;
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'GIT-STALE-LOCK-REAP',
    title: 'Guardian backs up and removes an ownerless nine-hour Git lock',
    async run(ctx) {
      const f = fixture(ctx.universeRoot, 'core');
      const result = sanitize(f, () => [{ command: `git -C "${f.repo}-other" fetch` }]);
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
      const active = sanitize(f, () => [{ command: `git --git-dir="${f.repo}" fetch` }]);
      if (active.candidates.length || !existsSync(f.file)) return { ok: false, diff: 'Active Git lock was eligible' };
      utimesSync(f.file, new Date(clock), new Date(clock));
      const fresh = sanitize(f, () => []);
      if (fresh.candidates.length || !existsSync(f.file)) return { ok: false, diff: 'Fresh Git lock was eligible' };
      utimesSync(f.file, old, old);
      const dry = reapGitLocks({ ...f.input, apply: false }, () => []);
      if (dry.candidates.length !== 1 || dry.removed.length || existsSync(f.audit) || !existsSync(f.file)) {
        return { ok: false, diff: 'Dry-run must list the lock without writing evidence or removing it' };
      }
      const evidence = join(f.input.stateRoot, 'res', 'reaper');
      mkdirSync(evidence, { recursive: true });
      writeFileSync(join(evidence, 'git-lock-backups'), 'block backup directory');
      const failed = sanitize(f, () => []);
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
      const recheck = sanitize(linked, () => snapshots++ === 0 ? [] : [owner]);
      if (recheck.removed.length || !existsSync(index) || !existsSync(linked.file) || recheck.errors.length !== 2) {
        return { ok: false, diff: 'An owner arriving in a linked worktree must prevent both removals' };
      }
      const idle = sanitize(linked, () => []);
      const rows = readFileSync(linked.audit, 'utf8').trim().split('\n').map(line => JSON.parse(line));
      if (idle.removed.length !== 2 || existsSync(index) || existsSync(linked.file) || rows.length !== 2
        || !rows.some(row => row.file === index && readFileSync(row.backupPath, 'utf8') === 'linked index')
        || !rows.some(row => row.file === linked.file && readFileSync(row.backupPath, 'utf8') === 'stale contents')) {
        return { ok: false, diff: 'Expected a separate audit row and backup for each removed lock' };
      }
      return { ok: true };
    },
  },
  {
    id: 'GIT-STALE-LOCK-REAP-EVENT',
    title: 'Guardian records one removal and one audit event across repeated reap ticks',
    async run(ctx) {
      const f = fixture(ctx.universeRoot, 'event');
      const result = sanitize(f, () => []);
      const retry = sanitize(f, () => []);
      const rows = readFileSync(f.audit, 'utf8').trim().split('\n').map(line => JSON.parse(line));
      ctx.recorder.event('git-lock-reap-audit', { count: rows.length, kind: rows[0]?.kind });
      const row = rows[0];
      if (result.removed.length !== 1 || existsSync(f.file) || result.errors.length || retry.errors.length || retry.candidates.length || rows.length !== 1 || row.kind !== 'git-stale-lock'
        || row.host !== 'host-a' || row.by !== 'GUARDIAN' || row.file !== f.file || row.ageMs !== 32_400_000
        || row.backupPath !== result.removed[0]?.backupPath) return { ok: false, diff: 'Expected exactly one complete audit row' };
      return { ok: true };
    },
  },
];
