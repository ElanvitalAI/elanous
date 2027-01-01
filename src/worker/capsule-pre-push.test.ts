import { expect, test } from 'bun:test';
import { execFileSync, spawn, spawnSync } from 'node:child_process';
import { chmodSync, copyFileSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { bundledGitPolicy } from '../platform/default-shell.js';
import { capsulePushSetup, installCapsulePush, pushFeedback, runCapsulePushSetup } from './capsule-pre-push.js';
import { launchEnv } from '../agent-mission/launch-env.js';
import { OpsValueStore } from '../kit/ops-values/store.js';
import { resetOpsValuesMemo } from '../kit/ops-values/reader.js';
import { pathToFileURL } from 'node:url';

test('server body installs hook with carried configured limits and refuses headquarters values', () => {
  const root = mkdtempSync(join(tmpdir(), 'capsule-carried-'));
  try {
    const hq = join(root, 'hq'), host = join(root, 'host');
    mkdirSync(host);
    const store = OpsValueStore.open(hq)!;
    try {
      store.set('fleet-conductor.yaml#foreign_pr.file_cap', 73, 'TC', 'test', null, new Date().toISOString());
      store.set('fleet-conductor.yaml#foreign_pr.extra_files', 7, 'TC', 'test', null, new Date().toISOString());
    } finally { store.close(); }
    resetOpsValuesMemo();
    const sent = launchEnv(hq);
    execFileSync('git', ['init', '-q', host]);
    const mod = pathToFileURL(join(process.cwd(), 'src/worker/capsule-pre-push.ts')).href;
    const reader = pathToFileURL(join(process.cwd(), 'src/kit/ops-values/reader.ts')).href;
    const code = `import { installCapsulePush } from ${JSON.stringify(mod)}; import { opsNumber } from ${JSON.stringify(reader)}; import { readFileSync } from 'node:fs'; import { join } from 'node:path'; const dir = installCapsulePush(${JSON.stringify(host)}); let refused = false; try { opsNumber('fleet-conductor.yaml#repair.facts_kept_max'); } catch(e) { refused = String(e).includes('headquarters-only'); } console.log(JSON.stringify({settings: JSON.parse(readFileSync(join(dir, 'settings.json'), 'utf8')), refused}));`;
    const body = spawnSync(process.execPath, ['-e', code], { cwd: process.cwd(), encoding: 'utf8', env: { PATH: process.env.PATH, HOME: root, ELANOUS_STATE_DIR: host, ELANOUS_STATE_DIR_SOURCE: 'explicit', ELANOUS_HARNESS_ENTRANCE: 'fleet-child-harness', ...sent } });
    expect(body.stderr).toBe('');
    expect(body.status).toBe(0);
    const result = JSON.parse(body.stdout);
    expect(result.settings.fileCap).toBe(73);
    expect(result.settings.extraFiles).toBe(7);
    expect(result.refused).toBe(true);
  } finally { resetOpsValuesMemo(); rmSync(root, { recursive: true, force: true }); }
});

function reviewHookFixture(root: string, assertion = "expect(['.rules/reviews/fragment.md: .rules/30-harness/testing-gates.md']).toEqual([])") {
  const repo = join(root, 'repo'); mkdirSync(join(repo, 'scripts/ratchets'), { recursive: true });
  const env = { ...process.env, GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: '/dev/null', GIT_AUTHOR_NAME: 'Test', GIT_AUTHOR_EMAIL: 'test@example.invalid', GIT_COMMITTER_NAME: 'Test', GIT_COMMITTER_EMAIL: 'test@example.invalid' };
  const git = (...args: string[]) => execFileSync('git', args, { cwd: repo, env, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
  git('init', '-q');
  mkdirSync(join(repo, 'src/kit/gate-desk'), { recursive: true });
  for (const path of ['scripts/ci-isolation-hardcode-gate.ts', 'scripts/isolation-hardcode-baseline.txt', 'src/kit/gate-desk/failure-compare.ts']) copyFileSync(join(process.cwd(), path), join(repo, path));
  const testFile = join(repo, 'scripts/ratchets/always-ratchets.test.ts');
  writeFileSync(testFile, "import { test, expect } from 'bun:test'; test('source review', () => expect([]).toEqual([]));\n");
  mkdirSync(join(repo, 'test')); copyFileSync(testFile, join(repo, 'test/rules-contract.test.ts'));
  git('add', '.'); const base = git('commit-tree', git('write-tree'), '-m', 'base');
  git('update-ref', 'refs/remotes/origin/main', base);
  writeFileSync(testFile, `import { test, expect } from 'bun:test';\ntest('passing noise', () => expect(true).toBe(true));\ntest('source review missing', () => ${assertion});\n`);
  copyFileSync(testFile, join(repo, 'test/rules-contract.test.ts'));
  git('add', '.'); const head = git('commit-tree', git('write-tree'), '-p', base, '-m', 'head');
  git('update-ref', 'refs/heads/main', head); git('symbolic-ref', 'HEAD', 'refs/heads/main'); git('reset', '--mixed', '-q', head);
  writeFileSync(join(repo, '.git/info/exclude'), 'node_modules\n');
  symlinkSync(join(process.cwd(), 'node_modules'), join(repo, 'node_modules'), 'dir');
  const dir = installCapsulePush(repo)!;
  const input = `HEAD ${head} refs/heads/ship ${'0'.repeat(40)}\n`;
  const run = (extraEnv: Record<string, string> = {}) => spawnSync(process.execPath, [join(dir, 'check.ts'), 'origin', ''], { cwd: repo, env: { ...env, ...extraEnv }, encoding: 'utf8', input });
  const runAsync = () => new Promise<number | null>((resolve, reject) => {
    const child = spawn(process.execPath, [join(dir, 'check.ts'), 'origin', ''], { cwd: repo, env, stdio: ['pipe', 'ignore', 'ignore'] });
    child.on('error', reject); child.on('close', resolve); child.stdin.end(input);
  });
  return { run, runAsync, dir };
}

test('failed source-review assertion preserves received review and rule paths in refusal and persisted feedback', () => {
  const root = mkdtempSync(join(tmpdir(), 'review-hook-'));
  try {
    const { run, dir } = reviewHookFixture(root);
    const result = run();
    expect(result.status).toBe(1);
    const feedback = JSON.parse(readFileSync(join(dir, 'feedback'), 'utf8')).message as string;
    for (const output of [result.stderr, feedback]) {
      expect(output).toContain('source review missing');
      expect(output).toContain('- []');
      expect(output).toContain('+ [');
      expect(output).toContain('.rules/reviews/fragment.md');
      expect(output).toContain('.rules/30-harness/testing-gates.md');
      expect(output).not.toContain('passing noise');
    }
  } finally { rmSync(root, { recursive: true, force: true }); }
});

type Call = { file: string; args: string[]; opts: { input?: string; env?: Record<string, string> } };
const recorder = (calls: Call[]) => ((file: string, args: string[], opts: Call['opts']) => { calls.push({ file, args, opts }); return 'C:/hooks'; }) as unknown as typeof execFileSync;

test('ordinary failures remain actionable, repeat refusals persist, and diagnostics obey the configured cap', () => {
  const root = mkdtempSync(join(tmpdir(), 'ordinary-hook-'));
  try {
    const { run, dir } = reviewHookFixture(root, "(() => { throw new Error('ordinary failure'); })()");
    const first = run();
    expect(first.status).toBe(1);
    expect(first.stderr).toContain('error: ordinary failure');
    const settingsPath = join(dir, 'settings.json');
    const settings = JSON.parse(readFileSync(settingsPath, 'utf8'));
    settings.errors = 1; // source: graphs/policies/worker-fleet.yaml#drivers.child-harness.pre_push_tsc
    writeFileSync(settingsPath, JSON.stringify(settings));
    for (const attempt of [1, 2]) {
      const result = run();
      expect(result.status).toBe(1);
      const message = JSON.parse(readFileSync(join(dir, 'feedback'), 'utf8')).message as string;
      expect(message).toContain('(fail) source review missing');
      expect(message).not.toContain('passing noise');
      expect(message.split('\n')).toHaveLength(3);
      expect(readFileSync(join(dir, 'events.jsonl'), 'utf8').trim().split('\n')).toHaveLength(attempt + 1);
    }
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('concurrent refusals each leave an event and valid feedback', async () => {
  const root = mkdtempSync(join(tmpdir(), 'concurrent-hook-'));
  try {
    const { runAsync, dir } = reviewHookFixture(root);
    expect(await Promise.all([runAsync(), runAsync()])).toEqual([1, 1]);
    const events = readFileSync(join(dir, 'events.jsonl'), 'utf8').trim().split('\n').map(line => JSON.parse(line));
    expect(events).toHaveLength(2);
    expect(events.every(event => event.kind === 'harvest-autopsy')).toBe(true);
    expect(JSON.parse(readFileSync(join(dir, 'feedback'), 'utf8')).message).toContain('.rules/reviews/fragment.md');
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test.skipIf(process.platform === 'win32')('a cut during the test command permits a clean retry', () => {
  const root = mkdtempSync(join(tmpdir(), 'cut-hook-'));
  try {
    const { run, dir } = reviewHookFixture(root);
    const bin = join(root, 'bin'); mkdirSync(bin);
    const fakeBun = join(bin, 'bun'); writeFileSync(fakeBun, '#!/bin/sh\nkill -KILL "$PPID"\nexit 1\n'); chmodSync(fakeBun, 0o755);
    const cut = run({ PATH: `${bin}:${process.env.PATH}` });
    expect(cut.signal).toBe('SIGKILL');
    expect(existsSync(join(dir, 'feedback'))).toBe(false);
    expect(run().status).toBe(1);
    expect(readFileSync(join(dir, 'events.jsonl'), 'utf8').trim().split('\n')).toHaveLength(1);
    expect(JSON.parse(readFileSync(join(dir, 'feedback'), 'utf8')).message).toContain('.rules/reviews/fragment.md');
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test.skipIf(process.platform === 'win32')('a silent failed test command is refused and persisted', () => {
  const root = mkdtempSync(join(tmpdir(), 'silent-hook-'));
  try {
    const { run, dir } = reviewHookFixture(root);
    const bin = join(root, 'bin'); mkdirSync(bin);
    const fakeBun = join(bin, 'bun'); writeFileSync(fakeBun, '#!/bin/sh\nexit 1\n'); chmodSync(fakeBun, 0o755);
    const result = run({ PATH: `${bin}:${process.env.PATH}` });
    expect(result.status).toBe(1);
    expect(result.stderr).toContain('harvest-autopsy — push refused.');
    expect(result.stderr).toContain('test scripts/ratchets/always-ratchets.test.ts test/rules-contract.test.ts');
    expect(JSON.parse(readFileSync(join(dir, 'feedback'), 'utf8')).message).toContain('test scripts/ratchets/always-ratchets.test.ts test/rules-contract.test.ts');
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('on Windows the setup runs in the sh of the Git inside the app, over stdin, with that Git\'s tools first', () => {
  const calls: Call[] = [], git = bundledGitPolicy(), sh = `C:\\Elanous 앱\\mingit\\${git.sh_rel}`;
  const deps = { platform: 'win32' as const, env: { [git.root]: 'C:\\Elanous 앱\\mingit', Path: 'C:\\Windows' }, gitExecPath: () => undefined, existsSync: (path: string) => path === sh };
  expect(runCapsulePushSetup('echo hi', 'C:\\cell', deps, recorder(calls))).toBe('C:/hooks');
  expect(calls.map(c => [c.file, c.args, c.opts.input])).toEqual([[sh, ['-s'], 'echo hi']]);
  expect(calls[0]!.opts.env!.Path).toBe(`${sh.slice(0, sh.lastIndexOf('\\'))};C:\\Windows`);
});

test('a Windows without any Git shell refuses before a body starts and says what is missing', () => {
  const calls: Call[] = [];
  expect(() => runCapsulePushSetup('x', 'C:\\cell', { platform: 'win32', env: {}, gitExecPath: () => undefined, existsSync: () => false }, recorder(calls))).toThrow(/needs-sh/);
  expect(calls).toEqual([]);
});

test('the real installer puts the push check into a real repository of this host', () => {
  const root = mkdtempSync(join(tmpdir(), 'capsule push 한글-'));
  try {
    const git = (...args: string[]) => execFileSync('git', args, { cwd: root, encoding: 'utf8' }).trim();
    git('init', '-q');
    const dir = installCapsulePush(root)!;
    expect(['pre-push', 'check.ts', 'settings.json'].filter(name => !existsSync(join(dir, name)))).toEqual([]);
    expect(git('config', '--get', 'core.hooksPath')).toBe(dir);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('the push hook persists source-review assertion details instead of only the generic expect error', () => {
  const root = mkdtempSync(join(tmpdir(), 'capsule-review-feedback-'));
  try {
    const git = (...args: string[]) => execFileSync('git', args, { cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
    git('init', '-q'); git('config', 'user.email', 'test@example.test'); git('config', 'user.name', 'Test');
    mkdirSync(join(root, 'scripts', 'ratchets'), { recursive: true });
    writeFileSync(join(root, 'scripts', 'ratchets', 'before-push-check.ts'), `
      // source: #66521 — one fixture file and no omitted failures.
      console.log('BEFORE_PUSH_RATCHETS ' + JSON.stringify({ state: 'red', files: 1, more: 0, reds: [{
        test: 'source review assertion',
        said: '(fail) source review assertion\\nerror: expect(received).toEqual(expected)\\n- Expected  - 2\\n+ Received  + 2\\n-   reviewFragment: "received review fragment"\\n+   reviewFragment: "expected review fragment"\\n-   rulePath: ".rules/missing.md"\\n+   rulePath: ".rules/source-review.md"',
      }, {
        test: 'ordinary failure',
        said: '(fail) ordinary failure\\nerror: ordinary command failed',
      }] }));
    `);
    writeFileSync(join(root, 'scripts', 'ci-typecheck-changed.ts'), 'process.exit(0);\\n');
    writeFileSync(join(root, 'scripts', 'ci-isolation-hardcode-gate.ts'), 'process.exit(0);\\n');
    git('add', '.'); git('commit', '-qm', 'base');
    git('update-ref', 'refs/remotes/origin/main', git('rev-parse', 'HEAD'));
    writeFileSync(join(root, 'source-change.ts'), 'export const changed = true;\\n');
    git('add', '.'); git('commit', '-qm', 'source change');
    const head = git('rev-parse', 'HEAD');
    const dir = installCapsulePush(root)!;
    const run = spawnSync(process.execPath, [join(dir, 'check.ts'), 'origin'], {
      cwd: root, input: `HEAD ${head} refs/heads/source-change ${'0'.repeat(40)}\\n`, encoding: 'utf8',
      env: { ...process.env, GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: '/dev/null' },
    });
    expect(run.status).toBe(1);
    const feedback = pushFeedback(dir);
    expect(feedback?.message).toContain('(fail) source review assertion');
    expect(feedback?.message).toContain('reviewFragment: "received review fragment"');
    expect(feedback?.message).toContain('rulePath: ".rules/missing.md"');
    expect(feedback?.message).toContain('Fix these errors, commit and retry the push.');
    expect(feedback?.message.split('\\n').length).toBeLessThanOrEqual(10);
    expect(feedback?.message).not.toContain('(pass) unrelated passing test');
    writeFileSync(join(root, 'scripts', 'ratchets', 'before-push-check.ts'), `
      // source: #66521 — one fixture file and no omitted failures.
      console.log('BEFORE_PUSH_RATCHETS ' + JSON.stringify({ state: 'red', files: 1, more: 0, reds: [{
        test: 'ordinary failure', said: '(fail) ordinary failure\\nerror: ordinary command failed',
      }] }));
    `);
    git('add', 'scripts/ratchets/before-push-check.ts'); git('commit', '-qm', 'ordinary failure fixture');
    const ordinaryHead = git('rev-parse', 'HEAD');
    const ordinary = spawnSync(process.execPath, [join(dir!, 'check.ts'), 'origin'], {
      cwd: root, input: `HEAD ${ordinaryHead} refs/heads/source-change ${head}\\n`, encoding: 'utf8',
      env: { ...process.env, GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: '/dev/null' },
    });
    expect(ordinary.status).toBe(1);
    const ordinaryFeedback = pushFeedback(dir);
    expect(ordinaryFeedback?.message).toContain('(fail) ordinary failure');
    expect(ordinaryFeedback?.message).toContain('error: ordinary command failed');
    expect(ordinaryFeedback?.message.split('\\n').length).toBeLessThanOrEqual(10);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test.skipIf(process.platform === 'win32')('without ln and chmod the setup copies the hooks on Windows and refuses elsewhere', () => {
  const root = mkdtempSync(join(tmpdir(), 'capsule-tools-')), tools = join(root, 'tools'), repo = join(root, 'repo');
  try {
    mkdirSync(tools); mkdirSync(repo);
    // Seen in mingit 2.56.1.2 usr\\bin (12-23). It has neither ln nor chmod.
    for (const tool of ['git', 'sh', 'mkdir', 'basename', 'cat', 'cp', 'dirname', 'mv', 'rm', 'sed', 'test']) {
      const at = execFileSync('/bin/sh', ['-c', `command -v ${tool}`], { encoding: 'utf8' }).trim();
      if (at.startsWith('/')) symlinkSync(at, join(tools, tool));
    }
    execFileSync('git', ['init', '-q', '--template='], { cwd: repo });
    const setup = (system: string) => {
      writeFileSync(join(tools, 'uname'), `#!/bin/sh\necho ${system}\n`); chmodSync(join(tools, 'uname'), 0o755);
      return spawnSync('/bin/sh', ['-s'], { cwd: repo, encoding: 'utf8', input: `${capsulePushSetup()}\nprintf %s "$dir"`, env: { PATH: tools, HOME: root } });
    };
    for (const system of ['Linux', 'Darwin']) expect(setup(system).status).toBe(1);
    // git skips a hook without its mode, so nothing may point git at the folder.
    expect(spawnSync('git', ['config', '--get', 'core.hooksPath'], { cwd: repo, encoding: 'utf8' }).stdout).toBe('');
    const old = join(repo, '.git/hooks/commit-msg');
    mkdirSync(join(repo, '.git/hooks'), { recursive: true });
    writeFileSync(old, '#!/bin/sh\nexit 0\n'); chmodSync(old, 0o755);
    const { status, stdout: dir } = setup('MINGW64_NT-10.0');
    expect(status).toBe(0);
    expect(readFileSync(join(dir, 'pre-push'), 'utf8')).toContain('check.ts');
    expect(readFileSync(join(dir, 'commit-msg'), 'utf8')).toBe('#!/bin/sh\nexit 0\n');
    expect(lstatSync(join(dir, 'commit-msg')).isSymbolicLink()).toBe(false);
  } finally { rmSync(root, { recursive: true, force: true }); }
});
