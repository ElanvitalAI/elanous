import { execFileSync } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { createChildHarnessFleetDriver, realChildHarnessHost } from '../../../worker/fleet-child-harness.js';
import { loadWorkerFleetPolicy } from '../../../worker/fleet.js';
import { loadElanWorkdirPolicy, resolveElanWorkdirContract } from '../../../worker/workdir-contract.js';
import type { WorkspaceReceipt } from '../../../worker/child-workspace-ladder.js';
import type { SimWorldScenario } from '../types.js';

export async function exerciseWorkspace(root: string, edge: 'shared' | 'unsupported' | 'partial') {
  const repo = join(root, 'repo'); mkdirSync(repo, { recursive: true });
  const git = (...args: string[]) => execFileSync('git', ['-C', repo, ...args], { encoding: 'utf8' }).trim();
  git('init', '-q');
  writeFileSync(join(repo, 'value.txt'), 'base\n'); git('add', '.');
  git('-c', 'user.name=sim', '-c', 'user.email=sim@example.invalid', 'commit', '-qm', 'base');
  const base = loadWorkerFleetPolicy().drivers['child-harness']!;
  const policy = { ...base, defaultRuntime: 'sim', runtimes: { sim: ['sh', '-c', 'printf \'{"reply":"done","sessionId":"sim"}\\n\'', '{goal}'] } };
  const loaded = loadElanWorkdirPolicy();
  const wp = { ...loaded, cleanup: { ...loaded.cleanup, onFailed: 'remove' as const } };
  const contract = resolveElanWorkdirContract({ run: 'workspace-proof', universe: 'test', prodRoot: join(root, 'prod'),
    stateRoot: join(root, 'state'), configDir: join(root, 'config'), stateDirSource: 'explicit',
    runtimeRoot: process.cwd(), installed: false, execPath: process.execPath, installedEln: null,
    repo, worktreeRoot: 'children', salvageRoot: 'salvage', parentEnv: { PATH: process.env.PATH },
  }, wp);
  const receipts: (WorkspaceReceipt & { spawnMs: number })[] = [];
  const children: string[] = [];
  let cloneAttempts = 0;
  const driver = createChildHarnessFleetDriver(realChildHarnessHost, {
    salvagePushPolicy: null, afterDone: null, rulesGatePolicy: null, shipToHqPolicy: null,
    cloneWorkspace(source, target) {
      cloneAttempts++;
      if (edge === 'unsupported') throw new Error('synthetic unsupported filesystem');
      for (const name of readdirSync(source)) if (name !== '.git') cpSync(join(source, name), join(target, name), { recursive: true });
      if (edge === 'partial') { writeFileSync(join(target, 'partial.txt'), 'must disappear'); throw new Error('synthetic partial clone'); }
    },
  });
  try {
    // Four children is the cell's explicit fleet acceptance fixture, not a performance threshold.
    for (let i = 0; i < 4; i++) {
      const child = await driver.spawn({ goal: 'Inspect the fixture', owner: 'sim', params: { repo, workdir: contract } }, policy, event => {
        if (event.kind === 'output' && event.text.startsWith('child workspace spawned ')) receipts.push(JSON.parse(event.text.slice('child workspace spawned '.length)));
      });
      children.push(child.ref);
    }
    const rows = git('worktree', 'list', '--porcelain').split('\n').filter(s => s.startsWith('worktree ')).map(s => s.slice(9));
    const paths = children.map(id => rows.find(p => p.endsWith(`/${id}`))!);
    if (paths.some(p => !p)) throw Error('child workspace missing');
    writeFileSync(join(paths[0]!, 'value.txt'), 'child edit\n');
    const isolated = paths.slice(1).every(p => readFileSync(join(p, 'value.txt'), 'utf8') === 'base\n');
    const clean = paths.every(p => !existsSync(join(p, 'partial.txt')));
    const snapshots = new Set(receipts.map(r => r.snapshot).filter(Boolean));
    const expectedRung = edge === 'shared' ? 'cow' : 'worktree';
    const allocation = cloneAttempts === children.length && receipts.length === children.length && receipts.every(r => r.rung === expectedRung
      && r.allocatedBytes !== null && Number.isFinite(r.allocationMs) && Number.isFinite(r.spawnMs));
    for (const id of children) { await driver.stop(id, 'simulation complete'); await driver.cleanup!(id, policy); }
    children.length = 0;
    const collected = git('worktree', 'list', '--porcelain').split('\n').filter(s => s.startsWith('worktree ')).length === 1;
    return { ok: isolated && clean && allocation && collected && (edge !== 'shared' || snapshots.size === 1),
      isolated, clean, allocation, collected, snapshots: snapshots.size, receipts };
  } finally {
    for (const id of children) { await driver.stop(id, 'simulation cleanup'); await driver.cleanup!(id, policy); }
  }
}
export const simWorldScenarios: readonly SimWorldScenario[] = (['shared', 'unsupported', 'partial'] as const).map(edge => ({
  id: edge === 'shared' ? 'GOAL-CHILD-HARNESS-WORKSPACE-LADDER-PROOF' : `CHILD-WORKSPACE-${edge.toUpperCase()}`,
  title: `Child harness workspace ladder: ${edge}`,
  async run(ctx) {
    const result = await exerciseWorkspace(ctx.universeRoot, edge);
    ctx.recorder.event('workspace-receipt', result);
    return result.ok ? { ok: true } : { ok: false, reason: 'workspace-contract', diff: JSON.stringify(result) };
  },
}));
