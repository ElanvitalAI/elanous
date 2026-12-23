import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { Command } from 'commander';
import { registerMissionOutCommand, runMissionOutWorker } from '../../../agent-mission/mission-out.js';
import { contractDocumentBlock } from '../../../kit/goal-contract/index.js';
import { loadReadinessPolicy } from '../../../kit/host-readiness/index.js';
import { sweepReadiness } from '../../../kit/host-readiness/live.js';
import { tryAdvisoryFileLock } from '../../../storage/advisory-file-lock.js';
import { sweepWorkspaceGc, workspaceGcPolicy } from '../../../worker/capsule-workspace-gc.js';
import { openWorkspaceStore, workspaceCommand } from '../../../worker/capsule-workspace-store.js';
import type { SimWorldScenario } from '../types.js';

const prompt = `Finish mission workdir\n${contractDocumentBlock({
  contract: 'goal-contract@1',
  core: [{ id: 'C1', claim: 'Mission writes result', security4: 'none', proof: { kind: 'sim', ref: 'supervisors/GOAL-MISSION-WORKDIR-GC-REGISTER-PROOF', status: 'exists' } }],
  sim: { device: 'supervisors', status: 'exists' },
  edges: [{ id: 'E1', case: 'Maintenance mtime rewrite', expect: 'pinned', proof: { kind: 'sim', ref: 'supervisors/GOAL-MISSION-WORKDIR-GC-REGISTER-PROOF', status: 'exists' } }],
  universe: [{ id: 'U1', universe: 'test', event: 'Synthetic mission run --workdir', proof: { kind: 'sim', ref: 'supervisors/GOAL-MISSION-WORKDIR-GC-REGISTER-PROOF', status: 'exists' } }],
})}`;
const git = (cwd: string, ...args: string[]) => execFileSync('git', ['-C', cwd, ...args], { encoding: 'utf8', env: process.env }).trim();
function makeRepo(root: string) {
  const remote = join(root, 'remote.git'), repo = join(root, 'repo'), workRoot = join(root, 'fleet-work');
  mkdirSync(remote); mkdirSync(repo); mkdirSync(workRoot);
  git(remote, 'init', '--bare', '-q'); git(repo, 'init', '-q'); git(repo, 'config', 'user.name', 'Sim'); git(repo, 'config', 'user.email', 'sim@example.invalid');
  writeFileSync(join(repo, 'README.md'), 'base\n'); git(repo, 'add', '.'); git(repo, 'commit', '-qm', 'base');
  git(repo, 'remote', 'add', 'origin', remote); git(repo, 'push', '-q', '-u', 'origin', 'HEAD:main'); git(repo, 'fetch', '-q', 'origin');
  const addWt = (rel: string) => { const d = join(workRoot, rel); mkdirSync(join(d, '..'), { recursive: true }); git(repo, 'worktree', 'add', '--detach', '-q', d, 'origin/main'); return realpathSync(d); };
  return { workRoot: realpathSync(workRoot), addWt };
}
const sweepHostAt = (now: number, storePort: ReturnType<typeof openWorkspaceStore>['port'], policy: ReturnType<typeof workspaceGcPolicy>, roots?: string[]) => sweepReadiness({
  policy: loadReadinessPolicy(), done: null, now: () => new Date(now), writeRows: () => 1,
  workspaceGc: { port: () => storePort, policy, ...(roots ? { missionRoots: () => roots } : {}) },
  hosts: [{ host: 'synthetic-mission-host', roles: ['hand'], hq: false, paid: false, paidApproved: false, health: 'healthy', priority: 1, ncpu: 2, note: null, source: 'ledger' }],
  ssh: async () => ({ status: 0, stdout: '', stderr: '', startMs: now, endMs: now }),
});

async function runCoreAndReadiness(baseDir: string) {
  const root = mkdtempSync(join(baseDir, 'mwgc-core-')), state = join(root, 'state');
  let holder: ReturnType<typeof spawn> | undefined;
  try {
    const { workRoot, addWt } = makeRepo(root);
    const cleanTree = addWt('clean-pushed'), unpushedTree = addWt('unpushed'), dirtyTree = addWt('dirty'), liveTree = addWt('in-use');
    const policy = workspaceGcPolicy(state), output: string[] = [];
    const cli = new Command(); cli.exitOverride();
    registerMissionOutCommand(cli, { stateRoot: () => state, write: l => output.push(l), error: () => {}, resolveNexusUrl: () => null, startWorker: () => process.pid });
    await cli.parseAsync(['node', 'eln', 'mission', 'run', '--agent', 'codex', '--workdir', cleanTree, '--prompt', prompt, '--out', join(root, 'out.md'), '--json']);
    const launched = JSON.parse(output.at(-1)!) as { missionId: string; status: string };
    assert.equal(launched.status, 'running');
    const store = openWorkspaceStore(state);
    try {
      assert(store.roots().length > 0);
      const liveRow = store.port.exclusive(() => store.port.rows().find(r => r.path === cleanTree));
      assert.equal(liveRow?.state, 'live'); assert.equal(liveRow?.owner, `mission:${launched.missionId}`);
      writeFileSync(join(cleanTree, 'done.txt'), 'shipped\n'); git(cleanTree, 'add', '.'); git(cleanTree, 'commit', '-qm', 'shipped');
      git(cleanTree, 'push', '-q', 'origin', 'HEAD:refs/heads/OP/shipped'); git(cleanTree, 'fetch', '-q', 'origin');
      await runMissionOutWorker(state, launched.missionId, async rec => { writeFileSync(rec.outputPath, 'done'); return { code: 0, turns: 2 }; });
      const ended = store.port.exclusive(() => store.port.rows().find(r => r.path === cleanTree));
      assert.equal(ended?.state, 'dead'); assert.equal(ended?.ownerAlive, false);
      writeFileSync(join(unpushedTree, 'local.txt'), 'local\n'); git(unpushedTree, 'add', '.'); git(unpushedTree, 'commit', '-qm', 'unpushed');
      writeFileSync(join(dirtyTree, 'wip.txt'), 'dirty\n');
      holder = spawn('sleep', ['30'], { cwd: liveTree, stdio: 'ignore' });
      await new Promise(r => setTimeout(r, 80));
      await sweepHostAt(Date.now() + Math.floor(policy.ttl / 2), store.port, policy, [workRoot]);
      assert.equal(existsSync(cleanTree), true);
      const beforeRows = workspaceCommand('ls', state) as Array<{ path: string; owner?: string; bytes: number; keepReason?: string }>;
      assert.equal(beforeRows.find(r => r.path === cleanTree)?.keepReason, 'within-idle-ttl'); assert.equal(beforeRows.length, 4);
      await sweepHostAt(Date.now() + policy.ttl + 60_000, store.port, policy, [workRoot]);
      assert.equal(existsSync(cleanTree), false);
      const kept = workspaceCommand('ls', state) as Array<{ path: string; owner?: string; bytes: number; keepReason?: string }>;
      for (const [p, reason] of [[unpushedTree, 'unpushed-commits'], [dirtyTree, 'uncommitted-edits'], [liveTree, 'process-in-use']] as const) {
        assert.equal(existsSync(p), true);
        const row = kept.find(r => r.path === p);
        assert(row && row.owner && row.bytes > 0 && row.keepReason === reason, `expected ${reason} for ${p}`);
      }
    } finally { store.close(); }
    const fresh = openWorkspaceStore(join(root, 'fresh-state'));
    try {
      assert.equal(fresh.roots().length, 0);
      await sweepHostAt(Date.now() + 1000, fresh.port, policy, [workRoot]);
      assert(fresh.roots().length > 0); assert.equal(fresh.port.exclusive(() => fresh.port.rows()).length, 3);
    } finally { fresh.close(); }
    let sshScript = '';
    await sweepReadiness({
      policy: loadReadinessPolicy(), done: null, now: () => new Date(), writeRows: () => 1,
      hosts: [{ host: 'synthetic-ssh-host', roles: ['hand'], hq: false, paid: false, paidApproved: false, health: 'healthy', priority: 1, ncpu: 2, note: null, source: 'ledger' }],
      ssh: async (_h, s) => { sshScript = s; return { status: 0, stdout: 'os=Linux\n', stderr: '', startMs: 0, endMs: 0 }; },
    });
    assert(sshScript.includes('eln capsule ws sweep --json'));
  } finally { try { holder?.kill('SIGKILL'); } catch { /* exited */ } rmSync(root, { recursive: true, force: true }); }
}

async function runMaintenanceMtimeEdge(baseDir: string) {
  const root = mkdtempSync(join(baseDir, 'mwgc-e1-')), state = join(root, 'state');
  try {
    const { workRoot, addWt } = makeRepo(root), staleTree = addWt('maint-rewritten'), touchedTree = addWt('real-file-touched');
    const policy = workspaceGcPolicy(state), afterTtl = Date.now() + policy.ttl + 120_000, maintTime = new Date(afterTtl - 30_000);
    const gitDir = resolve(staleTree, git(staleTree, 'rev-parse', '--git-dir'));
    utimesSync(join(gitDir, 'index'), maintTime, maintTime); utimesSync(join(gitDir, 'logs', 'HEAD'), maintTime, maintTime); utimesSync(staleTree, maintTime, maintTime);
    utimesSync(join(touchedTree, 'README.md'), maintTime, maintTime);
    const store = openWorkspaceStore(state);
    try {
      store.port.registerRoot!(workRoot, 'mission-workdir');
      sweepWorkspaceGc(store.port, policy, afterTtl);
      assert.equal(existsSync(staleTree), false); assert.equal(existsSync(touchedTree), true);
      assert.equal(store.port.exclusive(() => store.port.rows().find(r => r.path === touchedTree))?.keepReason, 'within-idle-ttl');
    } finally { store.close(); }
  } finally { rmSync(root, { recursive: true, force: true }); }
}

async function runConcurrentAndCrashEdge(baseDir: string) {
  const root = mkdtempSync(join(baseDir, 'mwgc-e2-')), state = join(root, 'state');
  try {
    const { workRoot, addWt } = makeRepo(root), tree = addWt('crash-mid-delete');
    const policy = workspaceGcPolicy(state), afterTtl = Date.now() + policy.ttl + 120_000, store = openWorkspaceStore(state);
    try {
      store.port.registerRoot!(workRoot, 'mission-workdir');
      const hold = tryAdvisoryFileLock(join(state, 'capsule-ws', 'pool.lock')); assert(hold);
      try { assert.equal(sweepWorkspaceGc(store.port, policy, afterTtl).skippedBusy, true); assert.equal(existsSync(tree), true); } finally { hold(); }
      const realRemove = store.port.remove;
      const gitFile = readFileSync(join(tree, '.git'), 'utf8');
      store.port.remove = row => { rmSync(join(row.path, '.git'), { force: true }); throw new Error('simulated crash mid-delete'); };
      assert.equal(sweepWorkspaceGc(store.port, policy, afterTtl).refusals, 1);
      assert.equal(existsSync(tree), true); assert.equal(existsSync(join(tree, '.git')), false);
      assert.equal(store.port.exclusive(() => store.port.rows().find(r => r.path === tree))?.tombstone, true);
      store.port.remove = realRemove;
      // Git cannot read the folder: it stays, whatever its age. Readable again: the next sweep finishes it.
      assert.equal(sweepWorkspaceGc(store.port, policy, afterTtl + 1000).refusals, 1); assert.equal(existsSync(tree), true);
      writeFileSync(join(tree, '.git'), gitFile);
      assert.equal(sweepWorkspaceGc(store.port, policy, afterTtl + 2000).refusals, 0);
      assert.equal(existsSync(tree), false); assert.equal(store.port.exclusive(() => store.port.rows().length), 0);
    } finally { store.close(); }
  } finally { rmSync(root, { recursive: true, force: true }); }
}

/** A finished, pushed mission folder that still holds a file git ignores is kept; one that holds only rebuildable folders goes. */
async function runIgnoredFilesKept(baseDir: string) {
  const root = mkdtempSync(join(baseDir, 'mwgc-e3-')), state = join(root, 'state');
  try {
    const { workRoot, addWt } = makeRepo(root), policy = workspaceGcPolicy(state), afterTtl = Date.now() + policy.ttl + 120_000;
    const put = (tree: string, file: string) => { mkdirSync(join(tree, file, '..'), { recursive: true }); writeFileSync(join(tree, file), 'only copy\n'); };
    const exclude = resolve(workRoot, git(addWt('exclude'), 'rev-parse', '--git-common-dir'), 'info', 'exclude');
    writeFileSync(exclude, '.env\nout/\nnode_modules/\n');
    const secret = addWt('env'), result = addWt('result'), nested = addWt('env-in-node-modules-name'), built = addWt('built');
    put(secret, '.env'); put(result, 'out/report.csv'); put(nested, 'app/.env'); put(nested, 'node_modules/a/index.js');
    put(built, 'node_modules/a/index.js'); put(built, 'app/node_modules/b/index.js');
    assert.equal(git(secret, 'status', '--porcelain'), '');
    const store = openWorkspaceStore(state);
    try {
      store.port.registerRoot!(workRoot, 'mission-workdir');
      await sweepHostAt(afterTtl, store.port, policy, [workRoot]);
      for (const [tree, file] of [[secret, '.env'], [result, 'out/report.csv'], [nested, 'app/.env']] as const) {
        assert.equal(existsSync(join(tree, file)), true, `${file} was deleted`);
        assert.equal(store.port.exclusive(() => store.port.rows().find(r => r.path === tree))?.keepReason, 'ignored-files');
      }
      assert.equal(existsSync(built), false, 'a folder with only rebuildable files is still cleaned');
      // A removal that stopped half way, then a result file put into the folder: the next sweep keeps the file.
      const half = addWt('half-removed'), realRemove = store.port.remove, rowOf = () => store.port.exclusive(() => store.port.rows().find(r => r.path === half));
      store.port.remove = row => { rmSync(join(row.path, 'README.md'), { force: true }); throw new Error('stopped half way'); };
      await sweepHostAt(afterTtl, store.port, policy, [workRoot]);
      assert.equal(rowOf()?.tombstone, true);
      store.port.remove = realRemove; put(half, 'out/late.csv');
      await sweepHostAt(afterTtl, store.port, policy, [workRoot]);
      assert.equal(existsSync(join(half, 'out/late.csv')), true, 'late.csv was deleted'); assert.equal(rowOf()?.keepReason, 'ignored-files');
      rmSync(join(half, 'out'), { recursive: true });
      await sweepHostAt(afterTtl, store.port, policy, [workRoot]);
      assert.equal(existsSync(half), false, 'a half-finished removal with nothing new in it is finished');
      // The same, but the folder's own .git went first: nothing can say what the files are, so every sweep keeps them, names why and
      // looks again. Once Git reads the folder and nothing in it is new, the removal is finished.
      const cut = addWt('git-gone'), gitFile = readFileSync(join(cut, '.git'), 'utf8'), cutRow = () => store.port.exclusive(() => store.port.rows().find(r => r.path === cut));
      store.port.remove = row => { rmSync(join(row.path, '.git'), { recursive: true, force: true }); throw new Error('stopped half way'); };
      await sweepHostAt(afterTtl, store.port, policy, [workRoot]);
      store.port.remove = realRemove;
      for (const min of [1, 60 * 24 * 30]) {
        await sweepHostAt(afterTtl + min * 60_000, store.port, policy, [workRoot]);
        assert.equal(existsSync(join(cut, 'README.md')), true, 'a folder Git cannot read was deleted'); assert.equal(cutRow()?.keepReason, 'not-git-worktree');
      }
      writeFileSync(join(cut, '.git'), gitFile);
      await sweepHostAt(afterTtl + 60_000, store.port, policy, [workRoot]);
      assert.equal(existsSync(cut), false, 'a folder that can be read again and holds nothing new is finished');
      // An inspector that does not say which files it ignored: nothing goes.
      const silent = addWt('not-read'), inspect = store.port.inspectMissionWorkdir!;
      store.port.inspectMissionWorkdir = row => ({ ...inspect(row), ignored: undefined });
      await sweepHostAt(afterTtl, store.port, policy, [workRoot]);
      assert.equal(existsSync(silent), true, 'an unread folder was deleted');
    } finally { store.close(); }
  } finally { rmSync(root, { recursive: true, force: true }); }
}

// A work folder that is its own full clone holds the only copy of every branch and stash in it: HEAD being pushed says nothing about the others.
async function runFullCopyKeepsEveryBranch(baseDir: string) {
  const root = mkdtempSync(join(baseDir, 'mwgc-full-')), state = join(root, 'state');
  try {
    const { workRoot } = makeRepo(root), policy = workspaceGcPolicy(state), store = openWorkspaceStore(state);
    try {
      const clone = (name: string) => {
        const d = join(workRoot, name);
        git(root, 'clone', '-q', '-b', 'main', join(root, 'remote.git'), d); git(d, 'config', 'user.name', 'Sim'); git(d, 'config', 'user.email', 'sim@example.invalid');
        return realpathSync(d);
      };
      const shipped = clone('all-pushed'), branch = clone('other-branch'), stash = clone('stash-only'), parent = clone('has-worktree');
      git(branch, 'checkout', '-q', '-b', 'side'); writeFileSync(join(branch, 'side.txt'), 'only here\n'); git(branch, 'add', '.'); git(branch, 'commit', '-qm', 'side'); git(branch, 'checkout', '-q', 'main');
      writeFileSync(join(stash, 'README.md'), 'only in the stash\n'); git(stash, 'stash', 'push', '-q', '-m', 'sim-kept');
      git(parent, 'worktree', 'add', '--detach', '-q', join(root, 'outside'), 'HEAD');
      for (const d of [branch, stash, parent]) { assert.equal(git(d, 'status', '--porcelain'), ''); assert.equal(git(d, 'rev-list', '--count', 'HEAD', '--not', '--remotes'), '0'); }
      for (const min of [0, 60 * 24 * 30]) await sweepHostAt(Date.now() + policy.ttl + (1 + min) * 60_000, store.port, policy, [workRoot]);
      const reason = (d: string) => store.port.exclusive(() => store.port.rows().find(r => r.path === d))?.keepReason;
      for (const [d, why] of [[branch, 'unpushed-commits'], [stash, 'unpushed-commits'], [parent, 'has-worktrees']] as const) {
        assert.equal(existsSync(join(d, 'README.md')), true, `the only copy in ${d} was deleted`); assert.equal(reason(d), why);
      }
      assert.equal(existsSync(shipped), false, 'a full copy with everything pushed is finished');
    } finally { store.close(); }
  } finally { rmSync(root, { recursive: true, force: true }); }
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  ['GOAL-MISSION-WORKDIR-GC-REGISTER-PROOF', runCoreAndReadiness],
  ['MISSION-WORKDIR-GC-GIT-MAINTENANCE-MTIME', runMaintenanceMtimeEdge],
  ['MISSION-WORKDIR-GC-CONCURRENT-AND-CRASH', runConcurrentAndCrashEdge],
  ['MISSION-WORKDIR-GC-KEEPS-IGNORED-FILES', runIgnoredFilesKept],
  ['MISSION-WORKDIR-GC-FULL-COPY-KEEPS-EVERY-BRANCH', runFullCopyKeepsEveryBranch],
].map(([id, fn]) => ({
  id: id as string, title: id as string, engines: ['graph'],
  run: async ctx => { try { await (fn as (d: string) => Promise<void>)(ctx?.universeRoot || tmpdir()); return { ok: true }; } catch (e) { return { ok: false, diff: String(e) }; } },
}));
