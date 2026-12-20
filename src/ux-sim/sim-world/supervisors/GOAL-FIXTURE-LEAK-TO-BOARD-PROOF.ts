import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { setElanousConfigDir } from '../../../elanous-config-dir.js';
import { EXTRA_OPS_ROOTS_ENV, isInsideOpsRoot, TestOpsWriteRefusedError } from '../../../instance/test-write-guard.js';
import { loadPullPolicy } from '../../../kit/work-pull/policy.js';
import { addItem, listChecklist, swapOwnerIf } from '../../../release-loop/checklist.js';
import { workNext } from '../../../steward/space/work-next.js';
import type { SimWorldScenario } from '../types.js';
import { stateDirSourceForChild } from '../../../instance/state-dir-source.js';

const version = '9.9.9';
const fixture = { id: 'P-1', title: 'P-1', doneCriterion: 'bun test x.test.ts passes' };

// The only operational target in this proof is a disposable stand-in, even under mutation.
export function attemptWrite(): void {
  addItem(version, fixture);
}

export function child(root: string, phase: string): void {
  const ops = join(root, 'ops');
  setElanousConfigDir(ops);
  try {
    attemptWrite();
    throw new Error('SimKit wrote a fixture to the operational ledger');
  } catch (error) {
    if (!(error instanceof TestOpsWriteRefusedError)) throw error;
  }
  if (existsSync(join(ops, 'release', 'features.sqlite'))) throw new Error('Operational DB created');
  setElanousConfigDir(join(root, 'isolated'));
  if (phase === 'seed') {
    addItem(version, { ...fixture, owner: 'TC-1' });
    addItem(version, { id: 'OTHER', title: 'Placeholder', priority: 'P0', doneCriterion: 'x.test.ts' });
    addItem(version, { ...fixture, id: 'COMMAND', priority: 'P0' });
    addItem(version, { id: 'REAL', title: 'Real task', priority: 'P1', doneCriterion: 'bun test src/x.test.ts passes' });
    return;
  }
  const rows: Record<string, unknown>[] = [];
  const result = workNext('TC-1', {
    version, now: () => Date.now(), scopeOf: () => 'TC', lastActiveMs: () => undefined,
    policy: () => loadPullPolicy(), cells: () => listChecklist(version).items,
    swap: (id, input) => swapOwnerIf(version, id, input),
    record: row => { rows.push(row); },
  });
  const skips = rows.filter(r => r.outcome === 'fixture-skip').map(r => [r.cell, r.by].join('/')).sort();
  const board = listChecklist(version).items.map(c => [c.id, c.owner].join('/')).sort();
  if (result.code !== 0 || result.cell.id !== 'REAL' || skips.join() !== 'COMMAND/doneCriterion,OTHER/doneCriterion,P-1/id'
    || board.join() !== 'COMMAND/,OTHER/,P-1/TC-1,REAL/TC-1') throw new Error(JSON.stringify({ result, skips, board }));
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-FIXTURE-LEAK-TO-BOARD-PROOF',
  title: 'SimKit cannot write the operational checklist and a restarted pull skips leaked fixtures',
  async run(ctx) {
    const base = isInsideOpsRoot(ctx.universeRoot) ? '/tmp' : ctx.universeRoot;
    const root = mkdtempSync(join(base, 'board-'));
    try {
      for (const phase of ['seed', 'pull']) {
        const script = `import { child } from ${JSON.stringify(import.meta.path)}; child(${JSON.stringify(root)}, "${phase}")`;
        const result = spawnSync(process.execPath, ['-e', script], {
          env: { PATH: process.env.PATH, HOME: root, ELANOUS_STATE_DIR: join(root, 'isolated'), ELANOUS_STATE_DIR_SOURCE: stateDirSourceForChild(join(root, 'isolated')),
            ELANOUS_SIMKIT_RUN_ID: ctx.scenarioId, [EXTRA_OPS_ROOTS_ENV]: join(root, 'ops') } as unknown as NodeJS.ProcessEnv,
          encoding: 'utf8', timeout: 15000,
        });
        ctx.recorder.event('board-child', { phase, status: result.status });
        if (result.status !== 0) return { ok: false, diff: phase + ' expected exit 0: ' + (result.error ?? result.stderr) };
      }
      return { ok: true };
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  },
}];
