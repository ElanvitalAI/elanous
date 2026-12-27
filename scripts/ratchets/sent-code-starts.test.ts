// SENT-CODE-STARTS: some of our TypeScript runs on another machine as one text (stdin, or one file written there). A relative
// import cannot be found from there. On 12-22 (#52190) one such import was added to kit/reap, and the lock clean-up then started
// on no server at all. So each sent program is started here in its sent form: from an empty folder, with an empty home.
import { afterAll, expect, test } from 'bun:test';
import { spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { Database } from 'bun:sqlite';
import { gitHygieneProgram, loadGitHygienePolicy } from '../../src/kit/git-ref-hygiene/index.js';
import { gitLockProgram, loadGitLockPolicy } from '../../src/kit/reap/index.js';
import { capsulePushSetup } from '../../src/worker/capsule-pre-push.js';

const repo = resolve(import.meta.dir, '../..');
const root = mkdtempSync(join(tmpdir(), 'sent-code-'));
afterAll(() => rmSync(root, { recursive: true, force: true }));
const startMs = loadGitHygienePolicy().transport.host_timeout_ms; // the time a real server gets

function house(name: string) {
  const home = join(root, name), cwd = join(home, 'empty');
  mkdirSync(cwd, { recursive: true });
  const env = { PATH: process.env.PATH ?? '', HOME: home, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1' };
  const run = (file: string, args: string[], input = '', at = cwd) => spawnSync(file, args, { cwd: at, env, input, encoding: 'utf8', timeout: startMs });
  return { home, cwd, run };
}

/** Every module that sends or writes out one of our .ts files as text. A new one must be added, with its start below. */
const SENDERS = ['scripts/members/signup-digest.ts', 'src/kit/git-ref-hygiene/index.ts', 'src/kit/reap/index.ts', 'src/worker/capsule-pre-push.ts'];
/** They read a .ts file as text and never run it elsewhere. */
const READERS: Record<string, string> = {
  'scripts/check-native-tool-wiring.ts': 'reads names out of the text',
  'scripts/goal-lint-ab.ts': 'reads names out of the text',
  'scripts/open-core-boundary.ts': 'reads names out of the text',
  'scripts/tech1-public-measure.ts': 'reads names out of the text',
  'scripts/measure-els-typing.ts': 'hash of itself',
  'scripts/op-behavior-live.ts': 'hashes for its receipt',
  'scripts/op-ownership-three-live.ts': 'hashes for its receipt',
  'scripts/put-screen-words.ts': 'reads and edits words in the text',
  'src/task-orchestrator/generator-prompt.ts': 'text for a prompt',
};

test('every module that sends our TypeScript is started here', () => {
  const found = spawnSync('git', ['grep', '-lE', String.raw`readFileSync\((import\.meta\.path|.*\.ts'\)?(, import\.meta\.url\))?(, 'utf8')?\))|bun run - |'bun run -'`,
    '--', 'src', 'scripts', ':!*.test.ts', ':!src/ux-sim', ':!*.md'], { cwd: repo, encoding: 'utf8' });
  const files = found.stdout.trim().split('\n').filter(file => !(file in READERS)).sort();
  // the collector names the command in its own head comment
  expect(files.filter(file => file !== 'scripts/members/signup-digest-collect.ts')).toEqual(SENDERS);
});

test('the lock clean-up starts, lists an old lock, and removes it only when asked', () => {
  const { home, run } = house('locks'), policy = loadGitLockPolicy()!;
  const git = join(home, policy.roots[0]!), lock = join(git, 'index.lock');
  for (const dir of ['objects', 'refs']) mkdirSync(join(git, dir), { recursive: true });
  writeFileSync(join(git, 'HEAD'), 'ref: refs/heads/main\n'); writeFileSync(lock, '');
  const old = new Date(Date.now() - (policy.staleMin + 1) * 60_000); utimesSync(lock, old, old);
  // This house has its own process table. The clean-up refuses when a git it cannot place is running, and on a check server
  // other checks always run one (12-24: red on four servers, for pull requests that touched nothing here).
  const bin = join(home, 'bin'), ps = join(bin, 'ps'); mkdirSync(bin);
  writeFileSync(ps, '#!/bin/sh\necho "1 0 1 01:00 0.0 init"\n'); chmodSync(ps, 0o755);
  const go = (apply: boolean) => {
    const r = run('/usr/bin/env', [`PATH=${bin}:${process.env.PATH ?? ''}`, process.execPath, 'run', '-'], gitLockProgram({ host: 'worker', by: 'test', apply, policy }, '.elanous'));
    expect(r.stderr).toBe('');
    return JSON.parse(r.stdout) as { candidates: unknown[]; removed: { backupPath: string }[]; errors: unknown[] };
  };
  expect(go(false)).toMatchObject({ candidates: [{ kind: 'git-stale-lock' }], removed: [], errors: [] });
  expect(existsSync(lock)).toBe(true);
  const done = go(true);
  expect(done.errors).toEqual([]);
  expect(existsSync(lock)).toBe(false);
  expect(existsSync(done.removed[0]!.backupPath)).toBe(true);
}, startMs * 2);

test('the lock clean-up, as sent, leaves the lock of a repository a git process works in', () => {
  const { home, run } = house('locks-in-use'), policy = loadGitLockPolicy()!;
  const git = join(home, policy.roots[0]!), lock = join(git, 'index.lock'), bin = join(home, 'bin'), link = join(home, 'by-link');
  for (const dir of [join(git, 'objects'), join(git, 'refs'), bin, join(home, 'other')]) mkdirSync(dir, { recursive: true });
  writeFileSync(join(git, 'HEAD'), 'ref: refs/heads/main\n'); writeFileSync(lock, '');
  const old = new Date(Date.now() - (policy.staleMin + 1) * 60_000); utimesSync(lock, old, old);
  symlinkSync(git, link);
  const tool = (name: string, text: string) => { writeFileSync(join(bin, name), `#!/bin/sh\ncat <<'END'\n${text}\nEND\n`); chmodSync(join(bin, name), 0o755); };
  const go = (command: string, cwd: string) => {
    tool('ps', `4242 1 4242 01:00 0.0 ${command}`); tool('lsof', `p4242\nn${cwd}`);
    const r = run('env', [`PATH=${bin}:${process.env.PATH ?? ''}`, process.execPath, 'run', '-'], gitLockProgram({ host: 'worker', by: 'test', apply: true, policy }, '.elanous'));
    expect(r.stderr).toBe('');
    return JSON.parse(r.stdout) as { candidates: unknown[]; removed: unknown[]; errors: unknown[] };
  };
  const other = join(home, 'other'), kept = { candidates: [], removed: [], errors: [] };
  expect(go('git gc', git)).toEqual(kept);              // it stands in the repository
  expect(go(`git -C ${link} gc`, other)).toEqual(kept); // it names the repository by a link
  expect(existsSync(lock)).toBe(true);
  expect(go(`git -C ${other} gc`, other)).toMatchObject({ removed: [{ kind: 'git-stale-lock' }], errors: [] }); // it works elsewhere
  expect(existsSync(lock)).toBe(false);
}, startMs * 3);

test('the ref clean-up starts', () => {
  const r = house('refs').run(process.execPath, ['run', '-'], gitHygieneProgram(loadGitHygienePolicy(), Date.now(), {}));
  expect(r.stderr).toBe('');
  expect(Array.isArray(JSON.parse(r.stdout))).toBe(true);
}, startMs);

test('the sign-up collector starts', () => {
  const { home, run } = house('signup'), db = join(home, 'members.sqlite');
  new Database(db, { create: true }).close();
  const r = run(process.execPath, ['run', '-', 'collect', '--since', '2026-01-01T00:00:00Z', '--until', '2026-01-02T00:00:00Z', '--db', db],
    readFileSync(join(repo, 'scripts/members/signup-digest-collect.ts'), 'utf8'));
  // it reads the ledger and stops at the missing table: every import was found
  expect(r.stderr).toContain('no such table');
  expect(r.stderr).not.toContain('Cannot find module');
}, startMs);

test('the push guard starts from the folder it is written to', () => {
  const { cwd, run } = house('push');
  expect(run('git', ['init', '-q']).status).toBe(0);
  const set = run('sh', ['-c', `${capsulePushSetup()}\nprintf %s "$dir"`]);
  expect(set.stderr).toBe('');
  expect(existsSync(join(set.stdout, 'check.ts'))).toBe(true);
  const r = run(process.execPath, [join(set.stdout, 'check.ts'), 'origin', cwd], '');
  expect(`${r.stdout}${r.stderr}`).not.toContain('Cannot find module');
}, startMs);
