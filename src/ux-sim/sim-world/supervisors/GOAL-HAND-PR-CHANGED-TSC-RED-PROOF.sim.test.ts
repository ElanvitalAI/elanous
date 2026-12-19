import { expect, test } from 'bun:test';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { missionLaunchScript } from '../../../kit/fleet-conductor/graph-nodes.js';
import { pushFeedback } from '../../../worker/capsule-pre-push.js';
import { continueChildHarness } from '../../../worker/child-harness-continue.js';

import { createChildHarnessFleetDriver, realChildHarnessHost } from '../../../worker/fleet-child-harness.js';
import { loadWorkerFleetPolicy } from '../../../worker/fleet.js';

test('HAND-PR-CHANGED-TSC-RED: real mission launch, changed-tsc, refused push, same-session repair and restart', async () => {
  const root = mkdtempSync(join(tmpdir(), 'hand-tsc-'));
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
    for (const dir of ['scripts', 'node_modules']) symlinkSync(resolve(import.meta.dir, '../../../..', dir), join(cwd, dir));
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
    expect(first.status).not.toBe(0);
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

test('parent salvage after child exit refuses RED, carries both guides and stops at the turn budget', async () => {
  const root = mkdtempSync(join(tmpdir(), 'hand-salvage-'));
  const repo = join(root, 'repo');
  const remote = join(root, 'origin.git');
  mkdirSync(join(repo, 'scripts'), { recursive: true });
  const git = (...args: string[]) => realChildHarnessHost.git(repo, args).trim();
  try {
    git('init', '-q', '-b', 'main');
    git('init', '-q', '--bare', remote);
    git('remote', 'add', 'origin', remote);
    // Inject a persistent compiler refusal at the CLI boundary to exercise exhaustion independently of compiler speed.
    writeFileSync(join(repo, 'scripts/ci-typecheck-changed.ts'), `
      console.error("GRAPH-ADOPTION-REFS POLICY-CONSTANTS");
      console.error("src/case.ts(1,1): error TS2322: not assignable");
      process.exit(1);
    `);
    git('add', '.');
    git('-c', 'user.name=test', '-c', 'user.email=test@example.invalid', 'commit', '-qm', 'base');
    git('push', '-q', 'origin', 'main');
    const prompts: string[] = [];
    let opened = false;
    const driver = createChildHarnessFleetDriver({
      ...realChildHarnessHost,
      start(argv, cwd, env) {
        prompts.push(argv.join(' '));
        writeFileSync(join(cwd, 'case.ts'), 'const x: number = "bad";');
        return realChildHarnessHost.start(['sh', '-c', 'echo "CHILD_HARNESS_END done staged"'], cwd, env);
      },
      openDraftPr() { opened = true; return 'https://example.invalid/pull/1'; },
    }, { afterDone: null, rulesGatePolicy: null });
    const policy = loadWorkerFleetPolicy().drivers['child-harness']!;
    const child = await driver.spawn({ goal: 'repair', owner: 'sim', budget: JSON.stringify({ turns: 2 }), params: { repo, runtime: 'eln' } }, policy, () => {});
    await driver.cleanup!(child.ref, policy);
    expect(prompts).toHaveLength(2);
    expect(prompts[1]).toContain('TS2322');
    expect(prompts[1]).toContain('replacement graph');
    expect(prompts[1]).toContain('clamp on read');
    expect(driver.end(child.ref)?.state).toBe('blocked');
    expect(opened).toBe(false);
    expect(git('--git-dir', remote, 'for-each-ref', '--format=%(refname)', 'refs/heads')).toBe('refs/heads/main');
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
