import { describe, expect, test } from 'bun:test';
import { spawnSync } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir, userInfo } from 'node:os';
import { testCliBootRefusal } from './test-cli-boot.js';
import { ancestorTestSignal, isTestCommandLine } from './test-process-signal.js';
import { EXTRA_OPS_ROOTS_ENV } from './test-write-guard.js';

const ops = join(userInfo().homedir, '.elanous');
const NEEDED = 'a separate test settings folder is required';

describe('test CLI boot isolation', () => {
  test('installed settings and conflicting state roots are refused', () => {
    expect(testCliBootRefusal([], { NODE_ENV: 'test', ELANOUS_STATE_DIR: ops })).toContain(NEEDED);
    expect(testCliBootRefusal(['--config-dir', ops], { NODE_ENV: 'test' })).toContain(NEEDED);
    expect(testCliBootRefusal(['--config-dir', '/tmp/test-settings'], { NODE_ENV: 'test', ELANOUS_STATE_DIR: ops })).toContain(NEEDED);
    expect(testCliBootRefusal(['bun', 'entry', `--test=${ops}`], { NODE_ENV: 'test', ELANOUS_STATE_DIR: '/tmp/test-settings' })).toContain(NEEDED);
  });
  test('separate settings are allowed', () => {
    expect(testCliBootRefusal(['--config-dir', '/tmp/test-settings'], { NODE_ENV: 'test' })).toBeUndefined();
    expect(testCliBootRefusal([], { NODE_ENV: 'test', ELANOUS_STATE_DIR: '/tmp/test-settings' })).toBeUndefined();
  });
  // A fleet server's work tree is inside the installed settings folder. Here that folder is widened to hold this source tree.
  test('the scratch folder of the source tree that runs is its own, also inside the installed settings folder', () => {
    const tree = join(import.meta.dir, '..', '..'), before = process.env[EXTRA_OPS_ROOTS_ENV];
    process.env[EXTRA_OPS_ROOTS_ENV] = tree;
    try {
      const at = (path: string) => testCliBootRefusal(['bun', 'entry', `--test=${path}`, '--help'], { NODE_ENV: 'test', ELANOUS_STATE_DIR: path });
      expect(at(join(tree, '.elanous-test', 'maturity-cli-1'))).toBeUndefined();
      for (const path of [tree, join(tree, '.elanous-test'), join(tree, 'state'), join(tree, '.elanous-test', '..', 'state'), join(ops, '.elanous-test', 'one')]) expect(at(path)).toContain(NEEDED);
    } finally { if (before === undefined) delete process.env[EXTRA_OPS_ROOTS_ENV]; else process.env[EXTRA_OPS_ROOTS_ENV] = before; }
  });
  test('--test makes its own folder: the boot of the test nexus goes on, whatever state folder it inherits', () => {
    for (const argv of [['bun', 'bin/elanous.mjs', 'nexus', 'run', '--test', '--tool-cwd', '/tmp/empty'], ['bun', 'bin/elanous.mjs', '--test', 'nexus', 'run', '--tool-cwd', '/tmp/empty']]) {
      expect(testCliBootRefusal(argv, { NODE_ENV: 'test' })).toBeUndefined();
      expect(testCliBootRefusal(argv, { NODE_ENV: 'test', ELANOUS_STATE_DIR: ops })).toBeUndefined();
    }
  });
  test('isTestCommandLine identifies test runner and sim-run ancestors', () => {
    expect(isTestCommandLine(['bun', 'test', 'src/foo.test.ts'])).toBe('ancestor=test-file');
    expect(isTestCommandLine(['bun', 'test'])).toBe('ancestor=bun-test');
    expect(isTestCommandLine(['bun', 'bin/elanous.mjs', 'sim', 'run', 'supervisors/X'])).toBe('ancestor=sim-run');
    expect(isTestCommandLine(['bun', 'scripts/test-deterministic.ts'])).toBe('ancestor=test-deterministic');
    expect(isTestCommandLine(['zsh'])).toBeNull();
    expect(isTestCommandLine(['bun', 'scripts/read.ts', 'sim', 'run', 'a/B'])).toBeNull();   // another script with these words
    expect(isTestCommandLine(['bun', 'bin/elanous.mjs', 'git', 'status'])).toBeNull();
    for (const args of [['/opt/bin/bun', '--preload=./x.ts', 'test', 'a.test.ts'], ['bun', 'run', 'src/a.test.ts'], ['node', 'dist/a.spec.js']]) expect(isTestCommandLine(args)).toBe('ancestor=test-file');
    expect(isTestCommandLine(['bun', 'bin/elanous.mjs', '--config-dir', '/tmp/x', 'sim', 'run', 'a/B'])).toBe('ancestor=sim-run');
  });
  test('a command line that only names a test runs none: a shell, an editor, and the sender of a test to another server', () => {
    for (const args of [['sh', 'send.sh', '/tmp/out', 'bun', 'test', 'src/a.test.ts'], ['/bin/zsh', '-c', 'eln', 'offload', 'run', '--', 'bun', 'test', 'src/a.test.ts'], ['vim', 'src/a.test.ts'],
      ['bun', '/app/bin/elanous.mjs', 'offload', 'run', '--by', 'OP', '--', 'bun', 'test', 'src/a.test.ts'], ['bun', '/app/bin/elanous.mjs', 'offload', 'run', '--', 'eln', 'sim', 'run', 'a/B'], ['bun', 'scripts/read.ts', 'src/a.test.ts']]) expect(isTestCommandLine(args)).toBeNull();
  });
  test('a real command started from a shell that names a test file is not a test, and one started inside a test file still is', () => {
    const dir = mkdtempSync(join(tmpdir(), 'names-a-test-')), entry = join(dir, 'ask.ts'), out = join(dir, 'said'), bun = process.execPath;
    // Its parent ends at once, so nobody above the asking process is a test but the program named here.
    const ask = (script: string): string => {
      writeFileSync(join(dir, 'named.sh'), `sleep 1\n${script} > ${out}.new 2>&1\nmv ${out}.new ${out}\n`); rmSync(out, { force: true });
      spawnSync('sh', ['-c', `sh ${join(dir, 'named.sh')} a.test.ts >/dev/null 2>&1 &`]);
      for (let i = 0; i < 100 && !existsSync(out); i++) Bun.sleepSync(100);
      return readFileSync(out, 'utf8').trim();
    };
    try {
      writeFileSync(entry, `import { ancestorTestSignal } from ${JSON.stringify(join(import.meta.dir, 'test-process-signal.ts'))}; console.log(String(ancestorTestSignal()));`);
      writeFileSync(join(dir, 'in.test.ts'), `import { spawnSync } from 'node:child_process'; console.log(spawnSync(process.execPath, [${JSON.stringify(entry)}], { encoding: 'utf8' }).stdout.trim());`);
      expect(ask(`${bun} ${entry}`)).toBe('null');
      expect(ask(`${bun} ${join(dir, 'in.test.ts')}`)).toBe('ancestor=test-file');
      expect([ancestorTestSignal(process.pid, true), ancestorTestSignal(process.pid, true, 0)]).toEqual([expect.stringContaining('ancestor='), null]);   // no time left: the start goes on
    } finally { rmSync(dir, { recursive: true, force: true }); }
  }, 30_000);
  test('an installed program that a customer calls from tests of his own project is a real run, and one called by our tests is not', () => {
    const dir = mkdtempSync(join(process.platform === 'win32' ? tmpdir() : '/tmp', 'customer-')), app = join(dir, 'app/src/instance'), project = join(dir, 'project'), out = join(dir, 'said'), bun = process.execPath, tree = join(import.meta.dir, '../..');
    mkdirSync(app, { recursive: true }); mkdirSync(project); copyFileSync(join(import.meta.dir, 'test-process-signal.ts'), join(app, 'test-process-signal.ts'));
    writeFileSync(join(app, 'ask.ts'), "import { testProcessSignal } from './test-process-signal.ts'; console.log(process.env.NODE_ENV, testProcessSignal(), testProcessSignal());");
    const call = `Bun.write(${JSON.stringify(out)}, Bun.spawnSync([${JSON.stringify(bun)}, ${JSON.stringify(join(app, 'ask.ts'))}], { env: { ...process.env } }).stdout)`;
    writeFileSync(join(project, 'own.test.ts'), `import { test } from 'bun:test'; test('own', async () => { await ${call}; });`); writeFileSync(join(project, 'plain.test.ts'), `await ${call};`);
    // Its parent ends at once, so this test is not above it.
    const ask = (at: string, args: string): string => {
      rmSync(out, { force: true }); writeFileSync(join(dir, 'go.sh'), `sleep 1\ncd ${at}\nexec env -i PATH="$PATH" HOME=${dir} ${bun} ${args}\n`); spawnSync('sh', ['-c', `sh ${join(dir, 'go.sh')} >/dev/null 2>&1 &`]);
      for (let i = 0; i < 200 && !(existsSync(out) && readFileSync(out, 'utf8').endsWith('\n')); i++) Bun.sleepSync(100);
      return readFileSync(out, 'utf8').trim();
    };
    try {
      expect(ask(project, 'test ./own.test.ts')).toBe('test null null');
      mkdirSync(join(dir, '.elanous/worktrees'), { recursive: true });   // he lets Elanous work in folders of its own: his test is still his
      expect(ask(project, 'test ./own.test.ts')).toBe('test null null');
      expect(ask(tree, join(project, 'plain.test.ts'))).toContain('ancestor=test-file ancestor=test-file');
    } finally { rmSync(dir, { recursive: true, force: true }); }
  }, 60_000);
});
