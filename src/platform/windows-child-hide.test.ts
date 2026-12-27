import { expect, test } from 'bun:test';
import { promisify } from 'node:util';
import { readFileSync } from 'node:fs';
import { exec, execFile, execFileSync, execSync, spawn, spawnSync } from 'node:child_process';
import { ELANOUS_CHILD_VISIBLE, installWindowsChildHide, withWindowsHide } from './windows-child-hide.js';

const record = (...args: unknown[]) => args;
const win = { platform: 'win32', env: {} } as const;

test('Bun forces both signatures once, including the false supplied by node:child_process', () => {
  const bun = { spawn: record, spawnSync: record };
  installWindowsChildHide({ ...win, bun });
  const first = { ...bun };
  installWindowsChildHide({ ...win, bun });
  const cmd = ['git', 'status'];
  const options = Object.freeze({ windowsHide: false, cwd: '.' });
  for (const method of ['spawn', 'spawnSync'] as const) {
    expect(bun[method]).toBe(first[method]);
    expect(bun[method](cmd)).toEqual([cmd, { windowsHide: true }]);
    expect(bun[method](cmd, options)).toEqual([cmd, { windowsHide: true, cwd: '.' }]);
    expect(bun[method]({ cmd, ...options })).toEqual([{ cmd, windowsHide: true, cwd: '.' }]);
  }
});

test('the child env wins and a visibility request is consumed once', () => {
  const env = Object.freeze({ [ELANOUS_CHILD_VISIBLE]: '1', KEEP: 'yes' });
  const options = Object.freeze({ env, windowsHide: false });
  const bun = { spawn: record, spawnSync: record };
  const childProcess = { exec: record };
  installWindowsChildHide({ ...win, bun, childProcess, env });
  expect(bun.spawn(['cmd'], options)).toEqual([['cmd'], { env: { KEEP: 'yes' }, windowsHide: false }]);
  expect(bun.spawn(['cmd'], { env, windowsHide: true })).toEqual([['cmd'], { env: { KEEP: 'yes' }, windowsHide: false }]);
  expect(bun.spawnSync({ cmd: ['cmd'] })).toEqual([{ cmd: ['cmd'], windowsHide: false, env: { KEEP: 'yes' } }]);
  expect(childProcess.exec('cmd')).toEqual(['cmd', { windowsHide: false, env: { KEEP: 'yes' } }]);
  expect(childProcess.exec('cmd', { env, windowsHide: true })).toEqual(['cmd', { windowsHide: false, env: { KEEP: 'yes' } }]);
  expect(childProcess.exec('cmd', { env: {} })).toEqual(['cmd', { env: {}, windowsHide: true }]);
  expect(withWindowsHide({ env, windowsHide: true }) as unknown).toEqual({ windowsHide: false, env: { KEEP: 'yes' } });
  expect(env.ELANOUS_CHILD_VISIBLE).toBe('1');
});

test('other platforms retain the original functions', () => {
  const bun = { spawn: record, spawnSync: record };
  const childProcess = { fork: record };
  installWindowsChildHide({ platform: 'linux', bun, childProcess });
  expect(bun.spawn).toBe(record);
  expect(bun.spawnSync).toBe(record);
  expect(childProcess.fork).toBe(record);
});

test('Node preserves callback positions, argv, explicit false and caller options', () => {
  const cp = { spawn: record, spawnSync: record, exec: record, execSync: record, execFile: record, execFileSync: record, fork: record };
  installWindowsChildHide({ ...win, childProcess: cp });
  const first = { ...cp };
  installWindowsChildHide({ ...win, childProcess: cp });
  const hidden = { windowsHide: true };
  const visible = Object.freeze({ windowsHide: false });
  const cb = () => {};
  for (const key of Object.keys(cp) as (keyof typeof cp)[]) {
    const fn = cp[key];
    expect(fn).toBe(first[key]);
    for (const args of key === 'exec' || key === 'execSync' ? [[]] : [[], [['a']]]) {
      expect(fn('x', ...args)).toEqual(['x', ...args, hidden]);
      expect(fn('x', ...args, { windowsHide: undefined })).toEqual(['x', ...args, hidden]);
      expect(fn('x', ...args, visible)).toEqual(['x', ...args, visible]);
      if (key === 'exec' || key === 'execFile') {
        expect(fn('x', ...args, cb)).toEqual(['x', ...args, hidden, cb]);
        expect(fn('x', ...args, undefined, cb)).toEqual(['x', ...args, hidden, cb]);
        expect(fn('x', ...args, visible, cb)).toEqual(['x', ...args, visible, cb]);
      }
    }
  }
});

test('Electron keeps the custom promisified execFile result', async () => {
  const execFile = Object.assign((...args: unknown[]) => args, {
    [promisify.custom]: async (_file: string, options?: object) => ({ stdout: 'ok', stderr: '', options }),
  });
  const cp = { execFile };
  installWindowsChildHide({ ...win, childProcess: cp });
  expect(await promisify(cp.execFile)('x')).toEqual({ stdout: 'ok', stderr: '', options: { windowsHide: true } });
});

test('already-linked Bun child_process imports reach the wrapped boundary', () => {
  const stop = new Error('stop before OS spawn');
  const seen: boolean[] = [];
  function intercept(...args: unknown[]): never {
    const options = args[Array.isArray(args[0]) ? 1 : 0] as { windowsHide: boolean };
    seen.push(options.windowsHide);
    throw stop;
  }
  const bun = { spawn: intercept, spawnSync: intercept };
  installWindowsChildHide({ ...win, bun });
  const original = { spawn: Bun.spawn, spawnSync: Bun.spawnSync };
  try {
    Object.assign(Bun, bun);
    expect(spawnSync('git').error).toBe(stop);
    for (const start of [
      () => spawn('git'),
      () => execFile('where', ['codex']), () => execFileSync('where', ['codex']),
      () => exec('codex --version'), () => execSync('codex --version'),
    ]) {
      expect(start).toThrow();
    }
  } finally {
    Object.assign(Bun, original);
  }
  expect(seen).toEqual([true, true, true, true, true, true]);
});

test('CLI and explicit process entries install first', () => {
  const first = (path: string) => readFileSync(new URL('../../' + path, import.meta.url), 'utf8')
    .replace(/^(?:#!.*|\/\/.*|\s|\/\*[\s\S]*?\*\/)+/, '').split('\n')[0]?.trim();
  const cli = readFileSync(new URL('../../bin/elanous.mjs', import.meta.url), 'utf8').split('\n')
    .map(line => line.trim()).filter(line => line && !line.startsWith('#!') && !line.startsWith('//'));
  expect(cli.slice(0, 8)).toEqual([
    "if (Bun.isMainThread && (await import('../src/instance/test-process-signal.ts')).testProcessSignal()) (await import('../src/instance/test-cli-boot.ts')).guardTestCliBoot();",
    "const ownBun = await import('../src/nexus/install/own-bun.ts');",
    'ownBun.moveToOwnBun(import.meta.dir);',
    "if (process.argv[process.argv.indexOf('nexus') + 1] === 'run' && process.argv.includes('nexus')) ownBun.retryOwnBun(import.meta.dir);",
    "const { enterCompiledCli, pinInstalledEntry, putCompiledAside } = await import('../src/version/directory-lease.ts');",
    'enterCompiledCli(import.meta.dir);',
    'pinInstalledEntry(import.meta.dir);',
    "(await import('../src/platform/windows-child-hide.ts')).installWindowsChildHide();",
  ]);
  // Keep this explicit list in sync with new process entries.
  for (const [path, base] of [
    ['apps/desktop/src/main.ts', '.'],
    ['apps/desktop/src/atelier-app/main.ts', '..'],
    ['apps/desktop/src/studio-mcp/entry.ts', '..'],
    ['src/harness/progress-worker-entry.ts', '../platform'],
    ['src/harness/harness-queue-child.ts', '../platform'],
    ['src/tui-client/fast-repl-child.ts', '../platform'],
    ['src/nexus/api/running-runs-child.ts', '../../platform'],
  ] as const) expect(first(path)).toBe(`import '${base}/windows-child-hide-install.js';`);
});
