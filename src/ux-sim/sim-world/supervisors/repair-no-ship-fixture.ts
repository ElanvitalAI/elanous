import { execFileSync, type ChildProcess } from 'node:child_process';
import { EventEmitter } from 'node:events';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { createChildHarnessFleetDriver, realChildHarnessHost } from '../../../worker/fleet-child-harness.js';
import { loadWorkerFleetPolicy } from '../../../worker/fleet.js';
import { runSelfImplement } from '../../../self-implement/orchestrator.js';
import { seams } from '../../../self-implement/test-seams.js';

export async function runRepair(root: string, mode: 'blocked' | 'ship-error' | 'explained' | 'unavailable') {
  const repo = join(root, mode); mkdirSync(repo, { recursive: true });
  const git = (cwd: string, args: readonly string[]) => execFileSync('git', ['-C', cwd, '-c', 'user.name=sim', '-c', 'user.email=sim@example.invalid', ...args], { encoding: 'utf8' });
  git(repo, ['init', '-q', '-b', 'main']);
  git(repo, ['commit', '-q', '--allow-empty', '-m', 'base']);
  const head = git(repo, ['rev-parse', 'HEAD']).trim();
  git(repo, ['branch', `capsule-base/${head}`, head]);
  const implementation = mode === 'explained' || mode === 'unavailable' ? await runSelfImplement({
    feature: 'Repair fixture', completion: 'worktree-only', memory: false,
    seams: seams({ createWorktree: async () => ({ path: repo, branch: 'fixture' }),
      implement: async () => ({ ok: true, summary: mode === 'explained' ? 'The violet lantern was already aligned.\nThe checkout produced no new artifact.' : '' }) }),
  }) : null;
  let started = false;
  const driver = createChildHarnessFleetDriver({ ...realChildHarnessHost,
    git(cwd, args) {
      if (mode === 'ship-error' && started && args[0] === 'status' && args[1] === '--porcelain') throw new Error('shipping disk unavailable');
      return git(cwd, args);
    },
    start() {
      const child = new EventEmitter() as EventEmitter & { stdout: EventEmitter; stderr: EventEmitter; kill: () => boolean };
      child.stdout = new EventEmitter(); child.stderr = new EventEmitter(); child.kill = () => true;
      setTimeout(() => { started = true; child.stdout.emit('data', Buffer.from(JSON.stringify(mode === 'blocked'
        ? { stage: 'distinct-blocker', ok: false, runId: 'run-1' }
        : implementation ?? { stage: 'worktree-completed', ok: true, runId: 'run-1' }) + '\n')); child.emit('close', 0); }, 5);
      return child as unknown as ChildProcess;
    },
  }, { env: { SHIP_SIM: 'yes', ELANOUS_REPAIR_HEAD: head, ELANOUS_REPAIR_BASE: head },
    shipToHqPolicy: { env: 'SHIP_SIM', value: 'yes', from: 'graph', runtime: 'graph', branchPrefix: 'sim/' },
    repairMark: { trailer: 'Land-Repair', value: 'sim' }, spotCheckpointPolicy: null, rulesGatePolicy: null, afterDone: null,
    graphTerminals: { 'distinct-blocker': 'failed', 'worktree-completed': 'done' }, graphNodeKinds: {},
  });
  const policy = loadWorkerFleetPolicy().drivers['child-harness']!;
  const spawned = await driver.spawn({ goal: 'repair', owner: 'sim', params: { repo, repairPr: 123, goalId: 'REPAIR-SIM' } }, policy, () => {});
  await driver.cleanup!(spawned.ref, policy);
  const result = driver.end(spawned.ref);
  if (!result) throw new Error('missing repair outcome');
  const collected = await driver.collect!(spawned.ref, policy, result.state === 'done' ? 'done' : 'failed');
  if (!collected.result) throw new Error('missing repair summary');
  return { ...result, summary: collected.result.summary };
}
