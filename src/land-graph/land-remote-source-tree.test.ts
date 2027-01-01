import { test, expect } from 'bun:test';
import { existsSync, mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { spawnSync } from 'node:child_process';
import { liveRemoteIo, loadLandChecksPolicy, parseLandChecksPolicy, runRemoteCheck, resultLine, type RemoteIo } from './land-checks-remote';

const dirs = 'source/elanous-agent:source/elanous-ready';
const sha = 'a'.repeat(40);
for (const kind of ['tsc', 'isolation'] as const) {
  for (const present of [[], ['source/elanous-ready'], ['source/elanous-agent', 'source/elanous-ready']]) {
    test(`${kind} source selection ${present.join(',') || 'none'}`, () => {
      const home = mkdtempSync(join(tmpdir(), 'land-source-'));
      try {
        for (const dir of present) mkdirSync(join(home, dir), { recursive: true });
        const r = spawnSync('bash', [resolve(`scripts/land/${kind}-remote.sh`), '1', sha, sha, '-'], {
          env: { ...process.env, HOME: home, ELN_LAND_SRC_DIRS: dirs }, encoding: 'utf8', timeout: 10000,
        });
        expect(r.status).toBe(2);
        if (!present.length) expect(r.stdout).toContain(`reason=no-source-tree:${dirs}`);
        else {
          expect(r.stdout).toContain(`src=${join(home, present[0]!)}`);
          expect(r.stdout).not.toContain('no-source-tree');
        }
      } finally { rmSync(home, { recursive: true, force: true }); }
    });
  }
}
test('policy travels to both checks and the source survives result formatting', () => {
  const policy = loadLandChecksPolicy();
  for (const kind of ['tsc', 'isolation'] as const) {
    let args: string[] = [];
    const io: RemoteIo = { createBundle: () => null, copy: () => false, ssh: (_h, a) => { args = a; return { status: 0, stdout: `${kind === 'tsc' ? 'TSC' : 'ISOLATION'}_PREFLIGHT result=passed src=/home/worker/source/elanous-ready\n`, stderr: '' }; }, removeLocal: () => {}, now: () => 0 };
    const r = runRemoteCheck(kind, { pr: '1', main: sha, head: sha, tree: '.', hosts: ['host'] }, io, policy);
    expect(args[4]).toBe(dirs);
    expect(resultLine(kind, r, sha, sha, [])).toContain('src=/home/worker/source/elanous-ready');
  }
});

test('second candidate runs isolation with a real git tree', () => {
  const home = mkdtempSync(join(tmpdir(), 'land-measure-'));
  try {
    const repo = join(home, 'source/elanous-ready');
    mkdirSync(join(repo, 'scripts/land'), { recursive: true });
    mkdirSync(join(repo, 'graphs/policies'), { recursive: true });
    writeFileSync(join(repo, 'fixture.txt'), 'isolation fixture\n');
    mkdirSync(join(home, '.bun/bin'), { recursive: true });
    writeFileSync(join(home, '.bun/bin/bun'), `#!/bin/bash
if [[ "$1" = install ]]; then mkdir -p node_modules/typescript; echo '{}' > node_modules/typescript/package.json; fi
exit 0
`, { mode: 0o755 });
    const git = (...args: string[]) => {
      const r = spawnSync('git', ['-C', repo, ...args], { encoding: 'utf8' });
      if (r.status !== 0) throw new Error(r.stderr);
      return r.stdout.trim();
    };
    git('init', '-q'); git('config', 'user.name', 'test'); git('config', 'user.email', 'test@example.invalid');
    git('add', '.'); git('commit', '-qm', 'fixture');
    const commit = git('rev-parse', 'HEAD');
    for (const kind of ['isolation'] as const) {
      const r = spawnSync('bash', [resolve(`scripts/land/${kind}-remote.sh`), '1', commit, commit, '-'], {
        env: { ...process.env, HOME: home, PATH: `${home}/.bun/bin:${process.env.PATH}`, ELN_LAND_SRC_DIRS: dirs }, encoding: 'utf8', timeout: 20000,
      });
      expect({ status: r.status, stdout: r.stdout }).toEqual({ status: 0, stdout: expect.stringContaining('ISOLATION_PREFLIGHT result=passed') });
      expect(r.stdout).toContain(`src=${repo}`);
    }
  } finally { rmSync(home, { recursive: true, force: true }); }
});

test('second candidate runs the real radius and detects a new type error', () => {
  const home = mkdtempSync(join(tmpdir(), 'land-real-radius-'));
  try {
    const repo = join(home, 'source/elanous-ready');
    mkdirSync(join(home, 'source'), { recursive: true });
    const clone = spawnSync('git', ['clone', '--quiet', '--shared', resolve('.'), repo], { encoding: 'utf8', timeout: 120000 });
    if (clone.status !== 0) throw new Error(`clone: ${clone.stderr}`);
    const git = (...args: string[]) => {
      const r = spawnSync('git', ['-C', repo, ...args], { encoding: 'utf8', timeout: 120000 });
      if (r.status !== 0) throw new Error(`git ${args.join(' ')}: ${r.stderr}`);
      return r.stdout.trim();
    };
    git('config', 'user.name', 'test'); git('config', 'user.email', 'test@example.invalid');
    writeFileSync(join(repo, 'tsconfig.json'), JSON.stringify({ compilerOptions: { strict: true, skipLibCheck: true, types: [] }, files: ['src/land-radius-fixture.ts'] }));
    writeFileSync(join(repo, 'src/land-radius-fixture.ts'), 'export const fixture: number = 1;\n');
    git('add', 'tsconfig.json', 'src/land-radius-fixture.ts'); git('commit', '-qm', 'fixture base');
    const main = git('rev-parse', 'HEAD');
    writeFileSync(join(repo, 'src/land-radius-fixture.ts'), 'export const fixture: number = "broken";\n');
    writeFileSync(join(repo, 'tsconfig.json'), `${readFileSync(join(repo, 'tsconfig.json'), 'utf8')}\n`);
    git('add', 'tsconfig.json', 'src/land-radius-fixture.ts'); git('commit', '-qm', 'fixture error');
    const head = git('rev-parse', 'HEAD');
    mkdirSync(join(home, '.bun/bin'), { recursive: true });
    writeFileSync(join(home, '.bun/bin/bun'), `#!/bin/bash\nif [ "$1" = install ]; then ln -s ${JSON.stringify(resolve('node_modules'))} node_modules; exit $?; fi\nexec ${JSON.stringify(process.execPath)} "$@"\n`, { mode: 0o755 });
    const r = spawnSync('bash', [resolve('scripts/land/tsc-remote.sh'), '1', head, main, '-'], {
      env: { ...process.env, HOME: home, ELN_LAND_SRC_DIRS: dirs, ELANOUS_TSC_SLOTS: '0' }, encoding: 'utf8', timeout: 120000,
    });
    expect({ status: r.status, stdout: r.stdout, stderr: r.stderr }).toEqual({
      status: 1, stdout: expect.stringContaining('TSC_PREFLIGHT result=failed'), stderr: expect.any(String),
    });
    expect(r.stdout).toContain('TS2322');
    expect(r.stdout).toContain(`src=${repo}`);
    console.log(r.stdout.trim());
  } finally { rmSync(home, { recursive: true, force: true }); }
}, 180000);

test('radius independently chooses in policy order and fails closed when absent', () => {
  const home = mkdtempSync(join(tmpdir(), 'land-radius-'));
  try {
    const main = spawnSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8' }).stdout.trim();
    const check = () => spawnSync(process.execPath, [resolve('scripts/land/tsc-radius.ts'), 'check', '--main', main, '--head', main], {
      env: { ...process.env, HOME: home, ELN_LAND_SRC_DIRS: dirs }, encoding: 'utf8', timeout: 20000,
    });
    const absent = check();
    expect(absent.status).toBe(2); expect(absent.stdout).toContain(`reason=no-source-tree:${dirs}`);
    mkdirSync(join(home, 'source/elanous-ready'), { recursive: true });
    const second = check();
    expect(second.status).toBe(0); expect(second.stdout).toContain(`src=${join(home, 'source/elanous-ready')}`);
    mkdirSync(join(home, 'source/elanous-agent'), { recursive: true });
    const first = check();
    expect(first.status).toBe(0); expect(first.stdout).toContain(`src=${join(home, 'source/elanous-agent')}`);
  } finally { rmSync(home, { recursive: true, force: true }); }
});

test('SSH transports the exact value through its remote shell without expansion', () => {
  const dir = mkdtempSync(join(tmpdir(), 'land-ssh-'));
  const path = process.env.PATH;
  try {
    writeFileSync(join(dir, 'ssh'), '#!/bin/sh\nfor last do :; done\nexec /bin/sh -c "$last"\n', { mode: 0o755 });
    const script = join(dir, 'stdin.sh');
    writeFileSync(script, 'printf "%s\\n" "$ELN_LAND_SRC_DIRS"\n');
    process.env.PATH = `${dir}:${path}`;
    const malicious = `folder/' ; touch ${dir}/injected ; echo 'x`;
    const r = liveRemoteIo(loadLandChecksPolicy()).ssh('host', ['1', sha, sha, '-', malicious], script, 5000);
    expect(r.status).toBe(0); expect(r.stdout).toBe(`${malicious}\n`); expect(existsSync(join(dir, 'injected'))).toBe(false);
  } finally { process.env.PATH = path; rmSync(dir, { recursive: true, force: true }); }
});

test('empty, missing and unsafe policy candidates are rejected', () => {
  const text = readFileSync('graphs/policies/land-checks-remote.yaml', 'utf8');
  const original = 'source_dirs: [source/elanous-agent, source/elanous-ready]';
  for (const replacement of ['source_dirs: []', 'source_dirs: [../escape]', 'source_dirs: ["x;touch-pwned"]', 'other: value']) {
    expect(() => parseLandChecksPolicy(text.replace(original, replacement))).toThrow('land_remote.source_dirs');
  }
});

test('no source reason survives the remote runner and missing configuration is not hidden', () => {
  const policy = loadLandChecksPolicy();
  for (const kind of ['tsc', 'isolation'] as const) {
    const prefix = kind === 'tsc' ? 'TSC' : 'ISOLATION';
    const io: RemoteIo = { createBundle: () => null, copy: () => false, ssh: () => ({ status: 2, stdout: `${prefix}_PREFLIGHT result=unmeasured reason=no-source-tree:${dirs}\n`, stderr: '' }), removeLocal: () => {}, now: () => 0 };
    const r = runRemoteCheck(kind, { pr: '1', main: sha, head: sha, tree: '.', hosts: ['host'] }, io, policy);
    expect(resultLine(kind, r, sha, sha, [])).toContain(`reason=no-source-tree:${dirs}`);
    const home = mkdtempSync(join(tmpdir(), 'land-empty-'));
    try {
      const bundle = join(home, 'bundle'); writeFileSync(bundle, 'fixture');
      const result = spawnSync('bash', [resolve(`scripts/land/${kind}-remote.sh`), '1', sha, sha, bundle], { env: { ...process.env, HOME: home, ELN_LAND_SRC_DIRS: '' }, encoding: 'utf8' });
      expect(result.status).toBe(2); expect(result.stdout.trim().split('\n')).toHaveLength(1);
      expect(result.stdout).toContain('reason=no-source-tree:'); expect(existsSync(bundle)).toBe(false);
    } finally { rmSync(home, { recursive: true, force: true }); }
  }
});

// 12-21: a host whose fresh install silently dropped a locked optional package (node-pty · TMPDIR on another filesystem)
// failed build-smoke with «Could not resolve» — the PR was judged RED on two hosts and GREEN on the rest.
for (const locked of [true, false]) {
  test(`fast build-smoke resolve failure of ${locked ? 'a locked package = host unmeasured' : 'an unlocked package = PR failed'}`, () => {
    const home = mkdtempSync(join(tmpdir(), 'land-hostenv-'));
    try {
      const repo = join(home, 'source/elanous-ready');
      mkdirSync(repo, { recursive: true });
      writeFileSync(join(repo, 'bun.lock'), locked ? '{\n  "packages": {\n    "left-out": ["left-out@1.1.0", "", {}, "sha512-x"],\n  }\n}\n' : '{}\n');
      const git = (...args: string[]) => {
        const r = spawnSync('git', ['-C', repo, ...args], { encoding: 'utf8' });
        if (r.status !== 0) throw new Error(r.stderr);
        return r.stdout.trim();
      };
      git('init', '-q'); git('config', 'user.name', 'test'); git('config', 'user.email', 'test@example.invalid');
      git('add', '.'); git('commit', '-qm', 'fixture');
      const commit = git('rev-parse', 'HEAD');
      mkdirSync(join(home, '.bun/bin'), { recursive: true });
      writeFileSync(join(home, '.bun/bin/bun'), `#!/bin/bash
if [[ "$1" = install ]]; then mkdir -p node_modules/typescript; echo '{}' > node_modules/typescript/package.json
  # The script starts a terminal before the fast checks: node-pty is here, another package was left out.
  mkdir -p node_modules/node-pty; echo 'exports.spawn = () => ({ onExit: done => done({ exitCode: 0 }) });' > node_modules/node-pty/index.js; exit 0; fi
if [[ "$1" = build ]]; then echo 'error: Could not resolve: "left-out". Maybe you need to "bun install"?'; exit 1; fi
exit 0
`, { mode: 0o755 });
      const r = spawnSync('bash', [resolve('scripts/land/tsc-remote.sh'), '1', commit, commit, '-', 'fast'], {
        env: { ...process.env, HOME: home, ELN_LAND_SRC_DIRS: dirs }, encoding: 'utf8', timeout: 20000,
      });
      if (locked) {
        expect({ status: r.status, stdout: r.stdout }).toEqual({ status: 2, stdout: expect.stringContaining('TSC_PREFLIGHT result=unmeasured reason=host-install-incomplete:left-out') });
        expect(r.stdout).not.toContain('TSC_ERR');
      } else {
        expect({ status: r.status, stdout: r.stdout }).toEqual({ status: 1, stdout: expect.stringContaining('TSC_PREFLIGHT result=failed reason=build-smoke') });
      }
    } finally { rmSync(home, { recursive: true, force: true }); }
  });
}

// TSC-FOCUSED-MAIN-BASELINE (MAIN-RED-NO-STALL · 대표 12-21): the fast focused step judges «new vs main» only. 11:00Z #49168·#49250 parked
// «Infrastructure retry exhausted» on the RED main's own failing test. Scenes: main shares the failure → passes on to the next step;
// a failure main lacks → failed; main unreadable → failed (never a guessed pass).
// Real git, real bun, the script's own choice of tests and the real comparer: only the install, the build and the type check are stand-ins.
for (const scene of ['shared', 'recap', 'new', 'same-name', 'main-unmeasured', 'main-cut', 'head-cut'] as const) {
  test(`fast focused failure vs main: ${scene}`, () => {
    const home = mkdtempSync(join(tmpdir(), 'land-focused-base-'));
    try {
      const repo = join(home, 'source/elanous-ready');
      const put = (file: string, text: string) => { mkdirSync(join(repo, file, '..'), { recursive: true }); writeFileSync(join(repo, file), text); };
      const git = (...args: string[]) => {
        const r = spawnSync('git', ['-C', repo, ...args], { encoding: 'utf8' });
        if (r.status !== 0) throw new Error(r.stderr);
        return r.stdout.trim();
      };
      const commit = () => { git('add', '.'); git('commit', '-qm', 'fixture'); return git('rev-parse', 'HEAD'); };
      const HEAD = "import { expect, test } from 'bun:test';\n", bad = (name: string) => `test('${name}', () => expect(1).toBe(2));\n`;
      const leaves = "test('leaves', () => { console.log('Ran 2 tests across 2 files. [1ms]'); process.exit(1); });\n"; // the run is cut, its summary faked
      const many = Array.from({ length: 30 }, (_, i) => `test('ok ${i}', () => {});\n`).join('');
      put('bun.lock', '{}\n');
      put('src/kit/smart-merge/repair-lane.ts', "export const focusedTests = (_: string, files: string[]) => files.filter(f => f.endsWith('.test.ts')).sort();\n");
      put('test/a.test.ts', HEAD + (scene === 'main-unmeasured' ? "process.kill(process.pid, 'SIGKILL');\n" : bad('shared')));
      put('test/b.test.ts', HEAD + (scene === 'main-cut' ? leaves : "test('fine', () => {});\n"));
      git('init', '-q'); git('config', 'user.name', 'test'); git('config', 'user.email', 'test@example.invalid');
      const main = commit();
      put('test/a.test.ts', HEAD + bad('shared') + (scene === 'new' ? bad('brand new') : '') + '// changed\n');
      put('test/b.test.ts', HEAD + "test('fine', () => {});\n" + (({ 'same-name': bad('shared'), recap: many, 'head-cut': leaves } as Record<string, string>)[scene] ?? '') + '// changed\n');
      const head = commit();
      mkdirSync(join(home, '.bun/bin'), { recursive: true });
      writeFileSync(join(home, '.bun/bin/node'), '#!/bin/bash\nexit 0\n', { mode: 0o755 });
      writeFileSync(join(home, '.bun/bin/bun'), `#!/bin/bash
unset CLAUDECODE AGENT REPL_ID
case "$1" in
install) mkdir -p node_modules/typescript; echo '{}' > node_modules/typescript/package.json;;
build) ;;
scripts/land/compare-failures.ts) shift; exec '${process.execPath}' '${resolve('scripts/land/compare-failures.ts')}' "$@";;
scripts/land/tsc-radius.ts) echo 'TSC_PREFLIGHT result=passed radius=fixture';;
test) [ "$2" = scripts/ratchets/always-ratchets.test.ts ] || exec '${process.execPath}' "$@";;
*) exec '${process.execPath}' "$@";;
esac
`, { mode: 0o755 });
      const r = spawnSync('bash', [resolve('scripts/land/tsc-remote.sh'), '1', head, main, '-', 'fast'], {
        env: { ...process.env, HOME: home, ELN_LAND_SRC_DIRS: dirs }, encoding: 'utf8', timeout: 20000,
      });
      if (scene === 'shared' || scene === 'recap') {
        expect({ status: r.status, stdout: r.stdout }).toEqual({ status: 0, stdout: expect.stringContaining('TSC_PREFLIGHT result=passed fast=complete') });
        expect(r.stdout).toContain('TSC_NOTE focused preexisting-only: 1 failure(s) also on main');
      } else {
        expect({ status: r.status, stdout: r.stdout }).toEqual({ status: 1, stdout: expect.stringContaining('TSC_PREFLIGHT result=failed reason=focused') });
        if (scene === 'new') expect(r.stdout).toContain('TSC_ERR FOCUSED_NEW test/a.test.ts > brand new');
        if (scene === 'same-name') expect(r.stdout).toContain('TSC_ERR FOCUSED_NEW test/b.test.ts > shared');
        if (scene === 'main-cut') expect(r.stdout).toContain('TSC_ERR FOCUSED_UNKNOWN test/a.test.ts > shared');
        if (scene === 'head-cut') expect(r.stdout).toContain('TSC_ERR FOCUSED_UNKNOWN the run did not reach its end');
      }
    } finally { rmSync(home, { recursive: true, force: true }); }
  });
}
