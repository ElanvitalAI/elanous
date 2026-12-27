import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { existsSync, mkdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { liveFlowPorts, runGoalFlow } from '../../../land-graph/goal-flow/live.js';
import type { FlowRow } from '../../../land-graph/goal-flow/index.js';
import type { SimWorldScenario } from '../types.js';

const git = (cwd: string, args: string[]) => execFileSync('git', args, { cwd, encoding: 'utf8' }).trim();
const policy = 'schema: 1\ncleanup:\n  rebuildable_ignored_path_parts:\n    - node_modules\n    - dist\n    - .cache\n    - .next\n    - apps/pwa/out\n';

/** `status`: what the conductor calls the goal. `pr`: how its pull request ended, as the conductor's list tells it, as main shows it, or not at all. */
interface Ended { readonly status?: string; readonly pr?: 'MERGED' | 'CLOSED' | 'on-main' | 'open'; readonly after?: (folder: string, repo: string) => void }
async function endedCase(root: string, name: string, mutate: (folder: string) => void, expected: Record<string, unknown>, targetStillThere = false, recordedMissing = false, parentAlias = false, more: Ended = {}) {
  const base = join(root, name), repo = join(base, 'repo'), state = join(base, 'state'), folder = join(repo, 'ended');
  mkdirSync(join(state, 'loop-agents', 'fleet-conductor'), { recursive: true }); mkdirSync(repo, { recursive: true });
  mkdirSync(join(repo, 'dist-keys')); mkdirSync(join(repo, 'logs'));
  writeFileSync(join(repo, 'tracked.txt'), 'tracked\n'); writeFileSync(join(repo, '.gitignore'), '.env\nnode_modules\ndist/\ndist-keys/*.key\nlogs/*.log\n');
  writeFileSync(join(repo, 'dist-keys', '.gitkeep'), ''); writeFileSync(join(repo, 'logs', '.gitkeep'), '');
  mkdirSync(join(repo, 'graphs', 'policies'), { recursive: true }); writeFileSync(join(repo, 'graphs', 'policies', 'fleet-conductor.yaml'), policy);
  git(repo, ['init', '-b', 'main']); git(repo, ['config', 'user.email', 'scene@example.test']); git(repo, ['config', 'user.name', 'scene']);
  git(repo, ['add', '.']); git(repo, ['commit', '-m', 'base']); git(repo, ['worktree', 'add', '-b', 'ended', folder]);
  mutate(folder);
  const head = git(folder, ['rev-parse', 'HEAD']), prState = more.pr ?? 'MERGED';
  if (prState === 'on-main') git(repo, ['commit', '--allow-empty', '-qm', 'The goal (#57063)']);
  git(repo, ['update-ref', 'refs/remotes/origin/main', 'main']);
  if (prState === 'MERGED' || prState === 'CLOSED') writeFileSync(join(state, 'loop-agents', 'fleet-conductor', 'pr-terminal.json'), JSON.stringify({ 57063: { state: prState, at: 1 } }));
  more.after?.(folder, repo);
  const alias = join(base, 'repo-alias');
  if (parentAlias) symlinkSync(repo, alias, 'dir');
  writeFileSync(join(state, 'loop-agents', 'fleet-conductor', 'ledger.json'), JSON.stringify({ goals: { scene: { id: 'scene', pr: 57063, status: more.status ?? 'done', batch: 'batch', worktree: recordedMissing ? join(repo, 'missing') : parentAlias ? join(alias, 'ended') : folder }, ...(recordedMissing ? { active: { pr: 57064, status: 'placed', batch: 'batch', worktree: folder } } : {}) }, batches: { batch: { state: 'harvested' } } }));
  const live = liveFlowPorts(state, repo, { pr: 57063 }, 'ENDED-FOLDER-WITH-ONLY-REBUILDABLE-FILES');
  const rows: FlowRow[] = [];
  const result = await runGoalFlow({ ...live, implemented: async () => 57063, headOf: async () => head,
    gate: async () => ({ ok: true, evidence: 'external gate passed' }),
    landed: async () => ({ ok: true, landed: true, evidence: 'external landing observed' }),
    confirm: async () => ({ ok: true, evidence: 'external main confirmed' }),
    record: row => { rows.push(row); live.record(row); } }, true);
  assert.equal(result.green, true);
  const observed = rows.find(row => row.node === 'cleanup' && row.resource === 'folder');
  assert.ok(observed);
  assert.equal(observed.outcome, expected.outcome);
  assert.equal(observed.code, expected.code, `${name}: ${observed.why}`);
  if (expected.names) assert.ok(observed.why?.includes(String(expected.names === 'head' ? git(folder, ['rev-parse', 'HEAD']) : expected.names)), `${name}: ${observed.why}`);
  if (expected.paths) assert.deepEqual(observed.paths, expected.paths);
  assert.equal(existsSync(folder), targetStillThere);
  return observed;
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'ENDED-FOLDER-WITH-ONLY-REBUILDABLE-FILES',
  title: 'Only rebuildable ignored files leave an ended work folder',
  async run(ctx) {
    const rows: Record<string, unknown>[] = [];
    rows.push({ case: 'other-goal-same-head', expected: 'retained', observed: await endedCase(ctx.universeRoot, 'other-goal-same-head', folder => { mkdirSync(join(folder, 'node_modules')); }, { outcome: 'retained', code: 'folder-not-owned' }, true, true) });
    rows.push({ case: 'parent-symlink', observed: await endedCase(ctx.universeRoot, 'parent-symlink', folder => { mkdirSync(join(folder, 'node_modules')); }, { outcome: 'cleaned', code: 'folder-removed' }, false, false, true) });
    rows.push({ case: 'rebuildable-only', observed: await endedCase(ctx.universeRoot, 'rebuildable-only', folder => { mkdirSync(join(folder, 'node_modules')); mkdirSync(join(folder, 'dist')); }, { outcome: 'cleaned', code: 'folder-removed' }) });
    for (const [name, mutate, path] of [
      ['env', (folder: string) => { writeFileSync(join(folder, '.env'), 'secret'); mkdirSync(join(folder, 'node_modules')); }, '.env'],
      ['dist-keys', (folder: string) => { writeFileSync(join(folder, 'dist-keys', 'key.key'), 'key'); mkdirSync(join(folder, 'node_modules')); }, 'dist-keys/key.key'],
      ['log', (folder: string) => { writeFileSync(join(folder, 'logs', 'data.log'), 'data'); mkdirSync(join(folder, 'node_modules')); }, 'logs/data.log'],
    ] as const) rows.push({ case: name, observed: await endedCase(ctx.universeRoot, name, mutate, { outcome: 'retained', code: 'folder-holds-files', paths: [path] }, true) });
    rows.push({ case: 'untracked', observed: await endedCase(ctx.universeRoot, 'untracked', folder => { writeFileSync(join(folder, 'untracked.txt'), 'keep'); mkdirSync(join(folder, 'node_modules')); }, { outcome: 'retained', code: 'folder-holds-files', paths: ['untracked.txt'] }, true) });
    rows.push({ case: 'symlink', observed: await endedCase(ctx.universeRoot, 'symlink', folder => { const outside = join(folder, '..', 'outside-target'); mkdirSync(outside); writeFileSync(join(outside, 'keep.txt'), 'keep'); symlinkSync(outside, join(folder, 'node_modules'), 'dir'); }, { outcome: 'cleaned', code: 'folder-removed' }) });
    assert.equal(existsSync(join(ctx.universeRoot, 'symlink', 'repo', 'outside-target', 'keep.txt')), true);
    const rebuildable = (folder: string) => { mkdirSync(join(folder, 'node_modules')); mkdirSync(join(folder, 'dist')); };
    const commit = (folder: string) => git(folder, ['commit', '--allow-empty', '-qm', 'made after the landing']);
    const cleaned = { outcome: 'cleaned', code: 'folder-removed' };
    // The last commit: one that exists only here stays and is named, one that GitHub or refs/op-keep/ holds does not hold the folder.
    rows.push({ case: 'detached-commit', observed: await endedCase(ctx.universeRoot, 'detached-commit', rebuildable, { outcome: 'retained', code: 'commit-only-here', names: 'head' }, true, false, false, { after: folder => { git(folder, ['checkout', '-q', '--detach']); commit(folder); } }) });
    rows.push({ case: 'commit-after-landing', observed: await endedCase(ctx.universeRoot, 'commit-after-landing', rebuildable, { outcome: 'retained', code: 'commit-only-here', names: 'head' }, true, false, false, { after: commit }) });
    rows.push({ case: 'commit-kept', observed: await endedCase(ctx.universeRoot, 'commit-kept', rebuildable, cleaned, false, false, false, { after: (folder, repo) => { commit(folder); git(repo, ['update-ref', 'refs/op-keep/scene', 'ended']); } }) });
    // The goal: only one that landed or was closed gives its folder back.
    for (const status of ['routed', 'written', 'verified', 'autopsy', 'ship', 'card', 'carded'])
      rows.push({ case: `goal-${status}`, observed: await endedCase(ctx.universeRoot, `goal-${status}`, rebuildable, { outcome: 'retained', code: 'goal-not-ended', names: status }, true, false, false, { status }) });
    rows.push({ case: 'goal-placed', observed: await endedCase(ctx.universeRoot, 'goal-placed', rebuildable, { outcome: 'retained', code: 'body-active' }, true, false, false, { status: 'placed' }) });
    rows.push({ case: 'pr-open', observed: await endedCase(ctx.universeRoot, 'pr-open', rebuildable, { outcome: 'retained', code: 'pr-not-ended' }, true, false, false, { pr: 'open' }) });
    for (const pr of ['CLOSED', 'on-main'] as const) rows.push({ case: `pr-${pr}`, observed: await endedCase(ctx.universeRoot, `pr-${pr}`, rebuildable, cleaned, false, false, false, { pr }) });
    rows.push({ case: 'goal-failed-pr-closed', observed: await endedCase(ctx.universeRoot, 'goal-failed-pr-closed', rebuildable, cleaned, false, false, false, { status: 'failed', pr: 'CLOSED' }) });
    // A process that works inside, one folder below.
    let worker: ReturnType<typeof spawn> | undefined;
    try {
      rows.push({ case: 'living-process', observed: await endedCase(ctx.universeRoot, 'living-process', rebuildable, { outcome: 'retained', code: 'process-inside' }, true, false, false, { after: folder => { worker = spawn('sleep', ['60'], { cwd: join(folder, 'dist'), stdio: 'ignore' }); } }) });
    } finally { worker?.kill('SIGKILL'); }
    // Keys and logins hold the folder also inside a place that a build makes again; the example certificates of a package do not.
    for (const [name, path] of [['env-in-dist', 'dist/.env'], ['login-in-dist', 'dist/deep/auth.json'], ['key-in-cache', 'node_modules/.cache/tool/server.pem']] as const)
      rows.push({ case: name, observed: await endedCase(ctx.universeRoot, name, folder => { rebuildable(folder); mkdirSync(join(folder, path, '..'), { recursive: true }); writeFileSync(join(folder, path), 'synthetic'); }, { outcome: 'retained', code: 'folder-holds-files', paths: [path] }, true) });
    rows.push({ case: 'package-certificate', observed: await endedCase(ctx.universeRoot, 'package-certificate', folder => { rebuildable(folder); mkdirSync(join(folder, 'node_modules', 'tls-example')); writeFileSync(join(folder, 'node_modules', 'tls-example', 'server.pem'), 'synthetic'); }, cleaned) });
    ctx.recorder.event('folder-cleanup', { cases: rows, observation: 'refusal names ignored paths; symlink target remains' });
    rmSync(join(ctx.universeRoot, 'rebuildable-only'), { recursive: true, force: true });
    return { ok: true };
  },
}];
