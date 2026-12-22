import { expect, test } from 'bun:test';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import { createRailInstallDevice, preserveDirtyRailCheckout, RAIL_EDGE_CHECKOUT } from '../../../kit/stage-ledger/rail-world-install.js';
import { resolveHandWorkRoots } from '../../../instance/work-root.js';
import { spawnElanous } from '../../../instance/spawn-elanous.js';
import { aggregateGateTestShards } from '../../../self-dev/shard-aggregate.js';

test('shard diagnostics do not register nested failure output as another test', () => {
  const oldFile = 'test/old.test.ts';
  const newFile = 'test/new.test.ts';
  const old = `<testsuite file="${oldFile}" tests="1"><testcase file="${oldFile}" name="old"><failure message="old failure"/></testcase></testsuite>`;
  const added = `<testsuite file="${newFile}" tests="1"><testcase file="${newFile}" name="outer"><failure message="nested output">${oldFile}:\n(pass) old\n(fail) old\n2 fail</failure></testcase></testsuite>`;
  const result = aggregateGateTestShards([{ id: 's', files: [oldFile, newFile], plannedRssMb: 0, plannedSeconds: 0 }], [{
    shardId: 's', attempt: 1, currentExitCode: 1, baselineExitCode: 1, baselineFiles: [oldFile],
    currentJUnit: `<testsuites>${old}${added}</testsuites>`, baselineJUnit: `<testsuites>${old}</testsuites>`,
  }]);
  expect(result.report?.failures.map(({ name, attribution }) => [name, attribution])).toEqual([
    [`${oldFile} > old`, 'preexisting'], [`${newFile} > outer`, 'introduced'],
  ]);
});

test('rail-now does not contain the retired dirty-checkout shell patch', () => {
  const script = readFileSync(join(import.meta.dir, '../../../../scripts/ops/rail-now.sh'), 'utf8');
  expect(script).not.toContain('RAIL-EDGE-DIRTY-1207');
});

test('hand child spawn refuses a cwd inside the rail checkout', () => {
  const cwd = join(homedir(), RAIL_EDGE_CHECKOUT, 'nested');
  expect(() => spawnElanous([], { cwd, stateDir: tmpdir(), env: { ...process.env, ELANOUS_TRACK: 'HAND-07' } }))
    .toThrow('hand cwd refused');
});

function fixture() {
  const home = mkdtempSync(join(tmpdir(), 'rail-dirty-'));
  const checkout = join(home, RAIL_EDGE_CHECKOUT);
  mkdirSync(checkout, { recursive: true });
  const git = (...args: string[]) => execFileSync('git', ['-C', checkout, ...args], { encoding: 'utf8' });
  git('init', '-q', '-b', 'main');
  git('config', 'user.email', 'sim@example.invalid');
  git('config', 'user.name', 'sim');
  writeFileSync(join(checkout, 'staged'), 'before\n');
  writeFileSync(join(checkout, 'unstaged'), 'before\n');
  git('add', '.');
  git('commit', '-qm', 'base');
  const run = async (argv: readonly [string, ...string[]]) => execFileSync(argv[0], argv.slice(1), {
    encoding: 'utf8', env: { ...process.env, HOME: home }, stdio: ['ignore', 'pipe', 'pipe'],
  });
  return { home, checkout, git, run };
}

test('preserves staged and unstaged changes before reset, leaving untracked files alone', async () => {
  const f = fixture();
  try {
    writeFileSync(join(f.checkout, 'staged'), 'staged change\n');
    f.git('add', 'staged');
    writeFileSync(join(f.checkout, 'unstaged'), 'unstaged change\n');
    writeFileSync(join(f.checkout, 'untracked'), 'keep\n');
    const patch = await preserveDirtyRailCheckout(f.run, f.checkout);
    expect(patch).toBeDefined();
    const content = readFileSync(patch!, 'utf8');
    expect(content).toContain('+staged change');
    expect(content).toContain('+unstaged change');
    expect(f.git('apply', '--check', patch!)).toBe('');
    expect(f.git('status', '--porcelain', '--untracked-files=no')).toBe('');
    expect(readFileSync(join(f.checkout, 'untracked'), 'utf8')).toBe('keep\n');
    expect(await preserveDirtyRailCheckout(f.run, f.checkout)).toBeUndefined();
    writeFileSync(join(f.checkout, 'staged'), 'second change\n');
    const secondPatch = await preserveDirtyRailCheckout(f.run, f.checkout);
    expect(secondPatch).toBeDefined();
    expect(secondPatch).not.toBe(patch);
    expect(readFileSync(patch!, 'utf8')).toContain('+staged change');
    expect(readFileSync(secondPatch!, 'utf8')).toContain('+second change');
  } finally { rmSync(f.home, { recursive: true, force: true }); }
});

test('device saves a dirty checkout before installing the pinned revision', async () => {
  const f = fixture();
  try {
    const previous = f.git('rev-parse', 'HEAD').trim();
    writeFileSync(join(f.checkout, 'staged'), 'target revision\n');
    f.git('add', 'staged');
    f.git('commit', '-qm', 'target');
    const sha = f.git('rev-parse', 'HEAD').trim();
    f.git('checkout', '-q', '--detach', previous);
    writeFileSync(join(f.checkout, 'staged'), 'device change\n');
    const calls: string[] = [];
    const install = createRailInstallDevice('local', undefined, {
      origin: async () => f.checkout,
      async run(_host, argv) {
        calls.push(argv[0]);
        if (argv[0] === 'bun' || argv[0] === 'env') return '';
        if (argv[0] === 'eln') return `version ${sha}`;
        return execFileSync(argv[0], argv.slice(1), { cwd: f.home, env: { ...process.env, HOME: f.home }, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
      },
    });
    const result = await install({ host: 'remote', sha, env: {} });
    expect(result.ok).toBe(true);
    expect(result.installedSha).toBe(sha);
    expect(f.git('rev-parse', 'HEAD').trim()).toBe(sha);
    expect(readFileSync(join(f.checkout, 'staged'), 'utf8')).toBe('target revision\n');
    expect(readFileSync(result.patchPath!, 'utf8')).toContain('+device change');
    expect(f.git('status', '--porcelain', '--untracked-files=no')).toBe('');
    expect(calls).toContain('env');
  } finally { rmSync(f.home, { recursive: true, force: true }); }
});

test('device aborts before checkout and installation when patch storage fails', async () => {
  const f = fixture();
  try {
    const sha = f.git('rev-parse', 'HEAD').trim();
    writeFileSync(join(f.checkout, 'staged'), 'keep dirty\n');
    const calls: string[] = [];
    const install = createRailInstallDevice('local', undefined, {
      origin: async () => f.checkout,
      async run(_host, argv) {
        calls.push(argv.join(' '));
        if (argv[0] === 'sh') throw new Error('patch storage failed');
        return execFileSync(argv[0], argv.slice(1), { cwd: f.home, env: { ...process.env, HOME: f.home }, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
      },
    });
    const result = await install({ host: 'remote', sha, env: {} });
    expect(result.ok).toBe(false);
    expect(result.detail).toBe('rail dirty checkout preservation failed; save its changes and retry');
    expect(calls.some(call => call.includes(' checkout '))).toBe(false);
    expect(calls.some(call => call.startsWith('bun ') || call.startsWith('env '))).toBe(false);
    expect(readFileSync(join(f.checkout, 'staged'), 'utf8')).toBe('keep dirty\n');
  } finally { rmSync(f.home, { recursive: true, force: true }); }
});

test('hand workspace refuses the checkout and its symlink but permits a sibling', () => {
  const home = mkdtempSync(join(tmpdir(), 'rail-hand-'));
  try {
    const checkout = join(home, RAIL_EDGE_CHECKOUT);
    mkdirSync(join(checkout, 'nested'), { recursive: true });
    const link = join(home, 'alias');
    symlinkSync(checkout, link);
    const options = { seat: 'HAND', homeDir: home, hqRoot: home, needsWorkspace: () => true };
    expect(() => resolveHandWorkRoots({ ...options, cwd: checkout })).toThrow('hand cwd refused');
    expect(() => resolveHandWorkRoots({ ...options, cwd: join(link, 'nested') })).toThrow('hand cwd refused');
    const sibling = `${checkout}-other`;
    expect(resolveHandWorkRoots({ ...options, cwd: sibling })?.effectiveCwd).toBe(sibling);
    expect(resolveHandWorkRoots({ ...options, cwd: checkout, needsWorkspace: () => false })).toBeNull();
  } finally { rmSync(home, { recursive: true, force: true }); }
});

test('hand ignores an inherited work root inside the rail checkout and lands in its own seat folder', () => {
  // Inherited roots are kept only inside this seat's own workspace (work-root.ts `keep`); a root in the rail checkout is dropped.
  const home = mkdtempSync(join(tmpdir(), 'rail-inherited-'));
  try {
    const checkout = join(home, RAIL_EDGE_CHECKOUT);
    mkdirSync(checkout, { recursive: true });
    const roots = resolveHandWorkRoots({ seat: 'HAND-07', homeDir: home, hqRoot: join(home, 'hq'), cwd: home,
      env: { ELANOUS_WORK_ROOT: checkout }, needsWorkspace: () => true });
    expect(roots).not.toBeNull();
    expect(roots!.workRoot).toBe(join(home, 'hq', 'hands', 'HAND-07', 'work'));
    for (const path of [roots!.workRoot, roots!.effectiveCwd, roots!.env.ELANOUS_WORK_ROOT]) {
      expect(path === checkout || path.startsWith(`${checkout}/`)).toBe(false);
    }
  } finally { rmSync(home, { recursive: true, force: true }); }
});

test('tracked deletions without obstructions are saved and restored', async () => {
  const f = fixture();
  try {
    rmSync(join(f.checkout, 'staged'));
    const patch = await preserveDirtyRailCheckout(f.run, f.checkout);
    expect(readFileSync(patch!, 'utf8')).toContain('deleted file mode');
    expect(readFileSync(join(f.checkout, 'staged'), 'utf8')).toBe('before\n');
    expect(f.git('status', '--porcelain')).toBe('');
  } finally { rmSync(f.home, { recursive: true, force: true }); }
});

test('untracked files obstructing a tracked deletion are not overwritten', async () => {
  const f = fixture();
  try {
    rmSync(join(f.checkout, 'staged'));
    mkdirSync(join(f.checkout, 'staged'));
    writeFileSync(join(f.checkout, 'staged', 'untracked'), 'keep untracked\n');
    await expect(preserveDirtyRailCheckout(f.run, f.checkout)).rejects.toThrow();
    expect(readFileSync(join(f.checkout, 'staged', 'untracked'), 'utf8')).toBe('keep untracked\n');
    expect(f.git('status', '--porcelain')).toContain(' D staged');
  } finally { rmSync(f.home, { recursive: true, force: true }); }
});

test('staged rename with an untracked replacement cannot be reset destructively', async () => {
  const f = fixture();
  try {
    f.git('mv', 'staged', 'renamed');
    writeFileSync(join(f.checkout, 'staged'), 'untracked replacement\n');
    await expect(preserveDirtyRailCheckout(f.run, f.checkout)).rejects.toThrow();
    expect(readFileSync(join(f.checkout, 'staged'), 'utf8')).toBe('untracked replacement\n');
    expect(f.git('status', '--porcelain')).toContain('R  staged -> renamed');
  } finally { rmSync(f.home, { recursive: true, force: true }); }
});

test('overlapping staged and unstaged changes are refused without reset', async () => {
  const f = fixture();
  try {
    writeFileSync(join(f.checkout, 'staged'), 'staged version\n');
    f.git('add', 'staged');
    writeFileSync(join(f.checkout, 'staged'), 'working version\n');
    const before = f.git('status', '--porcelain');
    await expect(preserveDirtyRailCheckout(f.run, f.checkout)).rejects.toThrow('overlapping staged and unstaged');
    expect(f.git('status', '--porcelain')).toBe(before);
    expect(readFileSync(join(f.checkout, 'staged'), 'utf8')).toBe('working version\n');
    expect(f.git('show', ':staged')).toBe('staged version\n');
  } finally { rmSync(f.home, { recursive: true, force: true }); }
});

test('patch creation failure leaves the checkout untouched', async () => {
  const f = fixture();
  try {
    writeFileSync(join(f.checkout, 'staged'), 'not lost\n');
    const before = f.git('status', '--porcelain');
    await expect(preserveDirtyRailCheckout(async argv => {
      if (argv[0] === 'sh') throw new Error('patch storage failed');
      return f.run(argv);
    }, f.checkout)).rejects.toThrow('patch storage failed');
    expect(f.git('status', '--porcelain')).toBe(before);
    expect(readFileSync(join(f.checkout, 'staged'), 'utf8')).toBe('not lost\n');
  } finally { rmSync(f.home, { recursive: true, force: true }); }
});
