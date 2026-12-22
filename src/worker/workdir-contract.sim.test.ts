import { openWorkspaceStore } from './capsule-workspace-store.js';
import { sweepWorkspaceGc, workspaceGcPolicy } from './capsule-workspace-gc.js';
// ELAN-WORKDIR-CONTRACT sims (대표 12-03 21:09 «엘란 워크트리당 디렉토리 계약 · 우주 고려»). Test universe (preload tmp root).
// Expectations are literals (paths built from the test's own dirs, codes and names written out) — never read from the YAML.
//   W1 test-universe parent → the child harness runs the parent's TREE eln, not the installed one first on PATH (12-03 gcp4
//      universe leak · red on main: argv[0] «eln» resolved through PATH to the installed launcher) · its shim dir is first on
//      PATH and stays first when the tree eln re-prepends its install bin at startup
//   W2 two bodies never share a worktree (a live body's path · an existing path) — typed refusal «worktree-shared»
//   W3 prod parent → the body stays prod (installed eln · operating state root · no --config-dir) · a prod contract on a
//      non-operating root and a test contract on the installed eln are refused «universe-mismatch»
//   W4 missing repo → refused with the typed reason «missing-repo», nothing started
//   W5 a capsule that failed by itself keeps its worktree for autopsy (marker) · swept after the max age · a done capsule is removed
//   W6 the body env holds only allowlisted names (no token / seat / api key leaks) · an extra name is refused «env-not-allowlisted»
import { afterEach, expect, test } from 'bun:test';
import { execFileSync, type ChildProcess } from 'node:child_process';
import { EventEmitter } from 'node:events';
import { chmodSync, existsSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { delimiter, join } from 'node:path';
import { prependElanousBinToPath } from '../instance/cli-bin.js';
import { createChildHarnessFleetDriver, realChildHarnessHost, type ChildHarnessHost } from './fleet-child-harness.js';
import { loadWorkerFleetPolicy, type FleetDriverPolicy } from './fleet.js';
import { elanWorkdirBody, resolveElanWorkdirContract, validateElanWorkdirContract } from './workdir-contract.js';
import { cleanupDirs, facts, POLICY, tmp, TREE } from './workdir-contract.sim.fixtures.js';

const savedPath = process.env.PATH;
afterEach(() => {
  process.env.PATH = savedPath;
  cleanupDirs();
});

const CH_POLICY = (runtimes: Record<string, string[]> = { eln: ['eln', 'agent', '--json', '{goal}'] }, def = 'eln'): FleetDriverPolicy => ({
  id: 'child-harness', label: 'child harness', contractKind: 'pane-agent', receives: ['cli'], operations: ['spawn', 'collect', 'stop'],
  collectTailLines: 5, defaultRuntime: def, runtimes,
  cost: { rssMb: null, minutes: null, source: 'test' }, workspaceDir: '.worktrees/capsule', salvageDir: '.worktrees/capsule-salvage',
});

/** A fake host: records argv/env, fake git (rev-parse → base0), the child answers one done end line. */
function fakeHost() {
  const starts: { argv: string[]; env: Record<string, string> }[] = [];
  const host: ChildHarnessHost = {
    git: (_cwd, args) => (args[0] === 'rev-parse' ? 'base0\n' : ''),
    start(argv, _cwd, env) {
      starts.push({ argv: [...argv], env: { ...(env ?? {}) } });
      const child = new EventEmitter() as EventEmitter & { stdout: EventEmitter; stderr: EventEmitter; kill: () => boolean };
      child.stdout = new EventEmitter(); child.stderr = new EventEmitter(); child.kill = () => true;
      setTimeout(() => { child.stdout.emit('data', Buffer.from('{"sessionId":"S","reply":"CHILD_HARNESS_END done ok"}\n')); child.emit('close', 0); }, 1);
      return child as unknown as ChildProcess;
    },
    rssBytes: () => null,
  };
  return { host, starts };
}

/** What the OS would execute for argv under env (an absolute bun + script → the script · a bare name → the PATH lookup). */
function executed(argv: readonly string[], env: Record<string, string>): string {
  const cmd = argv[0]!;
  if (cmd.startsWith('/')) return argv[1]?.endsWith('.mjs') ? argv[1] : cmd;
  // a host merging this process's env (the real host on main) looks the name up on the merged PATH
  const path = env.PATH ?? process.env.PATH ?? '';
  for (const d of path.split(delimiter)) if (d && existsSync(join(d, cmd))) return join(d, cmd);
  return `(not found: ${cmd})`;
}

function fakeInstall(): string {
  const root = tmp('wd-installed-');
  mkdirSync(join(root, 'bin'), { recursive: true });
  writeFileSync(join(root, 'bin', 'eln'), '#!/bin/sh\necho installed-eln\n');
  chmodSync(join(root, 'bin', 'eln'), 0o755);
  return root;
}

test('W1 test-universe parent → the child runs the TREE eln (not the installed eln first on PATH) · shim first · pinned', async () => {
  const installed = fakeInstall();
  process.env.PATH = `${join(installed, 'bin')}${delimiter}${savedPath ?? ''}`; // the gcp4 shape: the install bin first
  const { host, starts } = fakeHost();
  const d = createChildHarnessFleetDriver(host, { continueSettings: { maxContinues: 0, perTurnWallMs: 60_000 } });
  const s = await d.spawn({ goal: 'fix it', owner: 'TC', params: { repo: '/sim/repo-w1' } }, CH_POLICY(), () => {});
  await d.cleanup!(s.ref, CH_POLICY());
  const first = starts[0]!;
  expect(executed(first.argv, first.env)).toBe(join(TREE, 'bin', 'elanous.mjs'));
  expect(first.argv.slice(2, 4)).toEqual(['--config-dir', process.env.ELANOUS_STATE_DIR!]);
  expect(first.argv.slice(4)).toEqual(['agent', '--json', `fix it\n\n<!-- verify_how -->\n${loadWorkerFleetPolicy().brief!.verifyHow}\n<!-- /verify_how -->`]);
  // a tool inside the body that calls `eln` gets the shim — and the shim runs the tree
  const binDir = first.env.PATH!.split(delimiter)[0]!;
  expect(first.env.ELANOUS_ELN_BIN_DIR).toBe(binDir);
  expect(readFileSync(join(binDir, 'eln'), 'utf8')).toContain(`'${join(TREE, 'bin', 'elanous.mjs')}'`);
  expect(readFileSync(join(binDir, 'eln'), 'utf8')).not.toContain(installed);
  // the tree eln's startup re-prepends the install bin — the contract's dir stays first
  const env: NodeJS.ProcessEnv = { PATH: first.env.PATH, ELANOUS_ELN_BIN_DIR: binDir, ELANOUS_HOME: installed, HOME: '/home/sim' };
  prependElanousBinToPath(env, { scriptPath: join(TREE, 'bin', 'elanous.mjs') });
  expect(env.PATH!.split(delimiter)[0]).toBe(binDir);
  expect(env.PATH!.split(delimiter)).toContain(join(installed, 'bin'));
});

test('W2 two bodies never share a worktree — a live body\'s path or an existing path is refused «worktree-shared»', () => {
  const run = resolveElanWorkdirContract(facts(), POLICY);
  const a = elanWorkdirBody(run, 'cap-a');
  expect(a.body?.worktree).toBe('/src/tree/.worktrees/capsule/cap-a');
  const again = validateElanWorkdirContract(elanWorkdirBody(run, 'cap-a'), { scope: 'body', policy: POLICY, liveWorktrees: ['/src/tree/.worktrees/capsule/cap-a'] });
  expect(again.ok).toBe(false);
  expect(!again.ok && again.reasons.map((r) => r.code)).toEqual(['worktree-shared']);
  const onDisk = validateElanWorkdirContract(a, { scope: 'body', policy: POLICY, exists: (p) => p === '/src/tree/.worktrees/capsule/cap-a' });
  expect(!onDisk.ok && onDisk.reasons.map((r) => r.code)).toEqual(['worktree-shared']);
  const b = validateElanWorkdirContract(elanWorkdirBody(run, 'cap-b'), { scope: 'body', policy: POLICY, liveWorktrees: ['/src/tree/.worktrees/capsule/cap-a'], exists: () => false });
  expect(b).toEqual({ ok: true });
  // a worktree outside the declared root (a forged body) is refused too
  const forged = { ...a, body: { ...a.body!, worktree: '/src/tree' } };
  expect(validateElanWorkdirContract(forged, { scope: 'body', policy: POLICY }).ok).toBe(false);
});

test('W3 prod parent → the body stays prod · universe mismatches are refused', () => {
  const root = realpathSync(tmp('wd-prod-')); // the operating root must be a folder that can be read
  const prod = resolveElanWorkdirContract(facts({ universe: 'prod', prodRoot: root, stateRoot: root, configDir: root, installed: true,
    installedEln: '/home/sim/.local/share/elanous/bin/eln', runtimeRoot: '/home/sim/.local/share/elanous/current/node_modules/elanous' }), POLICY);
  expect(prod.eln.argv).toEqual(['/home/sim/.local/share/elanous/bin/eln']);
  expect(prod.eln.source).toBe('installed');
  expect(prod.env.ELANOUS_STATE_DIR).toBe(root);
  expect(prod.env.PATH!.split(delimiter)[0]).toBe(prod.eln.binDir);
  expect(prod.eln.binDir.startsWith(`${root}/elans/bin/`)).toBe(true);
  expect(validateElanWorkdirContract(elanWorkdirBody(prod, 'p1'), { scope: 'body', policy: POLICY, exists: () => false })).toEqual({ ok: true });
  // prod on a non-operating root · test on the installed eln
  const prodElsewhere = resolveElanWorkdirContract(facts({ universe: 'prod' }), POLICY);
  const v1 = validateElanWorkdirContract(prodElsewhere, { scope: 'run', policy: POLICY });
  expect(!v1.ok && v1.reasons.map((r) => r.code)).toEqual(['universe-mismatch']);
  // a tree parent in the test universe handed the installed eln (a world naming it) → refused
  const testOnInstalled = resolveElanWorkdirContract(facts({ elnArgv: ['/home/sim/.local/share/elanous/bin/eln'] }), POLICY);
  const v2 = validateElanWorkdirContract(testOnInstalled, { scope: 'run', policy: POLICY });
  expect(!v2.ok && v2.reasons.map((r) => r.code)).toEqual(['universe-mismatch']);
  expect(!v2.ok && v2.reasons[0]!.detail).toContain('installed eln');
  // an installed parent run with --config-dir (a script mission) keeps its own installed eln — same code, no leak
  const installedParent = resolveElanWorkdirContract(facts({ installed: true, installedEln: '/home/sim/.local/share/elanous/bin/eln' }), POLICY);
  expect(installedParent.eln.argv[0]).toBe('/home/sim/.local/share/elanous/bin/eln');
  expect(validateElanWorkdirContract(installedParent, { scope: 'run', policy: POLICY })).toEqual({ ok: true });
  // the test-universe contract carries the tree eln and its --config-dir
  const t = resolveElanWorkdirContract(facts({ stateRoot: '/tmp/cfg-test-1203', configDir: '/tmp/cfg-test-1203' }), POLICY);
  expect(t.eln.argv).toEqual(['/usr/local/bin/bun', '/src/tree/bin/elanous.mjs', '--config-dir', '/tmp/cfg-test-1203']);
});

test('W4 missing repo → refused «missing-repo», nothing started', async () => {
  const { host, starts } = fakeHost();
  const d = createChildHarnessFleetDriver(host, { continueSettings: { maxContinues: 0, perTurnWallMs: 60_000 } });
  let refused = '';
  try { await d.spawn({ goal: 'fix it', owner: 'TC', params: {} }, CH_POLICY(), () => {}); } catch (e) { refused = e instanceof Error ? e.message : String(e); }
  expect(refused.startsWith('workdir contract refused: missing-repo — ')).toBe(true);
  expect(starts.length).toBe(0);
  const run = resolveElanWorkdirContract(facts({ repo: null }), POLICY);
  const v = validateElanWorkdirContract(run, { scope: 'run', policy: POLICY });
  expect(!v.ok && v.reasons.map((r) => r.code)).toEqual(['missing-repo']);
});

const git = (cwd: string, ...args: string[]): string =>
  execFileSync('git', ['-C', cwd, '-c', 'user.name=t', '-c', 'user.email=t@t', '-c', 'commit.gpgsign=false', ...args], { encoding: 'utf8' });

test('W5 a capsule that failed by itself keeps its worktree for autopsy · swept after max age · a done capsule is removed', async () => {
  const repo = tmp('wd-autopsy-');
  git(repo, 'init', '-q', '-b', 'main');
  git(repo, 'commit', '-q', '--allow-empty', '-m', 'base');
  const runtimes = {
    red: ['sh', '-c', 'echo wip > wip.txt && echo "CHILD_HARNESS_END blocked tests red"'],
    green: ['sh', '-c', 'echo "CHILD_HARNESS_END done ok · PR #42001 sha 0123456789abcdef receipt artifacts/receipt.json"'],
  };
  let clock = Date.parse('2026-12-03T12:00:00.000Z');
  // CHILD-HARNESS-DONE-NEEDS-ARTIFACT: a done end names its PR · this host answers «exists» (no gh in a test)
  const d = createChildHarnessFleetDriver({ ...realChildHarnessHost, prExists: () => true }, { continueSettings: { maxContinues: 0, perTurnWallMs: 60_000 }, salvagePushPolicy: null, now: () => new Date(clock) }); // autopsy only — salvage-push has its own sim
  const red = await d.spawn({ goal: 'red', owner: 'TC', params: { repo, runtime: 'red' } }, CH_POLICY(runtimes, 'red'), () => {});
  const redClean = await d.cleanup!(red.ref, CH_POLICY(runtimes, 'red'));
  const redWt = join(repo, '.worktrees', 'capsule', red.ref);
  expect(redClean.removed).toEqual([]);
  expect(redClean.left).toEqual([]);
  expect(redClean.kept?.map((k) => k.path)).toEqual([redWt]);
  expect(existsSync(join(redWt, 'wip.txt'))).toBe(true);
  expect(existsSync(join(repo, '.worktrees', 'capsule-salvage', red.ref, 'uncommitted.diff'))).toBe(true);
  const marker = JSON.parse(readFileSync(join(repo, '.worktrees', 'capsule-salvage', red.ref, 'autopsy.json'), 'utf8')) as { keptAt: string; maxAgeH: number };
  expect(marker.keptAt).toBe('2026-12-03T12:00:00.000Z');
  const green = await d.spawn({ goal: 'green', owner: 'TC', params: { repo, runtime: 'green' } }, CH_POLICY(runtimes, 'green'), () => {});
  const greenClean = await d.cleanup!(green.ref, CH_POLICY(runtimes, 'green'));
  expect(greenClean.removed).toEqual([join(repo, '.worktrees', 'capsule', green.ref)]);
  expect(greenClean.kept ?? []).toEqual([]);
  expect(existsSync(redWt)).toBe(true); // younger than max age — still there for autopsy
  // Past the max age, the shared readiness sweeper removes it (the salvage stays).
  clock += (marker.maxAgeH + 1) * 3_600_000;
  const next = await d.spawn({ goal: 'green', owner: 'TC', params: { repo, runtime: 'green' } }, CH_POLICY(runtimes, 'green'), () => {});
  await d.cleanup!(next.ref, CH_POLICY(runtimes, 'green'));
  const store = openWorkspaceStore();
  try { sweepWorkspaceGc(store.port, workspaceGcPolicy(), clock); } finally { store.close(); }
  expect(existsSync(redWt)).toBe(false);
  expect(existsSync(join(repo, '.worktrees', 'capsule-salvage', red.ref, 'uncommitted.diff'))).toBe(true);
  expect(existsSync(join(repo, '.worktrees', 'capsule-salvage', red.ref, 'autopsy-swept.json'))).toBe(true);
});

test('W6 the body env holds only allowlisted names · an extra name is refused «env-not-allowlisted»', async () => {
  const run = resolveElanWorkdirContract(facts({ parentEnv: {
    PATH: '/usr/bin', HOME: '/home/sim', LANG: 'C.UTF-8', OPENAI_API_KEY: 'sk-leak', GH_TOKEN: 'ghp-leak', ELANOUS_TRACK: 'OP',
    ELANOUS_STATE_DIR: '/home/sim/.elanous', AWS_SECRET_ACCESS_KEY: 'aws-leak', ELANOUS_HOME: '/home/sim/.local/share/elanous',
  } }), POLICY);
  const body = elanWorkdirBody(run, 'b6');
  expect(Object.keys(body.env).sort()).toEqual([
    'ELANOUS_ELAN_ARTIFACTS', 'ELANOUS_ELAN_BODY', 'ELANOUS_ELAN_RUN', 'ELANOUS_ELAN_UNIVERSE', 'ELANOUS_ELN_BIN_DIR', 'ELANOUS_HOME',
    'ELANOUS_RUNTIME_ROOT', 'ELANOUS_STATE_DIR', 'ELANOUS_STATE_DIR_SOURCE', 'HOME', 'LANG', 'PATH', 'TMPDIR',
  ]);
  expect(body.env.ELANOUS_STATE_DIR).toBe(run.stateRoot); // the parent's stamp, not the inherited operating one
  expect(body.env.TMPDIR).toBe(join(run.stateRoot, 'elans', 'runs', 'elan-w-1', 'bodies', 'b6', 'tmp'));
  expect(validateElanWorkdirContract(body, { scope: 'body', policy: POLICY, exists: () => false })).toEqual({ ok: true });
  const leaky = { ...body, env: { ...body.env, OPENAI_API_KEY: 'sk-leak' } };
  const v = validateElanWorkdirContract(leaky, { scope: 'body', policy: POLICY, exists: () => false });
  expect(!v.ok && v.reasons).toEqual([{ code: 'env-not-allowlisted', detail: 'env names outside the allowlist: OPENAI_API_KEY' }]);
  // the real driver hands the child exactly the contract env (+ the harness policy line) — this process's env never leaks
  process.env.ELAN_W6_LEAK = 'leak';
  try {
    const { host, starts } = fakeHost();
    const d = createChildHarnessFleetDriver(host, { continueSettings: { maxContinues: 0, perTurnWallMs: 60_000 } });
    const s = await d.spawn({ goal: 'x', owner: 'TC', params: { repo: '/sim/repo-w6' } }, CH_POLICY(), () => {});
    await d.cleanup!(s.ref, CH_POLICY());
    expect(starts[0]!.env.ELAN_W6_LEAK).toBeUndefined();
    expect(starts[0]!.env.ELANOUS_HARNESS_POLICY).toContain('CHILD_HARNESS_END');
  } finally { delete process.env.ELAN_W6_LEAK; }
});

test('W6b a remote host\'s codex access-only marker reaches the body (policy marker, not a credential) · secrets still dropped', () => {
  // 12-06 msb1: the marker lived only in ~/.zshenv · the body env dropped it · every capsule's `eln agent` got Codex API 401
  const run = resolveElanWorkdirContract(facts({ parentEnv: {
    PATH: '/usr/bin', HOME: '/home/sim', ELANOUS_REMOTE_CODEX_ACCESS_ONLY: '1', OPENAI_API_KEY: 'sk-leak',
  } }), POLICY);
  const body = elanWorkdirBody(run, 'b6b');
  expect(body.env.ELANOUS_REMOTE_CODEX_ACCESS_ONLY).toBe('1');
  expect(body.env.OPENAI_API_KEY).toBeUndefined();
  expect(validateElanWorkdirContract(body, { scope: 'body', policy: POLICY, exists: () => false })).toEqual({ ok: true });
});

// Register W7–W9 after the child-harness cases.
await import('./workdir-contract.sim.elan.js');
