import { expect, test } from 'bun:test';
import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { missionLaunchScript } from '../../../kit/fleet-conductor/graph-nodes.js';
import { pushFeedback } from '../../../worker/capsule-pre-push.js';
import { continueChildHarness } from '../../../worker/child-harness-continue.js';

import { createChildHarnessFleetDriver, realChildHarnessHost } from '../../../worker/fleet-child-harness.js';
import { loadWorkerFleetPolicy } from '../../../worker/fleet.js';

test('HAND-PR-CHANGED-TSC-RED: real mission launch, changed-tsc, refused push, same-session repair and restart', async () => {
  // A capsule-scoped TMPDIR inherits types-elsewhere from its parent checkout and would skip the compiler.
  const root = mkdtempSync(join(process.platform === 'win32' ? tmpdir() : '/tmp', 'hand-tsc-'));
  const cwd = join(root, 'tree');
  const remote = join(root, 'remote.git');
  // This one-file compiler fixture needs no fleet RAM reservation. Both real gate passes still run.
  const env = { ...process.env, ELANOUS_TSC_SLOTS: '0', ELANOUS_TSC_BASE_CACHE_DIR: join(root, 'base') };
  const git = (...args: string[]) => execFileSync('git', args, { cwd, encoding: 'utf8', env }).trim();
  const write = (path: string, contents: string) => writeFileSync(join(cwd, path), contents);
  const commit = (text: string) => {
    write('src/change.ts', text);
    git('add', '.');
    git('-c', 'user.name=test', '-c', 'user.email=test@example.invalid', 'commit', '-qm', 'change');
    return git('rev-parse', 'HEAD');
  };
  try {
    mkdirSync(join(cwd, 'src'), { recursive: true });
    git('init', '-q', '-b', 'main');
    git('init', '-q', '--bare', remote);
    git('remote', 'add', 'origin', remote);
    write('.gitignore', 'node_modules\nscripts\n');
    // The tiny compiler fixture is not a complete checkout with the push ratchets and their policies.
    mkdirSync(join(cwd, 'scripts'));
    symlinkSync(resolve(import.meta.dir, '../../../../scripts/ci-typecheck-changed.ts'), join(cwd, 'scripts/ci-typecheck-changed.ts'));
    symlinkSync(resolve(import.meta.dir, '../../../../node_modules'), join(cwd, 'node_modules'));
    for (const name of ['tsconfig', 'tsconfig.gate', 'tsconfig.pwa-env']) {
      write(name + '.json', JSON.stringify({ compilerOptions: { types: [], skipLibCheck: true }, include: ['src/**/*.ts'] }));
    }
    const base = commit('const x: number = 1;');
    git('push', '-q', 'origin', 'main', 'HEAD:refs/heads/repair');
    const launch = missionLaunchScript({ pathEnv: 'true', work: JSON.stringify(root), checkout: 'cd "$w/tree" || exit 1',
      command: 'echo {} > "$w/receipt.tmp"' });
    execFileSync('sh', ['-c', launch], { cwd, env });
    const red = commit('const x: number = "broken";');
    const push = () => spawnSync('git', ['push', '-q', 'origin', 'HEAD:refs/heads/repair'], { cwd, env, encoding: 'utf8' });
    const first = push();
    expect(first.status, `push stdout: ${first.stdout}\npush stderr: ${first.stderr}`).not.toBe(0);
    expect(first.stderr).toContain('TS2322');
    expect(git('--git-dir', remote, 'rev-parse', 'repair')).toBe(base);
    const dir = git('config', 'core.hooksPath');
    expect(JSON.parse(readFileSync(join(dir, 'events.jsonl'), 'utf8'))).toMatchObject({ kind: 'pre-push-tsc-red', head: red });
    const result = await continueChildHarness({
      goal: 'repair', policy: { argv: ['agent', '{goal}'], continueCap: 1 },
      repairFeedback: () => pushFeedback(dir),
      run: async argv => {
        if (argv.includes('--session')) {
          expect(argv.join(' ')).toContain('TS2322');
          const green = commit('const x: number = 2;');
          const second = push();
          expect(second.stderr).toBe('');
          expect(second.status).toBe(0);
          expect(git('--git-dir', remote, 'rev-parse', 'repair')).toBe(green);
        }
        return { exitCode: 0, out: JSON.stringify({ sessionId: 'session', reply: 'CHILD_HARNESS_END done' }) };
      },
    });
    expect(result).toMatchObject({ state: 'done', turns: 2 });
    expect(pushFeedback(dir)).toBeNull();
  } finally { rmSync(root, { recursive: true, force: true }); }
}, 120_000);

test('parent salvages unfinished work as a draft when the child loses its session', async () => {
  const root = mkdtempSync(join(tmpdir(), 'hand-salvage-'));
  const repo = join(root, 'repo');
  const remote = join(root, 'origin.git');
  const checkerRan = join(root, 'checker-ran');
  mkdirSync(join(repo, 'scripts'), { recursive: true });
  const git = (...args: string[]) => realChildHarnessHost.git(repo, args).trim();
  try {
    git('init', '-q', '-b', 'main');
    git('init', '-q', '--bare', remote);
    git('remote', 'add', 'origin', remote);
    // Unfinished work is saved without running this failing checker on the worker.
    writeFileSync(join(repo, 'scripts/ci-typecheck-changed.ts'), `
      require('node:fs').writeFileSync(${JSON.stringify(checkerRan)}, 'ran');
      console.error("GRAPH-ADOPTION-REFS POLICY-CONSTANTS");
      console.error("src/case.ts(1,1): error TS2322: not assignable");
      process.exit(1);
    `);
    git('add', '.');
    git('-c', 'user.name=test', '-c', 'user.email=test@example.invalid', 'commit', '-qm', 'base');
    git('push', '-q', 'origin', 'main');
    const prompts: string[] = [];
    const opened: Array<{ head: string; draft?: boolean }> = [];
    const driver = createChildHarnessFleetDriver({
      ...realChildHarnessHost,
      start(argv, cwd, env) {
        prompts.push(argv.join(' '));
        writeFileSync(join(cwd, 'case.ts'), 'const x: number = "bad";');
        return realChildHarnessHost.start(['sh', '-c', 'echo "CHILD_HARNESS_END done staged"'], cwd, env);
      },
      openDraftPr(_cwd, pr) { opened.push(pr); return 'https://example.invalid/pull/1'; },
    }, { afterDone: null, rulesGatePolicy: null, env: {} });
    const policy = loadWorkerFleetPolicy().drivers['child-harness']!;
    const child = await driver.spawn({ goal: 'repair', owner: 'sim', budget: JSON.stringify({ turns: 2 }), params: { repo, runtime: 'eln' } }, policy, () => {});
    await driver.cleanup!(child.ref, policy);
    expect(prompts).toHaveLength(1);
    expect(driver.end(child.ref)).toMatchObject({ state: 'budget', turns: 1, sessionId: null });
    expect(driver.end(child.ref)?.reason).toContain('session lost — no session id to continue');
    expect(opened).toHaveLength(1);
    expect(opened[0]!.draft).toBe(true);
    expect(opened[0]!.head).toMatch(/^capsule\//);
    expect(git('--git-dir', remote, 'show', `${opened[0]!.head}:case.ts`)).toBe('const x: number = "bad";');
    expect(git('--git-dir', remote, 'rev-parse', 'main')).not.toBe(git('--git-dir', remote, 'rev-parse', opened[0]!.head));
    expect(existsSync(checkerRan)).toBe(false);
  } finally { rmSync(root, { recursive: true, force: true }); }
}, 120_000);

test('pre-push hook skips ci-typecheck-changed when head is already on or behind origin/main (base === head)', () => {
  const root = mkdtempSync(join(tmpdir(), 'hand-tsc-base-'));
  const cwd = join(root, 'tree');
  const remote = join(root, 'remote.git');
  const env = { ...process.env, ELANOUS_TSC_SLOTS: '0', ELANOUS_TSC_BASE_CACHE_DIR: join(root, 'base') };
  const git = (...args: string[]) => execFileSync('git', args, { cwd, encoding: 'utf8', env }).trim();
  try {
    mkdirSync(join(cwd, 'src'), { recursive: true });
    git('init', '-q', '-b', 'main');
    git('init', '-q', '--bare', remote);
    git('remote', 'add', 'origin', remote);
    writeFileSync(join(cwd, '.gitignore'), 'node_modules\nscripts\n');
    for (const dir of ['scripts', 'node_modules']) symlinkSync(resolve(import.meta.dir, '../../../..', dir), join(cwd, dir));
    writeFileSync(join(cwd, 'src/ok.ts'), 'export const ok = 1;\n');
    git('add', '.');
    git('-c', 'user.name=test', '-c', 'user.email=test@example.invalid', 'commit', '-qm', 'base');
    git('push', '-q', 'origin', 'main');
    const launch = missionLaunchScript({ pathEnv: 'true', work: JSON.stringify(root), checkout: 'cd "$w/tree" || exit 1',
      command: 'echo {} > "$w/receipt.tmp"' });
    execFileSync('sh', ['-c', launch], { cwd, env });
    const push = spawnSync('git', ['push', '-q', 'origin', 'HEAD:refs/heads/noop'], { cwd, env, encoding: 'utf8' });
    expect(push.status).toBe(0);
    expect(push.stderr).toBe('');
    expect(git('--git-dir', remote, 'rev-parse', 'noop')).toBe(git('rev-parse', 'HEAD'));
  } finally { rmSync(root, { recursive: true, force: true }); }
}, 120_000);

test('a type check that never answers does not hold the push: it goes on unmeasured and leaves no process behind', async () => {
  const root = mkdtempSync(join(tmpdir(), 'hand-tsc-stuck-'));
  const cwd = join(root, 'tree'), remote = join(root, 'remote.git'), pidFile = join(root, 'stuck-pid');
  const git = (...args: string[]) => execFileSync('git', args, { cwd, encoding: 'utf8' }).trim();
  const commit = (text: string) => {
    writeFileSync(join(cwd, 'src/change.ts'), text);
    git('add', '.');
    git('-c', 'user.name=test', '-c', 'user.email=test@example.invalid', 'commit', '-qm', 'change');
  };
  try {
    mkdirSync(join(cwd, 'src'), { recursive: true }); mkdirSync(join(cwd, 'scripts'));
    git('init', '-q', '-b', 'main');
    git('init', '-q', '--bare', remote);
    git('remote', 'add', 'origin', remote);
    // The check of 12-23: a child of the checker that keeps running. Both ignore SIGTERM, and the child holds the checker's output open.
    writeFileSync(join(cwd, 'scripts/ci-typecheck-changed.ts'), `
      process.on('SIGTERM', () => {});
      const child = Bun.spawn(['sh', '-c', 'trap "" TERM; while :; do sleep 1; done'], { stdout: 'inherit', stderr: 'inherit' });
      await Bun.write(${JSON.stringify(pidFile)}, String(child.pid));
      await child.exited;
    `);
    commit('export const x = 1;');
    git('push', '-q', 'origin', 'main');
    const launch = missionLaunchScript({ pathEnv: 'true', work: JSON.stringify(root), checkout: 'cd "$w/tree" || exit 1',
      command: 'echo {} > "$w/receipt.tmp"' });
    execFileSync('sh', ['-c', launch], { cwd });
    const dir = git('config', 'core.hooksPath'), settings = JSON.parse(readFileSync(join(dir, 'settings.json'), 'utf8'));
    expect(settings.pushTypecheckTimeoutS).toBeGreaterThan(0);
    writeFileSync(join(dir, 'settings.json'), JSON.stringify({ ...settings, pushTypecheckTimeoutS: 3 }));
    commit('export const x = 2;');
    const push = spawnSync('git', ['push', '-q', 'origin', 'HEAD:refs/heads/stuck'], { cwd, encoding: 'utf8' });
    expect(push.stderr).toContain('pre-push-tsc-unmeasured');
    expect(push.status).toBe(0);
    expect(git('--git-dir', remote, 'rev-parse', 'stuck')).toBe(git('rev-parse', 'HEAD'));
    expect(readFileSync(join(dir, 'typecheck-unmeasured'), 'utf8')).toContain(git('rev-parse', 'HEAD'));
    expect(existsSync(join(dir, 'typecheck-passed'))).toBe(false);
    const stuck = readFileSync(pidFile, 'utf8');
    const alive = () => spawnSync('kill', ['-0', stuck]).status === 0;
    for (let i = 0; i < 50 && alive(); i++) await Bun.sleep(100);
    expect(alive()).toBe(false);
  } finally {
    // A red run leaves nothing behind either: the checker ends with its child.
    if (existsSync(pidFile)) spawnSync('kill', ['-9', readFileSync(pidFile, 'utf8')]);
    rmSync(root, { recursive: true, force: true });
  }
}, 60_000);
