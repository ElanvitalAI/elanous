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
