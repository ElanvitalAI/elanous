import { elanousInvocation } from '../../instance/spawn-elanous.js';
import { mkdtempSync, rmSync, symlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { focusedTests } from '../../kit/smart-merge/repair-lane.js';
import { contractScenePlan, formatContractScene } from '../../kit/contract-gate/index.js';
import { raise, type IncidentIo } from '../../kit/incident/index.js';
import type { RepairCellDeps } from '../repair-cell.js';
import type { Car } from './plan.js';
import type { sh } from './live.js';

export async function checkLanded(car: Car, sha: string | undefined, repo: string, timeoutMs: number, runChild: typeof sh) {
  if (!sha || !/^[a-f0-9]{40}$/.test(sha)) throw Error('Missing main merge SHA');
  const root = mkdtempSync(join(tmpdir(), 'post-pregate-')), cwd = join(root, 'main');
  const git = (...args: string[]) => runChild('git', args, { cwd: repo, timeoutMs });
  const run = (...args: string[]) => runChild('bun', args, { cwd, timeoutMs });
  const cell = (...args: string[]) => {
    const inv = elanousInvocation(['work', 'cell', ...args], { cwd, bin: join(cwd, 'bin/elanous.mjs') });
    return runChild(inv.command, inv.args, { cwd, timeoutMs, env: inv.env });
  };
  try {
    const added = await git('worktree', 'add', '--detach', cwd, sha);
    if (added.rc) throw Error(added.out);
    symlinkSync(join(repo, 'node_modules'), join(cwd, 'node_modules'), 'dir');
    const tests = focusedTests(cwd, car.files ?? []);
    const focused = tests.length ? await run('test', ...tests.map(t => './' + t)) : null;
    const plan = await cell('core-proof', '--pr', String(car.pr), '--head', car.head, '--repo', cwd);
    const scenes = contractScenePlan(plan.out).map(formatContractScene);
    const proof = scenes.length ? await cell('contract-scenes', '--run', ...scenes) : null;
    const failed = [focused, plan, proof].filter(r => r?.rc);
    if (failed.length) throw Error(failed.map(r => r!.out.slice(-800)).join('\n'));
    if (!focused && !proof) throw Error('No focused tests or contract scenes measured');
  } finally {
    await git('worktree', 'remove', '--force', cwd);
    rmSync(root, { recursive: true, force: true });
  }
}

export function postFailure(car: Car, detail: string, cells: RepairCellDeps | null | undefined, io: IncidentIo | null) {
  const id = `POST-LAND-PREGATE-${car.pr}`, owner = 'TRAIN-MANAGER';
  const body = `PR #${car.pr} @${car.head} failed deferred pregate. Repair forward.\n${detail}`;
  try {
    const board = cells?.board();
    if (!cells || !board) throw Error('Board unavailable');
    if (!board.ids.has(id)) {
      const proof = { kind: 'sim', ref: `land/GOAL-${id}-PROOF`, status: 'new' } as const;
      cells.add(board.version, { id, owner: cells.policy().cell.owner, title: `Repair deferred pregate for #${car.pr}`,
        source: `PR #${car.pr}`, dispatchKind: 'code', body, contract: {
          contract: 'goal-contract@1', sim: { device: 'land', status: 'exists' },
          core: [{ id: 'C1', claim: `Deferred checks for #${car.pr} pass on main`, security4: 'unknown', proof }],
          edges: [{ id: 'E1', case: 'The original failure is reproducible before repair', expect: 'pinned', proof }],
          universe: [{ id: 'U1', universe: 'test', event: 'Replay the failing check with synthetic inputs', proof }],
        } });
    }
  } finally {
    if (!io || raise(io, { key: id, owner, by: 'LAND-GRAPH', detail: body, refs: [id] }, new Date()).outcome === 'refused')
      throw Error('Incident unavailable');
  }
}
