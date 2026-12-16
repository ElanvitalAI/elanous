// POST-LAND-CORE-43429 (JUDGE-BUTLER bounce 12-15: «missing C1 sim land/GOAL-POST-LAND-CORE-43429-PROOF — the landing PR
// does not use this scene → scene supply»): the two #43429 review musts as a registered land sim scene. The scene drives the
// same real parts src/worker/fleet-organ-workdir.test.ts drives (in-memory store, synthetic els answers, a throwaway git
// repo) — no real host, no network, no operating state.
//   GOAL-POST-LAND-CORE-43429-PROOF  C1+U1: an unparsed `els new` answer keeps the checkout (workspace + worktree) for its
//                                     owner — the worker is failed AND the checkout files survive with a report naming
//                                     the worktree, so nothing is lost (PR #45656 must #2) · an ignored-file checkout is
//                                     also left for the owner (must #1)
// 🔗 src/worker/fleet-hand.ts (unparsed map) · src/worker/fleet-organ-workdir.ts (ignored-file cleanup) · PR #45656 · cell POST-LAND-CORE-43429
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createHandFleetDriver } from '../../../../src/worker/fleet-hand.js';
import { createWorkerFleet, loadWorkerFleetPolicy } from '../../../../src/worker/fleet.js';
import { WorkerRegistryStore } from '../../../../src/nexus/worker-registry/store.js';
import { loadElanWorkdirPolicy, resolveElanWorkdirContract } from '../../../../src/worker/workdir-contract.js';
import type { SimWorldScenario } from '../types.js';

const id = 'GOAL-POST-LAND-CORE-43429-PROOF';

function makeSyntheticRepo(root: string): string {
  const repo = join(root, 'repo');
  mkdirSync(join(repo, 'wt/hand-body'), { recursive: true });
  const git = (cwd: string, args: string[]) => execFileSync('git', args, { cwd, encoding: 'utf8' });
  git(repo, ['init', '-q']);
  git(repo, ['config', 'user.email', 'hand@example.test']);
  git(repo, ['config', 'user.name', 'hand']);
  writeFileSync(join(repo, 'README'), 'base\n');
  writeFileSync(join(repo, '.gitignore'), 'secret\n');
  git(repo, ['add', 'README', '.gitignore']);
  git(repo, ['commit', '-qm', 'base']);
  return repo;
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id,
  title: 'An unparsed els-new answer and an ignored-file checkout keep the hand checkout for its owner (#43429 review musts, as a sim scene)',
  async run(ctx) {
    const root = mkdtempSync(join(tmpdir(), 'post-land-43429-'));
    const failures: string[] = [];
    const check = (claim: string, pass: boolean, detail: string) => {
      ctx.recorder.event('done-when', { claim, pass, detail, source: 'synthetic' });
      if (!pass) failures.push(`${claim}: ${detail}`);
    };
    try {
      const repo = makeSyntheticRepo(root);
      const stateRoot = join(root, 'test');
      const run = resolveElanWorkdirContract({
        run: 'run', universe: 'test', prodRoot: join(root, 'prod'), stateRoot, configDir: stateRoot,
        stateDirSource: 'explicit', runtimeRoot: root, execPath: '/synthetic/bun', installed: false,
        installedEln: null, repo, worktreeRoot: 'wt', salvageRoot: null,
        parentEnv: { PATH: '/usr/bin:/bin', LANG: 'C' },
      }, loadElanWorkdirPolicy());
      const policy = loadWorkerFleetPolicy();
      const store = new WorkerRegistryStore(':memory:');

      // C1+U1 — must #2: an unparsable els-new answer must not lose the allocated checkout.
      let unLeft: readonly { readonly path: string; readonly reason: string }[] | undefined;
      let unSummary = '';
      let unState = '';
      {
        const answer = 'not-json';
        const hand = createHandFleetDriver(async () => ({ exitCode: 0, message: answer }));
        const fleet = createWorkerFleet({ store, drivers: [hand], policy });
        const spawned = await fleet.spawn({ target: 'hand', owner: 'OP', cellId: 'fixture', params: { ws: 'fixture', cwd: root, workdir: run } });
        check('C1.spawn-unparsed', spawned.ok, JSON.stringify(spawned.ok ? spawned.workerId : spawned.refused));
        if (spawned.ok) {
          const result = await fleet.collect(spawned.workerId);
          if ('refused' in result) throw new Error(result.refused);
          unState = result.state;
          unSummary = result.result?.summary ?? '';
          unLeft = result.cleanup?.left;
          check('C1.unparsed-failed', result.state === 'failed', `state=${result.state}`);
          check('C1.unparsed-reported', unSummary.includes(`els new answered without a pane: ${answer}`), unSummary);
          check('C1.unparsed-checkout-kept', (unLeft?.length ?? 0) === 1 && existsSync(unLeft![0]!.path), `left=${JSON.stringify(unLeft)}`);
          check('C1.unparsed-row-failed', store.getWorker(spawned.workerId)?.actualState === 'failed', store.getWorker(spawned.workerId)?.actualState ?? 'absent');
          writeFileSync(join(unLeft![0]!.path, 'secret'), 'owner\n');
          const again = await fleet.collect(spawned.workerId);
          if ('refused' in again) throw new Error(again.refused);
          check('C1.unparsed-ignored-kept', (again.cleanup?.left?.length ?? 0) === 1 && existsSync(join(unLeft![0]!.path, 'secret')), JSON.stringify(again.cleanup?.left));
        }
      }

      // C1 — must #1: a normal pane's ignored-file checkout is left for the owner too.
      {
        let worktree = '';
        const hand = createHandFleetDriver(async (request) => {
          if (request.op === 'new') worktree = request.cwd;
          return { exitCode: 0, message: request.op === 'new' ? '{"pane":"p1"}' : 'ok' };
        });
        const fleet = createWorkerFleet({ store, drivers: [hand] });
        const spawned = await fleet.spawn({ target: 'hand', owner: 'OP', params: { ws: 'fixture', cwd: root, workdir: run } });
        if (spawned.ok) {
          writeFileSync(join(worktree, 'secret'), 'keep\n');
          await fleet.stop('worker-p1', 'fixture done');
          const result = await fleet.collect('worker-p1');
          if ('refused' in result) throw new Error(result.refused);
          check('C1.normal-ignored-kept', (result.cleanup?.left?.length ?? 0) === 1 && existsSync(join(worktree, 'secret')), JSON.stringify(result.cleanup?.left));
        } else {
          check('C1.normal-ignored-kept', false, `spawn refused: ${spawned.refused}`);
        }
      }

      // E1 — an unrelated input keeps the prior outcome: a second unparsed worker with no ignored files still
      // reports the worktree for its owner (the same outcome shape, not an accidental deletion).
      {
        const hand = createHandFleetDriver(async () => ({ exitCode: 0, message: '{"pane":{}}' }));
        const fleet = createWorkerFleet({ store, drivers: [hand], policy });
        const spawned = await fleet.spawn({ target: 'hand', owner: 'OP', cellId: 'fixture', params: { ws: 'fixture', cwd: root, workdir: run } });
        if (spawned.ok) {
          const result = await fleet.collect(spawned.workerId);
          if ('refused' in result) throw new Error(result.refused);
          check('E1.same-outcome', result.state === 'failed' && (result.cleanup?.left?.length ?? 0) === 1, `state=${result.state} left=${JSON.stringify(result.cleanup?.left)}`);
        } else {
          check('E1.same-outcome', false, `spawn refused: ${spawned.refused}`);
        }
      }

      return failures.length === 0 ? { ok: true } : { ok: false, diff: failures.join('\n') };
    } finally {
      try { rmSync(root, { force: true, recursive: true }); } catch { /* the kept checkout may make removal fail — that is the point */ }
    }
  },
}];
