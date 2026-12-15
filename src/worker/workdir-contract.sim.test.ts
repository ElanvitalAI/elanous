// ELAN-WORKDIR-CONTRACT sims (대표 12-03 21:09 «엘란 워크트리당 디렉토리 계약 · 우주 고려»). Test universe (preload tmp root).
//   W1 test-universe parent → the child harness runs the parent's TREE eln, not the installed one first on PATH (12-03 gcp4
//      universe leak · red on main: argv[0] «eln» resolved through PATH to the installed launcher) · its shim dir is first on
//      PATH and stays first when the tree eln re-prepends its install bin at startup
//   W2 two bodies never share a worktree (a live body's path · an existing path) — typed refusal «worktree-shared»
//   W3 prod parent → the body stays prod (installed eln · operating state root · no --config-dir) · a prod contract on a
//      non-operating root and a test contract on the installed eln are refused «universe-mismatch»
//   W4 missing repo → refused with the typed reason «missing-repo», nothing started
//   W5 a capsule that failed by itself keeps its worktree for autopsy (marker) · swept after the max age · a done capsule is removed
//   W6 the body env holds only allowlisted names (no token / seat / api key leaks) · an extra name is refused «env-not-allowlisted»
//   W7 the task Elan resolves the contract once, validates it at wake, hands it to every organ and records it in the envelope
//   W8 receptor (대표 21:3x «세포 수용체처럼»): the contract is read from the world — the federation guide's facts win with their
//      source · the single-PC defaults say they are defaults · a fact nobody gives (gate) is «unobservable», never guessed ·
//      a world that names another universe is refused · no repo anywhere → «missing-repo»
//   W9 ELAN-HINT-FREE-KPI: the envelope lists every hint given outside the world (approval · area · steer) — a hint-free run []
// Expectations are literals (paths built from the test's own dirs, codes and names written out) — never read from the YAML.
import { afterEach, expect, test } from 'bun:test';
import { execFileSync, type ChildProcess } from 'node:child_process';
import { EventEmitter } from 'node:events';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, join, resolve } from 'node:path';
import { prependElanousBinToPath } from '../instance/cli-bin.js';
import { lintAgentDir } from '../loop-agent/v3/agent-yaml.js';
import { resetElanWorldCache, startElan } from '../loop-agent/v5/elan-life.js';
import { minimalWorld, overlayGuideWorkdir, type ElanWorldWorkdir } from '../loop-agent/v5/world.js';
import { buildFederationModel, readFederationSources } from '../nexus/world/guide/adapters/federation.js';
import { validateWorldModel } from '../nexus/world/guide/model.js';
import { WorkerRegistryStore } from '../nexus/worker-registry/store.js';
import { createChildHarnessFleetDriver, realChildHarnessHost, type ChildHarnessHost } from './fleet-child-harness.js';
import { createWorkerFleet, loadWorkerFleetPolicy, type FleetDriverPolicy } from './fleet.js';
import {
  elanWorkdirBody, elanWorkdirFactsFromWorld, loadElanWorkdirPolicy, resolveElanWorkdirContract, validateElanWorkdirContract,
  type ElanWorkdirParentFacts,
} from './workdir-contract.js';

const TREE = resolve(import.meta.dir, '..', '..');
const POLICY = loadElanWorkdirPolicy();
const dirs: string[] = [];
const tmp = (p: string): string => { const d = mkdtempSync(join(tmpdir(), p)); dirs.push(d); return d; };
const savedPath = process.env.PATH;
afterEach(() => { process.env.PATH = savedPath; for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true }); });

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

const facts = (over: Partial<ElanWorkdirParentFacts> = {}): ElanWorkdirParentFacts => {
  const state = over.stateRoot ?? tmp('wd-state-');
  return {
    run: 'elan-w-1', universe: 'test', prodRoot: '/home/sim/.elanous', stateRoot: state, configDir: state, stateDirSource: 'explicit',
    runtimeRoot: '/src/tree', installed: false, execPath: '/usr/local/bin/bun', installedEln: null,
    repo: '/src/tree', worktreeRoot: '.worktrees/capsule', salvageRoot: '.worktrees/capsule-salvage',
    parentEnv: { PATH: '/opt/elanous/bin:/usr/bin', HOME: '/home/sim' },
    ...over,
  };
};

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
  const prod = resolveElanWorkdirContract(facts({ universe: 'prod', stateRoot: '/home/sim/.elanous', configDir: '/home/sim/.elanous', installed: true,
    installedEln: '/home/sim/.local/share/elanous/bin/eln', runtimeRoot: '/home/sim/.local/share/elanous/current/node_modules/elanous' }), POLICY);
  expect(prod.eln.argv).toEqual(['/home/sim/.local/share/elanous/bin/eln']);
  expect(prod.eln.source).toBe('installed');
  expect(prod.env.ELANOUS_STATE_DIR).toBe('/home/sim/.elanous');
  expect(prod.env.PATH!.split(delimiter)[0]).toBe(prod.eln.binDir);
  expect(prod.eln.binDir.startsWith('/home/sim/.elanous/elans/bin/')).toBe(true);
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
  // past the max age: the next spawn's sweep removes it (the salvage stays)
  clock += (marker.maxAgeH + 1) * 3_600_000;
  const next = await d.spawn({ goal: 'green', owner: 'TC', params: { repo, runtime: 'green' } }, CH_POLICY(runtimes, 'green'), () => {});
  await d.cleanup!(next.ref, CH_POLICY(runtimes, 'green'));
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

test('W7 the task Elan validates the contract at wake, hands it to every organ, records it in the envelope', async () => {
  const lint = lintAgentDir(join(TREE, 'graphs', 'loop-agents', '_templates', 'land-repair-task'), { triggersDir: join(TREE, 'graphs', 'triggers') });
  expect(lint.ok).toBe(true);
  const dir = tmp('wd-elan-');
  const store = new WorkerRegistryStore(join(dir, 'worker-registry.sqlite'));
  const seen: unknown[] = [];
  const organ = (id: string) => ({ id, async spawn(input: { params?: Record<string, unknown> }, _p: unknown, emit: (e: { kind: 'result'; ok: boolean; summary: string }) => void) {
    seen.push(input.params?.workdir); setTimeout(() => emit({ kind: 'result', ok: true, summary: 'PR is ready' }), 1);
    return { ref: `${id}-${seen.length}`, registryId: `${id}:${seen.length}`, adopt: false };
  }, async collect() { return { tail: 'PR is ready', result: { ok: true, summary: 'PR is ready' } }; }, async stop() { return 'stopped'; } });
  const fleet = createWorkerFleet({ store, policy: loadWorkerFleetPolicy(), drivers: ['subagent', 'hand', 'child-harness', 'ta'].map(organ) as never });
  let clock = Date.parse('2026-12-03T12:00:00.000Z');
  // a synthetic world host: the organ-capacity check must not read the loaded test machine (gcp4 load 15+ → «cpu: 0 slots» → the Elan waits)
  const world = { ...minimalWorld({ stateRoot: join(dir, 'state'), localOrgan: 'child-harness', cwd: '/src/tree', universe: 'test', envKeep: ['PATH'] }), organs: ['subagent', 'hand', 'child-harness', 'ta'],
    host: { hostname: 'sim-host', totalRamMb: 65_536, freeRamMb: 65_536, cpus: 16, load1: 0 },
    // land-repair-task observes the train and the gate (unobservable without them → the Elan fails before any organ)
    locations: { repo: '/src/tree', train: 'sim-train', gate: 'sim-gate' } };
  const base = {
    template: lint.compiled!, fleet, worldGuide: null, minimalWorld: () => world, memoryPort: () => null, secrets: () => null, skills: () => null,
    env: { PATH: '/usr/bin' }, now: () => new Date(clock), sleep: async (ms: number) => { clock += ms; await new Promise((r) => setTimeout(r, 2)); },
    log: () => undefined, holder: 'w7', judge: async () => ({ ok: true, evidence: 'judged' }),
  };
  try {
    resetElanWorldCache();
    const bad = await startElan({ goal: 'PR 1 refused — bring it back', doneWhen: ['probe:pr-ready'], owner: 'TC', area: { repo: 'r-w7' } },
      { ...base, workdir: { policy: POLICY, resolve: ({ id }) => resolveElanWorkdirContract(facts({ run: id, elnArgv: ['/opt/eln'] }), POLICY) } });
    expect('refused' in bad && bad.refused.startsWith('workdir contract refused: universe-mismatch — a test-universe body of a tree parent must run')).toBe(true);
    expect(seen.length).toBe(0);
    resetElanWorldCache();
    const ok = await startElan({ goal: 'PR 2 refused — bring it back', doneWhen: ['probe:pr-ready'], owner: 'TC', area: { repo: 'r-w7b' } },
      { ...base, workdir: { policy: POLICY, resolve: ({ id }) => resolveElanWorkdirContract(facts({ run: id }), POLICY) } });
    if ('refused' in ok) throw new Error(ok.refused);
    const r = await ok.done;
    expect(r.workdir?.run).toBe(r.id);
    expect(r.workdir?.universe).toBe('test');
    expect(r.workdir?.eln.argv.slice(0, 2)).toEqual(['/usr/local/bin/bun', '/src/tree/bin/elanous.mjs']);
    expect(seen.length >= 1).toBe(true);
    expect(seen.every((w) => (w as { run?: string } | undefined)?.run === r.id)).toBe(true);
    expect(r.cleanse.autopsyKept).toEqual([]);
  } finally { store.close(); }
});

test('W7c plain user folder (no repo anywhere): a document Elan with work organs wakes and grows its organ · a code Elan is still refused «missing-repo» (INQUIRY-PLAIN-FOLDER · 12-08 customer-a rehearsal)', async () => {
  // a document template with work organs and no repo need (the research-brief researcher minus its `needs: [repo]` line —
  // a user folder has no repo to observe)
  const src = join(TREE, 'plugins', 'research-brief', 'graphs', 'loop-agents', '_templates', 'desk-researcher');
  const docDir = tmp('wd-doc-tpl-');
  for (const f of ['agent.yaml', 'pack.yaml', 'workflow.yaml', 'soul.md', 'knowhow.md']) {
    if (!existsSync(join(src, f))) continue;
    const text = readFileSync(join(src, f), 'utf8');
    writeFileSync(join(docDir, f), f === 'pack.yaml' ? text.replace(/^needs: \[repo\]\n/m, '') : text);
  }
  const doc = lintAgentDir(docDir, { triggersDir: join(TREE, 'graphs', 'triggers') });
  expect(doc.ok).toBe(true);
  expect(doc.compiled!.task?.organs.deliverable).toBe('document');
  const code = lintAgentDir(join(TREE, 'graphs', 'loop-agents', '_templates', 'land-repair-task'), { triggersDir: join(TREE, 'graphs', 'triggers') });
  expect(code.compiled!.task?.organs.deliverable ?? 'code').toBe('code');
  const dir = tmp('wd-plain-');
  const store = new WorkerRegistryStore(join(dir, 'worker-registry.sqlite'));
  const seen: unknown[] = [];
  const organ = (id: string) => ({ id, async spawn(input: { params?: Record<string, unknown> }, _p: unknown, emit: (e: { kind: 'result'; ok: boolean; summary: string }) => void) {
    seen.push(input.params?.deliverable); setTimeout(() => emit({ kind: 'result', ok: true, summary: 'elan-artifact@1 notes' }), 1);
    return { ref: `${id}-${seen.length}`, registryId: `${id}:${seen.length}`, adopt: false };
  }, async collect() { return { tail: 'elan-artifact@1', result: { ok: true, summary: 'elan-artifact@1' } }; }, async stop() { return 'stopped'; } });
  const fleet = createWorkerFleet({ store, policy: loadWorkerFleetPolicy(), drivers: ['subagent', 'hand', 'child-harness', 'ta'].map(organ) as never });
  let clock = Date.parse('2026-12-08T05:00:00.000Z');
  // the plain folder: no repo location anywhere (a user's own project folder)
  const world = { ...minimalWorld({ stateRoot: join(dir, 'state'), localOrgan: 'child-harness', cwd: dir, universe: 'test', envKeep: ['PATH'] }), organs: ['subagent', 'hand', 'child-harness', 'ta'],
    host: { hostname: 'sim-host', totalRamMb: 65_536, freeRamMb: 65_536, cpus: 16, load1: 0 }, locations: {} };
  const base = {
    fleet, worldGuide: null, minimalWorld: () => world, memoryPort: () => null, secrets: () => null, skills: () => null,
    env: { PATH: '/usr/bin' }, now: () => new Date(clock), sleep: async (ms: number) => { clock += ms; await new Promise((r) => setTimeout(r, 2)); },
    log: () => undefined, holder: 'w7c', judge: async () => ({ ok: true, evidence: 'judged' }),
    workdir: { policy: POLICY, resolve: ({ id }: { id: string }) => resolveElanWorkdirContract(facts({ run: id, repo: null }), POLICY) },
  };
  try {
    resetElanWorldCache();
    const refused = await startElan({ goal: 'PR 3 refused — bring it back', doneWhen: ['probe:pr-ready'], owner: 'TC', area: { repo: 'r-w7c' } },
      { ...base, template: code.compiled! });
    expect('refused' in refused && refused.refused.includes('missing-repo')).toBe(true);
    resetElanWorldCache();
    const ok = await startElan({ goal: 'Write research notes on the company', doneWhen: ['probe:artifact'], owner: 'OP', area: { role: 'research' } },
      { ...base, template: doc.compiled! });
    if ('refused' in ok) throw new Error(ok.refused);
    // woke past the run-level contract: it grows its first organ (a plain document body · deliverable rides the spawn)
    for (let i = 0; i < 200 && seen.length === 0; i++) await new Promise((r) => setTimeout(r, 10));
    expect(seen[0]).toBe('document');
    ok.stop('w7c done');
    await ok.done;
  } finally { store.close(); }
});

test('W8 receptor: the contract is read from the world — guide facts win with their source · a fact nobody gives is «unobservable», never guessed', async () => {
  const pc = minimalWorld({ stateRoot: '/tmp/w8-state', localOrgan: 'child-harness', cwd: '/src/tree', universe: 'test', envKeep: ['PATH'],
    bodyRoots: { worktreeRoot: '.worktrees/capsule', salvageRoot: '.worktrees/capsule-salvage', source: 'worker-fleet.yaml child-harness' } });
  // ① no guide: the single-PC defaults, each named as such · no gate → missing (a typed fact, not a default host)
  const self = facts({ run: 'elan-w8-1', repo: null, worktreeRoot: null, salvageRoot: null });
  const bare = resolveElanWorkdirContract(elanWorkdirFactsFromWorld(pc.workdir, self), POLICY);
  expect(bare.repo).toBe('/src/tree');
  expect(bare.worktreeRoot).toBe('/src/tree/.worktrees/capsule');
  expect(bare.provenance.repo).toBe('minimal: working directory');
  expect(bare.provenance.worktreeRoot).toBe('minimal: worker-fleet.yaml child-harness');
  expect(bare.missing.map((m) => m.fact)).toEqual(['gate']);
  expect(bare.gate).toBeNull();
  // ② the federation guide's facts (world-guide.yaml workdir → world-model/1 workdir) laid over it
  const fed = buildFederationModel(readFederationSources(tmp('wd-fed-')));
  expect(fed.errors).toEqual([]);
  expect(fed.model?.workdir).toEqual({ worktreeRoot: '.worktrees/capsule', salvageRoot: '.worktrees/capsule-salvage', gate: { tool: 'pregate', hosts: [], hostRole: 'gate', mode: 'light' } });
  expect(validateWorldModel(fed.model)).toEqual([]);
  const guided = overlayGuideWorkdir(pc, { version: 7, adapter: 'federation', workdir: fed.model!.workdir });
  const c = resolveElanWorkdirContract(elanWorkdirFactsFromWorld(guided.workdir, self), POLICY);
  expect(c.gate).toEqual({ tool: 'pregate', hosts: [], hostRole: 'gate', mode: 'light' });
  expect(c.provenance.gate).toBe('world-guide v7 (federation)');
  expect(c.provenance.worktreeRoot).toBe('world-guide v7 (federation)');
  expect(c.provenance.repo).toBe('minimal: working directory'); // the guide does not name the repo — the minimal fact stays
  expect(c.missing).toEqual([]);
  // ③ a world that says another universe than the one this parent runs in is refused
  const lying = { ...guided.workdir!, universe: { value: 'prod' as const, source: 'world-guide v7 (federation)' } };
  const v = validateElanWorkdirContract(resolveElanWorkdirContract(elanWorkdirFactsFromWorld(lying, self), POLICY), { scope: 'run', policy: POLICY });
  expect(!v.ok && v.reasons.map((r) => r.detail)).toEqual(['the world says universe prod but this parent runs in test']);
  // ④ a world with no repo at all: the run is refused «missing-repo» (the Elan names the gap instead of picking a directory)
  const noRepo = resolveElanWorkdirContract(elanWorkdirFactsFromWorld({ ...pc.workdir!, repo: null }, self), POLICY);
  expect(noRepo.missing.map((m) => m.fact)).toEqual(['repo', 'gate']);
  const nv = validateElanWorkdirContract(noRepo, { scope: 'run', policy: POLICY });
  expect(!nv.ok && nv.reasons.map((r) => r.code)).toEqual(['missing-repo']);
  expect(validateElanWorkdirContract(noRepo, { scope: 'plain-run', policy: POLICY })).toEqual({ ok: true });
});

test('W9 the envelope names every hint given outside the world (approval · area · steer) — a hint-free run has none', async () => {
  const lint = lintAgentDir(join(TREE, 'graphs', 'loop-agents', '_templates', 'land-repair-task'), { triggersDir: join(TREE, 'graphs', 'triggers') });
  const dir = tmp('wd-hints-');
  const store = new WorkerRegistryStore(join(dir, 'worker-registry.sqlite'));
  let n = 0;
  const organ = (id: string) => ({ id, async spawn(_i: unknown, _p: unknown, emit: (e: { kind: 'result'; ok: boolean; summary: string }) => void) {
    n += 1; setTimeout(() => emit({ kind: 'result', ok: true, summary: 'PR is ready' }), 1); return { ref: `${id}-${n}`, registryId: `${id}:${n}`, adopt: false };
  }, async collect() { return { tail: 'PR is ready', result: { ok: true, summary: 'PR is ready' } }; }, async stop() { return 'stopped'; } });
  const fleet = createWorkerFleet({ store, policy: loadWorkerFleetPolicy(), drivers: ['subagent', 'hand', 'child-harness', 'ta'].map(organ) as never });
  let clock = Date.parse('2026-12-03T12:00:00.000Z');
  const pc = minimalWorld({ stateRoot: join(dir, 'state'), localOrgan: 'child-harness', cwd: '/src/tree', universe: 'test', envKeep: ['PATH'],
    bodyRoots: { worktreeRoot: '.worktrees/capsule', salvageRoot: '.worktrees/capsule-salvage', source: 'worker-fleet.yaml child-harness' } });
  const world = { ...pc, organs: ['subagent', 'hand', 'child-harness', 'ta'],
    host: { hostname: 'sim-host', totalRamMb: 65_536, freeRamMb: 65_536, cpus: 16, load1: 0 } };
  const deps = {
    template: lint.compiled!, fleet, worldGuide: null, minimalWorld: () => world, memoryPort: () => null, secrets: () => null, skills: () => null,
    env: { PATH: '/usr/bin' }, now: () => new Date(clock), sleep: async (ms: number) => { clock += ms; await new Promise((r) => setTimeout(r, 2)); },
    log: () => undefined, holder: 'w9', judge: async () => ({ ok: true, evidence: 'judged' }),
    workdir: { policy: POLICY, resolve: ({ id, world: w }: { id: string; world: { readonly workdir?: ElanWorldWorkdir } }) => resolveElanWorkdirContract(elanWorkdirFactsFromWorld(w.workdir, facts({ run: id, repo: null })), POLICY) },
  };
  try {
    resetElanWorldCache();
    const noResourceSignal = { ...deps, template: { ...deps.template, task: { ...deps.template.task!, signals: deps.template.task!.signals.filter((kind) => kind !== 'need.resource') } } };
    const free = await startElan({ goal: 'PR 9 refused — bring it back', doneWhen: ['probe:pr-ready'], owner: 'TC' }, noResourceSignal);
    if ('refused' in free) throw new Error(free.refused);
    const r1 = await free.done;
    expect(r1.hints).toEqual([]);
    // the minimal world names no gate → one «unobservable» need.resource signal, the envelope lists it
    expect(r1.workdir?.missing.map((m) => m.fact)).toEqual(['gate']);
    expect(r1.signals.filter((s) => s.body.startsWith('unobservable: world fact workdir.gate')).length).toBe(1);
    resetElanWorldCache();
    const hinted = await startElan({ goal: 'PR 10 refused — bring it back', doneWhen: ['probe:pr-ready'], owner: 'TC', area: { repo: 'r-w9' },
      hints: [{ kind: 'approval', from: 'cli', text: 'ask-land' }] }, deps);
    if ('refused' in hinted) throw new Error(hinted.refused);
    await hinted.note('look at the gate log first');
    const r2 = await hinted.done;
    expect(r2.hints).toEqual([
      { kind: 'approval', from: 'cli', text: 'ask-land' },
      { kind: 'area', from: 'TC', text: 'repo=r-w9' },
      { kind: 'steer', from: 'note', text: 'look at the gate log first' },
    ]);
  } finally { store.close(); }
});
