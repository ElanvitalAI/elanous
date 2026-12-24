import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { execFileSync, spawn, type execSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, readdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { readMergeBaseDiagnostics, rebaseWorktreePaths, runTsc } from './ci-typecheck-changed.js';

let root: string;
let repo: string;
let cache: string;
function git(...args: string[]): string {
  const env = { ...process.env }; delete env.GIT_DIR; delete env.GIT_WORK_TREE; delete env.GIT_COMMON_DIR;
  return execFileSync('git', args, { cwd: repo, env, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
}
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'tsc-lifecycle-')); repo = join(root, 'repo'); cache = join(root, 'cache');
  mkdirSync(join(repo, 'apps/pwa'), { recursive: true });
  writeFileSync(join(repo, 'bun.lock'), 'fixture lock');
  writeFileSync(join(repo, 'apps/pwa/tsconfig.json'), '{}');
  git('init', '-q'); git('config', 'user.name', 'Test'); git('config', 'user.email', 'test@example.invalid');
  git('add', '.'); git('commit', '-qm', 'base');
  mkdirSync(join(repo, 'node_modules')); mkdirSync(join(repo, 'apps/pwa/node_modules'));
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

function worker(): Promise<{ code: number | null; out: string }> {
  const source = `import { readMergeBaseDiagnostics } from ${JSON.stringify(resolve('scripts/ci-typecheck-changed.ts'))};
    const r = readMergeBaseDiagnostics('HEAD', 'fixture', ${JSON.stringify(repo)}, (_cmd, exec) => {
      exec('test -d apps/pwa/node_modules');
      exec('sleep 0.2');
      return {ran:true,out:'src/legacy.ts(1,1): error TS2322: existing\\n'};
    }, {dir:${JSON.stringify(cache)},env:{...process.env,TMPDIR:${JSON.stringify(root)}}});
    console.log(JSON.stringify(r));`;
  return new Promise((resolveResult, reject) => {
    const child = spawn(process.execPath, ['-e', source], { stdio: ['ignore', 'pipe', 'pipe'] });
    let out = ''; let err = '';
    child.stdout.on('data', (chunk) => { out += chunk; }); child.stderr.on('data', (chunk) => { err += chunk; });
    child.on('error', reject); child.on('close', (code) => code === 0 ? resolveResult({ code, out }) : reject(new Error(`worker ${code}: ${err}`)));
  });
}

describe('baseline measurement lifecycle', () => {
  test('two processes, repeated reads and interrupted measurement preserve one valid cached record', async () => {
    const [a, b] = await Promise.all([worker(), worker()]);
    for (const result of [a, b]) expect(JSON.parse(result.out)).toEqual({ diagnostics: [{ file: 'src/legacy.ts', code: 'TS2322', line: 'src/legacy.ts(1,1): error TS2322: existing' }] });
    expect(readdirSync(cache).filter((file) => file.endsWith('.json'))).toHaveLength(1);
    expect(JSON.parse((await worker()).out)).toEqual(JSON.parse(a.out));
    expect(JSON.parse((await worker()).out)).toEqual(JSON.parse(a.out));
    const cut = readMergeBaseDiagnostics('HEAD', 'uncached', repo, (cmd, exec) => runTsc(cmd, ((_command: string, options?: Parameters<typeof execSync>[1]) => exec!('sleep 2', { ...options, timeout: 30 })) as typeof execSync), { env: { ...process.env, TMPDIR: root, TSC_BASELINE_CACHE: '0' } });
    expect('unavailable' in cut).toBe(true);
    expect(git('worktree', 'list', '--porcelain').match(/^worktree /gm)).toHaveLength(1);
    expect(JSON.parse((await worker()).out)).toEqual(JSON.parse(a.out));
    expect(git('worktree', 'list', '--porcelain').match(/^worktree /gm)).toHaveLength(1);
  }, 60_000);

  test('a killed baseline process cannot create a false cache hit and a later process can measure', async () => {
    const source = `import { readMergeBaseDiagnostics } from ${JSON.stringify(resolve('scripts/ci-typecheck-changed.ts'))};
      readMergeBaseDiagnostics('HEAD', 'fixture', ${JSON.stringify(repo)}, () => {
        console.log('MEASURING');
        Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 30000);
        return {ran:true,out:''};
      }, {dir:${JSON.stringify(cache)},env:{...process.env,TMPDIR:${JSON.stringify(root)}}});`;
    const child = spawn(process.execPath, ['-e', source], { stdio: ['ignore', 'pipe', 'pipe'] });
    let out = '';
    const closed = new Promise<{ code: number | null; signal: NodeJS.Signals | null }>((done, reject) => {
      child.on('error', reject); child.on('close', (code, signal) => done({ code, signal }));
    });
    try {
      await new Promise<void>((done, reject) => {
        const timer = setTimeout(() => reject(new Error('baseline did not start')), 15000);
        child.stdout.on('data', (chunk) => { out += chunk; if (out.includes('MEASURING')) { clearTimeout(timer); done(); } });
        child.on('error', (error) => { clearTimeout(timer); reject(error); });
      });
      expect(child.kill('SIGKILL')).toBe(true);
      expect((await closed).signal).toBe('SIGKILL');
      const measured = JSON.parse((await worker()).out);
      expect(measured).toEqual({ diagnostics: [{ file: 'src/legacy.ts', code: 'TS2322', line: 'src/legacy.ts(1,1): error TS2322: existing' }] });
      expect(readdirSync(cache).filter((file) => file.endsWith('.json'))).toHaveLength(1);
      expect(JSON.parse((await worker()).out)).toEqual(measured);
    } finally {
      if (child.exitCode === null && child.signalCode === null) { child.kill('SIGKILL'); await closed; }
      for (const name of readdirSync(root)) if (name.startsWith('ci-typecheck-baseline-')) rmSync(join(root, name), { recursive: true, force: true });
      git('worktree', 'prune');
    }
    expect(git('worktree', 'list', '--porcelain').match(/^worktree /gm)).toHaveLength(1);
  }, 60_000);

  test('symlinked temporary roots rebase both logical and physical diagnostic paths', () => {
    const physical = join(root, 'physical'); const logical = join(root, 'logical');
    mkdirSync(physical); symlinkSync(physical, logical, 'dir');
    const result = rebaseWorktreePaths([
      { file: `${physical}/src/a.ts`, line: `${physical}/src/a.ts(1,1): error TS6059: rootDir '${physical}'`, code: 'TS6059' },
      { file: `${logical}/src/b.ts`, line: `${logical}/src/b.ts(2,1): error TS6059: rootDir '${logical}'`, code: 'TS6059' },
    ], logical, '/checkout');
    expect(result).toEqual([
      { file: '/checkout/src/a.ts', line: "/checkout/src/a.ts(1,1): error TS6059: rootDir '/checkout'", code: 'TS6059' },
      { file: '/checkout/src/b.ts', line: "/checkout/src/b.ts(2,1): error TS6059: rootDir '/checkout'", code: 'TS6059' },
    ]);
  });

  test('PWA installation changes invalidate the root command baseline cache', () => {
    let calls = 0;
    const measure = () => readMergeBaseDiagnostics('HEAD', 'fixture', repo, () => { calls++; return { ran: true, out: '' }; }, { dir: cache });
    expect(measure()).toEqual({ diagnostics: [] }); expect(measure()).toEqual({ diagnostics: [] }); expect(calls).toBe(1);
    rmSync(join(repo, 'apps/pwa/node_modules'), { recursive: true });
    expect(measure()).toEqual({ diagnostics: [] }); expect(calls).toBe(2);
    mkdirSync(join(repo, 'apps/pwa/node_modules'));
    expect(measure()).toEqual({ diagnostics: [] }); expect(calls).toBe(2);
  });

  test('failed, empty-error, malformed and unknown compiler outcomes are unavailable, not empty diagnostics', () => {
    const cases = [
      { status: 124, stdout: '', stderr: '' },
      { status: 1, stdout: '', stderr: '' },
      { status: 1, stdout: 'error TS1234 broken line', stderr: '' },
      { status: null, stdout: '', stderr: '' },
    ];
    for (const failure of cases) {
      const result = readMergeBaseDiagnostics('HEAD', 'fixture', repo, (cmd) => runTsc(cmd, (() => { throw failure; }) as never), { env: { ...process.env, TMPDIR: root, TSC_BASELINE_CACHE: '0' } });
      expect('unavailable' in result).toBe(true);
    }
    expect(git('worktree', 'list', '--porcelain').match(/^worktree /gm)).toHaveLength(1);
  });
});
