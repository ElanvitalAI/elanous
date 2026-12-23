import { execFileSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { createChildHarnessFleetDriver, realChildHarnessHost } from '../../../worker/fleet-child-harness.js';
import { resolveCurrentElanWorkdir, loadElanWorkdirPolicy } from '../../../worker/workdir-contract.js';
import { acquireLiveSnapshot } from '../../../worker/capsule-snapshot-live.js';
import type { FleetDriverPolicy } from '../../../worker/fleet.js';
import type { SimWorldScenario } from '../types.js';

export async function baseShaFetchScene(root: string) {
  const origin = join(root, 'origin'); const repo = join(root, 'checkout'); const other = join(root, 'other'); const snapshotRepo = join(root, 'snapshot-checkout');
  mkdirSync(origin, { recursive: true });
  const git = (cwd: string, ...args: string[]) => execFileSync('git', ['-C', cwd, '-c', 'user.name=sim', '-c', 'user.email=sim@example.test', '-c', 'commit.gpgsign=false', ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
  git(origin, 'init', '-q', '-b', 'main');
  writeFileSync(join(origin, 'package.json'), '{"name":"capsule-sim","version":"1.0.0","dependencies":{"sim-dep":"file:./dep"}}');
  mkdirSync(join(origin, 'dep'));
  writeFileSync(join(origin, 'dep', 'package.json'), '{"name":"sim-dep","version":"1.0.0"}');
  execFileSync('bun', ['install', '--lockfile-only'], { cwd: origin, stdio: 'pipe' });
  git(origin, 'add', 'package.json', 'bun.lock', 'dep');
  git(origin, 'commit', '-q', '-m', 'initial');
  git(root, 'clone', '-q', origin, repo);
  git(root, 'clone', '-q', origin, other);
  git(root, 'clone', '-q', origin, snapshotRepo);
  git(origin, 'commit', '-q', '--allow-empty', '-m', 'new base');
  const sha = git(origin, 'rev-parse', 'HEAD');
  const missing = '1111111111111111111111111111111111111111';
  const calls: string[][] = [];
  const host = { ...realChildHarnessHost, git: (cwd: string, args: readonly string[], timeout?: number) => {
    if (args[0] === 'fetch') calls.push([...args]);
    return realChildHarnessHost.git(cwd, args, timeout);
  } };
  const policy: FleetDriverPolicy = { id: 'child-harness', label: 'child harness', contractKind: 'cli', receives: [], operations: ['spawn', 'collect', 'stop'], collectTailLines: 5,
    defaultRuntime: 'graph', runtimes: { graph: ['sh', '-c', 'echo done', '{goal_file}'] }, cost: { rssMb: null, minutes: null, source: 'test' }, workspaceDir: '.worktrees/capsule', salvageDir: '.worktrees/capsule-salvage' };
  const driver = createChildHarnessFleetDriver(host, { engineSettings: { engines: { graph: 'graph' }, graph: 'test.yaml', entrance: 'self-implement', goalFile: 'goal.md', doneArtifact: { graph: {}, agent: null, runtime: {} }, deliverableRuntime: {} }, graphTerminals: {}, graphNodeKinds: {}, salvagePushPolicy: null, shipToHqPolicy: null, env: {}, afterDone: null });
  let refusal = ''; let checkedOut = ''; let launched = false;
  try {
    const child = await driver.spawn({ goal: 'sim', owner: 'sim', params: { repo, base: sha } }, policy, () => {});
    launched = true;
    checkedOut = git(join(repo, '.worktrees/capsule', child.ref), 'rev-parse', 'HEAD');
    await driver.cleanup!(child.ref, policy);
  } catch (error) { refusal = String(error); }
  const successFetches = calls.filter(c => c.includes(sha)).length;
  const workdir = resolveCurrentElanWorkdir({ run: 'sim-base', repo: other, base: { ref: 'HEAD', sha } }, loadElanWorkdirPolicy());
  let contractHead = false;
  try {
    const child = await driver.spawn({ goal: 'sim', owner: 'sim', params: { workdir } }, policy, () => {});
    contractHead = git(join(other, '.worktrees/capsule', child.ref), 'rev-parse', 'HEAD') === sha;
    await driver.cleanup!(child.ref, policy);
  } catch { /* scene records the failure */ }
  const contractFetches = calls.filter(c => c.includes(sha)).length - successFetches;
  let snapshotReady = false; let snapshotError = '';
  try { const lease = await acquireLiveSnapshot(snapshotRepo, sha, 'sim', join(root, 'snapshot-state'), host.git); snapshotReady = true; await lease.release(); }
  catch (error) { snapshotError = String(error); }
  const snapshotSuccessFetches = calls.filter(c => c.includes(sha)).length - successFetches - contractFetches;
  let snapshotReason = '';
  try { await acquireLiveSnapshot(repo, missing, 'sim', join(root, 'state'), host.git); }
  catch (error) { snapshotReason = String(error); }
  const snapshotFetches = calls.filter(c => c.includes(missing)).length;
  let missingReason = '';
  try { await driver.spawn({ goal: 'sim', owner: 'sim', params: { repo, base: missing } }, policy, () => {}); }
  catch (error) { missingReason = String(error); }
  const missingFetches = calls.filter(c => c.includes(missing)).length - snapshotFetches;
  // The real snapshot pool seals trees read-only; the disposable world must be removable.
  execFileSync('chmod', ['-R', 'u+w', join(root, 'snapshot-state')]);
  return { launched, correctHead: checkedOut === sha, successFetches, contractHead, contractFetches, snapshotReady, snapshotError, snapshotSuccessFetches, snapshotFetches, snapshotNamedRefusal: snapshotReason.includes(missing), missingFetches, namedRefusal: missingReason.includes(missing), refusal };
}
export const simWorldScenarios: readonly SimWorldScenario[] = [{ id: 'CAPSULE-BASE-SHA-FETCH', title: 'Fetch a missing capsule base exactly once', async run(ctx) {
  const r = await baseShaFetchScene(ctx.universeRoot); ctx.recorder.event('base-sha-fetch', r);
  return r.launched && r.correctHead && r.successFetches === 1 && r.contractHead && r.contractFetches === 1 && r.snapshotReady && r.snapshotSuccessFetches === 1 && r.snapshotFetches === 1 && r.snapshotNamedRefusal && r.missingFetches === 1 && r.namedRefusal
    ? { ok: true as const } : { ok: false as const, reason: 'base SHA fetch mismatch', diff: JSON.stringify(r) };
} }];
