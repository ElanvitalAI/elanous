import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { execFileSync, type execSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, symlinkSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { readMergeBaseDiagnostics, type TscRun } from './ci-typecheck-changed.js';
import {
  BASELINE_CACHE_MAX_ENTRIES,
  ROOT_PLACEHOLDER,
  computeBaselineCacheKey,
  lookupBaselineCache,
  storeBaselineCache,
  toPlaceholderPaths,
  workingTreeInstallKey,
} from './tsc-baseline-cache.js';

const COMMAND = 'bunx tsc --noEmit -p tsconfig.gate.json';

let repo: string;
let cacheDir: string;

function git(args: string[], cwd = repo): string {
  const env = { ...process.env };
  delete env.GIT_DIR;
  delete env.GIT_WORK_TREE;
  delete env.GIT_COMMON_DIR;
  return execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', ...args], { cwd, env, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
}

function jsonFiles(): string[] {
  return existsSync(cacheDir) ? readdirSync(cacheDir).filter((name) => name.endsWith('.json')) : [];
}

/** 기준 워크트리 안에서 실행돼 그 «절대 경로»가 실린 진단을 낸다(rebase 대상). */
function makeRun(counter: { runs: number }, ran = true): (command: string, exec?: typeof execSync) => TscRun {
  return (_command, exec) => {
    counter.runs += 1;
    const root = String(exec!('pwd', { encoding: 'utf8' })).trim();
    if (!ran) return { out: '', ran: false, why: 'tsc 실행 실패' };
    return {
      out: [
        `src/a.ts(1,1): error TS2322: Type 'x' is not assignable to type 'y'.`,
        `src/b.ts(2,3): error TS6059: File '${root}/src/b.ts' is not under rootDir '${root}'.`,
      ].join('\n'),
      ran: true,
    };
  };
}

beforeEach(() => {
  repo = mkdtempSync(join(tmpdir(), 'tsc-baseline-cache-repo-'));
  cacheDir = mkdtempSync(join(tmpdir(), 'tsc-baseline-cache-dir-'));
  git(['init', '-q']);
  writeFileSync(join(repo, 'tsconfig.json'), '{}\n');
  writeFileSync(join(repo, 'bun.lock'), 'lock-1\n');
  git(['add', '.']);
  git(['commit', '-q', '-m', 'base']);
  mkdirSync(join(repo, 'node_modules'));
});

afterEach(() => {
  for (const path of [repo, cacheDir]) rmSync(path, { recursive: true, force: true });
});

describe('tsc baseline cache', () => {
  test('computeBaselineCacheKey is stable across equivalent worktree paths', () => {
    const options = {
      git: (args: string[]) => Buffer.from(args[0] === 'rev-parse' ? 'a'.repeat(40) : 'same config'),
      readInstallFile: () => Buffer.from('same install'),
      tscVersion: () => '5.0.0',
    };
    const command = (root: string) => `/usr/local/bin/bun ${root}/node_modules/@typescript/native-preview/bin/tsgo --noEmit -p ${root}/tsconfig.gate.json`;
    const first = computeBaselineCacheKey('HEAD', command(repo), repo, options);
    const second = computeBaselineCacheKey('HEAD', command(cacheDir), cacheDir, options);
    expect(first).toMatch(/^[0-9a-f]{64}$/);
    expect(second).toBe(first);
  });

  test('real worktrees share a base key while config content and compiler version split it', () => {
    const other = join(cacheDir, 'other-worktree');
    git(['worktree', 'add', '-q', '--detach', other, 'HEAD']);
    const command = (root: string) => `/usr/bin/bun ${root}/node_modules/typescript/bin/tsc --noEmit -p ${root}/tsconfig.json`;
    const options = { tscVersion: () => '5.9.3' };
    const first = computeBaselineCacheKey('HEAD', command(repo), repo, options);
    const second = computeBaselineCacheKey('HEAD', command(other), other, options);
    expect(first).toMatch(/^[0-9a-f]{64}$/);
    expect(second).toBe(first);
    expect(computeBaselineCacheKey('HEAD', command(other), other, { tscVersion: () => '5.9.4' })).not.toBe(first);
    const changedConfig = computeBaselineCacheKey('HEAD', command(other), other, {
      ...options,
      git: (args, cwd) => args[0] === 'show' && args[1]?.endsWith(':tsconfig.json')
        ? Buffer.from('{"strict":true}\n')
        : execFileSync('git', args, { cwd }),
    });
    expect(changedConfig).toMatch(/^[0-9a-f]{64}$/);
    expect(changedConfig).not.toBe(first);
  });

  test('normalizes runtime and both overlapping worktree roots while preserving command semantics', () => {
    const real = realpathSync(repo);
    const alias = join(real, 'alias');
    symlinkSync(real, alias);
    const options = {
      git: (args: string[]) => Buffer.from(args[0] === 'rev-parse' ? 'a'.repeat(40) : 'same config'),
      readInstallFile: () => Buffer.from('same install'),
      tscVersion: () => '5.0.0',
    };
    const key = (command: string, cwd = alias) => computeBaselineCacheKey('HEAD', command, cwd, options);
    const compiler = 'node_modules/@typescript/native-preview/bin/tsgo';
    const baseline = key(`'/one/bin/bun' '${alias}/${compiler}' --noEmit -p ${real}/tsconfig.gate.json`);
    expect(baseline).toMatch(/^[0-9a-f]{64}$/);
    expect(key(`'/other/bin/node' '${real}/${compiler}' --noEmit -p ${alias}/tsconfig.gate.json`)).toBe(baseline);
    expect(key(`'/other/bin/node' '${real}/${compiler}' --noEmit -p ${alias}/tsconfig.json`)).not.toBe(baseline);
    expect(key(`'/other/bin/node' '${real}/node_modules/typescript/bin/tsc' --noEmit -p ${alias}/tsconfig.gate.json`)).not.toBe(baseline);
    expect(key(`'/other/bin/node' '${real}/${compiler}' --pretty -p ${alias}/tsconfig.gate.json`)).not.toBe(baseline);
  });

  test('does not normalize external paths sharing a worktree prefix', () => {
    const options = {
      git: (args: string[]) => Buffer.from(args[0] === 'rev-parse' ? 'a'.repeat(40) : 'same config'),
      readInstallFile: () => Buffer.from('same install'),
      tscVersion: () => '5.0.0',
    };
    const key = (root: string, config: string) => computeBaselineCacheKey('HEAD', `/usr/bin/bun ${root}/tsgo -p '${config}'`, root, options);
    expect(key('/tmp/a', '/external/space /tmp/a/tsconfig.json')).not.toBe(key('/tmp/b', '/external/space /tmp/b/tsconfig.json'));
    expect(key('/tmp/a', '/tmp/a/config space/tsconfig.json')).toBe(key('/tmp/b', '/tmp/b/config space/tsconfig.json'));
    const escaped = (root: string, config: string) => computeBaselineCacheKey('HEAD', `/usr/bin/bun ${root}/tsgo -p ${config}`, root, options);
    expect(escaped('/tmp/a', '/external/space\\ /tmp/a/tsconfig.json')).not.toBe(escaped('/tmp/b', '/external/space\\ /tmp/b/tsconfig.json'));
    expect(escaped('/tmp/a', '/tmp/a/config\\ space/tsconfig.json')).toBe(escaped('/tmp/b', '/tmp/b/config\\ space/tsconfig.json'));
    expect(key('/tmp/a', '/tmp/a-extra/tsconfig.json')).not.toBe(key('/tmp/b', '/tmp/b-extra/tsconfig.json'));
    expect(key('/tmp/a', '/tmp/a')).toBe(key('/tmp/b', '/tmp/b'));
    expect(key('/tmp/a', '/tmp/a/tsconfig.json')).toBe(key('/tmp/b', '/tmp/b/tsconfig.json'));
    expect(key('/tmp/a', '/tmp/a/../a-extra/tsconfig.json')).not.toBe(key('/tmp/b', '/tmp/b/../b-extra/tsconfig.json'));
  });

  test('NBSP inside an external path is not a shell word boundary', () => {
    const options = {
      git: (args: string[]) => Buffer.from(args[0] === 'rev-parse' ? 'a'.repeat(40) : 'same config'),
      readInstallFile: () => Buffer.from('same install'),
      tscVersion: () => '5.0.0',
    };
    const key = (root: string) => computeBaselineCacheKey('HEAD', `/usr/bin/bun ${root}/tsgo -p /external/space ${root}/tsconfig.json`, root, options);
    expect(key('/tmp/a')).not.toBe(key('/tmp/b'));
  });

  test('a backslash inside double quotes decodes once — distinct configs keep distinct keys', () => {
    const options = {
      git: (args: string[]) => Buffer.from(args[0] === 'rev-parse' ? 'a'.repeat(40) : 'same config'),
      readInstallFile: () => Buffer.from('same install'),
      tscVersion: () => '5.0.0',
    };
    const root = '/tmp/a';
    const single = computeBaselineCacheKey('HEAD', `/usr/bin/bun ${root}/tsgo -p "${root}/config\\name.json"`, root, options);
    const double = computeBaselineCacheKey('HEAD', `/usr/bin/bun ${root}/tsgo -p '${root}/config\\\\name.json'`, root, options);
    const same = computeBaselineCacheKey('HEAD', `/usr/bin/bun ${root}/tsgo -p '${root}/config\\name.json'`, root, options);
    expect(single).not.toBe(double);
    expect(single).toBe(same);
  });

  test('shell line continuation differs from a quoted literal newline', () => {
    const options = {
      git: (args: string[]) => Buffer.from(args[0] === 'rev-parse' ? 'a'.repeat(40) : 'same config'),
      readInstallFile: () => Buffer.from('same install'),
      tscVersion: () => '5.0.0',
    };
    const root = '/tmp/a';
    const continued = `/usr/bin/bun ${root}/tsgo -p ${root}/config\\
name.json`;
    const literal = `/usr/bin/bun ${root}/tsgo -p '${root}/config
name.json'`;
    const key = (command: string) => computeBaselineCacheKey('HEAD', command, root, options);
    expect(key(continued)).not.toBe(key(literal));
    expect(key(continued)).toBe(key(`/usr/bin/bun ${root}/tsgo -p ${root}/configname.json`));
    const doubleQuoted = `/usr/bin/bun ${root}/tsgo -p "${root}/config\\
name.json"`;
    expect(key(doubleQuoted)).toBe(key(continued));
  });

  test('second promotion on the same base sha is a cache hit with zero worktree/tsc runs', () => {
    const counter = { runs: 0 };
    const lines: string[] = [];
    const first = readMergeBaseDiagnostics('HEAD', COMMAND, repo, makeRun(counter), { dir: cacheDir, log: (message) => lines.push(message) });
    expect(counter.runs).toBe(1);
    expect(jsonFiles()).toHaveLength(1);

    // node_modules 가 없으면 miss 경로는 워크트리를 만든 뒤 unavailable 로 끝난다 — hit 이면 그 단계에 닿지 않는다.
    rmSync(join(repo, 'node_modules'), { recursive: true });
    const second = readMergeBaseDiagnostics('HEAD', COMMAND, repo, makeRun(counter), { dir: cacheDir, log: (message) => lines.push(message) });

    expect(counter.runs).toBe(1);
    expect(second).toEqual(first);
    expect('diagnostics' in second && second.diagnostics.some((entry) => entry.line.includes(`rootDir '${repo}'`))).toBe(true);
    expect(git(['worktree', 'list', '--porcelain']).match(/^worktree /gm)).toHaveLength(1);
    const key = jsonFiles()[0]!.replace(/\.json$/, '');
    const install = workingTreeInstallKey(repo)!.slice(0, 12);
    expect(lines).toEqual([
      `[tsc-gate] typecheck baseline-cache miss ${key.slice(0, 12)} installKey ${install}`,
      `[tsc-gate] typecheck baseline-cache hit ${key.slice(0, 12)} installKey ${install}`,
    ]);
  });

  test('verdict inputs are identical with and without the cache', () => {
    const cached = readMergeBaseDiagnostics('HEAD', COMMAND, repo, makeRun({ runs: 0 }), { dir: cacheDir });
    const viaHit = readMergeBaseDiagnostics('HEAD', COMMAND, repo, makeRun({ runs: 0 }), { dir: cacheDir });
    const uncached = readMergeBaseDiagnostics('HEAD', COMMAND, repo, makeRun({ runs: 0 }), { dir: cacheDir, env: { TSC_BASELINE_CACHE: '0' } });
    expect(viaHit).toEqual(uncached);
    expect(cached).toEqual(uncached);
  });

  test('TSC_BASELINE_CACHE=0 neither reads nor writes', () => {
    const counter = { runs: 0 };
    const env = { TSC_BASELINE_CACHE: '0' };
    readMergeBaseDiagnostics('HEAD', COMMAND, repo, makeRun(counter), { dir: cacheDir, env });
    readMergeBaseDiagnostics('HEAD', COMMAND, repo, makeRun(counter), { dir: cacheDir, env });
    expect(counter.runs).toBe(2);
    expect(jsonFiles()).toHaveLength(0);
  });

  test('changed tsconfig or lock hash misses', () => {
    const contents: Record<string, string> = { 'tsconfig.gate.json': 'gate-a', 'tsconfig.json': 'root-a', 'bun.lock': 'lock-a' };
    const keyFor = (overrides: Record<string, string>, command = COMMAND, tscVersion = '5.0.0') =>
      computeBaselineCacheKey('HEAD', command, repo, {
        git: (args) => {
          if (args[0] === 'rev-parse') return Buffer.from('a'.repeat(40));
          const file = args[1]!.slice(args[1]!.indexOf(':') + 1);
          const content = { ...contents, ...overrides }[file];
          if (content === undefined) throw new Error('absent');
          return Buffer.from(content);
        },
        tscVersion: () => tscVersion,
      });
    const baseline = keyFor({});
    expect(baseline).toMatch(/^[0-9a-f]{64}$/);
    expect(keyFor({})).toBe(baseline);
    expect(keyFor({ 'tsconfig.json': 'root-b' })).not.toBe(baseline);
    expect(keyFor({ 'tsconfig.gate.json': 'gate-b' })).not.toBe(baseline);
    expect(keyFor({ 'bun.lock': 'lock-b' })).not.toBe(baseline);
    expect(keyFor({ 'apps/pwa/tsconfig.json': 'pwa' })).not.toBe(baseline);
    expect(keyFor({}, 'bunx tsc --noEmit -p apps/pwa/tsconfig.json')).not.toBe(baseline);
    expect(keyFor({}, COMMAND, '5.1.0')).not.toBe(baseline);
  });

  test('changed base commit content misses end to end', () => {
    const counter = { runs: 0 };
    readMergeBaseDiagnostics('HEAD', COMMAND, repo, makeRun(counter), { dir: cacheDir });
    writeFileSync(join(repo, 'bun.lock'), 'lock-2\n');
    git(['commit', '-q', '-am', 'lock']);
    readMergeBaseDiagnostics('HEAD', COMMAND, repo, makeRun(counter), { dir: cacheDir });
    expect(counter.runs).toBe(2);
    expect(jsonFiles()).toHaveLength(2);
  });

  test('same base with a different working-tree bun.lock misses the cache', () => {
    const counter = { runs: 0 };
    const lines: string[] = [];
    readMergeBaseDiagnostics('HEAD', COMMAND, repo, makeRun(counter), { dir: cacheDir, log: (message) => lines.push(message) });
    // 작업 트리의 «깔린 판»만 바꾼다 — base 커밋(sha ⊕ 설정 해시)은 그대로다.
    writeFileSync(join(repo, 'bun.lock'), 'lock-1-installed-differently\n');
    readMergeBaseDiagnostics('HEAD', COMMAND, repo, makeRun(counter), { dir: cacheDir, log: (message) => lines.push(message) });
    expect(counter.runs).toBe(2);
    expect(jsonFiles()).toHaveLength(2);
    const installKeys = lines.map((line) => line.match(/installKey ([0-9a-f]{12})$/)?.[1]);
    expect(installKeys).toHaveLength(2);
    expect(installKeys.every(Boolean)).toBe(true);
    expect(installKeys[0]).not.toBe(installKeys[1]);
  });

  test('working-tree install key: root bun.lock read failure disables, apps/pwa/bun.lock read failure folds to absent', () => {
    const eacces = (): Buffer => { throw Object.assign(new Error('EACCES'), { code: 'EACCES' }); };
    expect(workingTreeInstallKey(repo, { readInstallFile: (path) => (path.endsWith(join('apps', 'pwa', 'bun.lock')) ? Buffer.from('pwa') : eacces()) })).toBeUndefined();
    const rootOnly = workingTreeInstallKey(repo, { readInstallFile: (path) => (path.endsWith(join('apps', 'pwa', 'bun.lock')) ? eacces() : Buffer.from('root')) });
    expect(rootOnly).toMatch(/^[0-9a-f]{64}$/);
    const withPwa = workingTreeInstallKey(repo, { readInstallFile: (path) => Buffer.from(path.endsWith(join('apps', 'pwa', 'bun.lock')) ? 'pwa' : 'root') });
    expect(withPwa).toMatch(/^[0-9a-f]{64}$/);
    expect(withPwa).not.toBe(rootOnly);
  });

  test('unreadable working-tree bun.lock disables the cache', () => {
    const counter = { runs: 0 };
    const lines: string[] = [];
    rmSync(join(repo, 'bun.lock'));
    readMergeBaseDiagnostics('HEAD', COMMAND, repo, makeRun(counter), { dir: cacheDir, log: (message) => lines.push(message) });
    readMergeBaseDiagnostics('HEAD', COMMAND, repo, makeRun(counter), { dir: cacheDir, log: (message) => lines.push(message) });
    expect(counter.runs).toBe(2);
    expect(jsonFiles()).toHaveLength(0);
    // 키를 못 만들면 hit/miss 줄 자체가 안 찍힌다 — 캐시가 꺼진 것이다.
    expect(lines).toHaveLength(0);
  });

  test('unavailable baseline is not stored', () => {
    const counter = { runs: 0 };
    const failed = readMergeBaseDiagnostics('HEAD', COMMAND, repo, makeRun(counter, false), { dir: cacheDir });
    expect('unavailable' in failed).toBe(true);
    expect(jsonFiles()).toHaveLength(0);

    rmSync(join(repo, 'node_modules'), { recursive: true });
    const noModules = readMergeBaseDiagnostics('HEAD', COMMAND, repo, makeRun(counter), { dir: cacheDir });
    expect('unavailable' in noModules).toBe(true);
    expect(jsonFiles()).toHaveLength(0);
  });

  test('corrupt cache file re-measures', () => {
    const counter = { runs: 0 };
    readMergeBaseDiagnostics('HEAD', COMMAND, repo, makeRun(counter), { dir: cacheDir });
    const file = join(cacheDir, jsonFiles()[0]!);
    writeFileSync(file, '{not json');
    const lines: string[] = [];
    const again = readMergeBaseDiagnostics('HEAD', COMMAND, repo, makeRun(counter), { dir: cacheDir, log: (message) => lines.push(message) });
    expect(counter.runs).toBe(2);
    expect('diagnostics' in again && again.diagnostics).toHaveLength(2);
    expect(lines[0]).toMatch(/baseline-cache miss [0-9a-f]{12} installKey [0-9a-f]{12}$/);
    expect(JSON.parse(readFileSync(file, 'utf8')).diagnostics).toHaveLength(2);
  });

  test('cache store failure never blocks the result', () => {
    const blocker = join(cacheDir, 'blocker');
    writeFileSync(blocker, 'a file where a directory is expected');
    const counter = { runs: 0 };
    const result = readMergeBaseDiagnostics('HEAD', COMMAND, repo, makeRun(counter), { dir: join(blocker, 'nested') });
    expect('diagnostics' in result && result.diagnostics).toHaveLength(2);
  });

  test('stored diagnostics carry the placeholder and only the newest entries are kept', () => {
    const diagnostics = toPlaceholderPaths([{ file: '/wt/src/a.ts', line: `/wt/src/a.ts(1,1): error TS6059: rootDir '/wt'`, code: 'TS6059' }], '/wt');
    expect(diagnostics[0]!.line).toContain(`rootDir '${ROOT_PLACEHOLDER}'`);
    expect(diagnostics[0]!.file).toBe(`${ROOT_PLACEHOLDER}/src/a.ts`);

    for (let index = 0; index < 4; index += 1) {
      expect(storeBaselineCache(`key-${index}`, COMMAND, diagnostics, { dir: cacheDir })).toBe(true);
      const past = new Date(Date.now() - (10_000 - index * 1_000));
      utimesSync(join(cacheDir, `key-${index}.json`), past, past);
    }
    expect(storeBaselineCache('key-4', COMMAND, diagnostics, { dir: cacheDir, maxEntries: 3 })).toBe(true);
    expect(jsonFiles().length).toBeLessThanOrEqual(BASELINE_CACHE_MAX_ENTRIES);
    expect(jsonFiles().sort()).toEqual(['key-2.json', 'key-3.json', 'key-4.json']);
    expect(lookupBaselineCache('key-4', { dir: cacheDir })).toEqual({ result: 'hit', diagnostics });
    expect(lookupBaselineCache('key-0', { dir: cacheDir })).toEqual({ result: 'miss' });
  });
});

  test('PWA dependency marker is a single quoted word so worktree paths still fold', () => {
    // readMergeBaseDiagnostics 는 pwaCheck 명령에 마커를 붙인 cacheCommand 로 키를 계산한다.
    // 마커가 인용되지 않으면 normalizeCommand 가 반정(원문 반환)해서 트리 경로가 키에 남는다 —
    // 운영에서 같은 base·다른 worktree 의 hit 가 0 이었던 원인(7716… vs ab62… 실측 2026-12-08).
    const options = {
      git: (args: string[]) => Buffer.from(args[0] === 'rev-parse' ? 'a'.repeat(40) : 'same config'),
      readInstallFile: () => Buffer.from('same install'),
      tscVersion: () => '5.0.0',
    };
    const marker = "'[with PWA dependencies]'";
    const command = (root: string) => `'/usr/bin/bun' '${root}/node_modules/@typescript/native-preview/bin/tsgo' --noEmit -p ${root}/apps/pwa/tsconfig.json`;
    const first = computeBaselineCacheKey('HEAD', `${command(repo)} ${marker}`, repo, options);
    const second = computeBaselineCacheKey('HEAD', `${command(cacheDir)} ${marker}`, cacheDir, options);
    expect(first).toMatch(/^[0-9a-f]{64}$/);
    expect(second).toBe(first);
  });
