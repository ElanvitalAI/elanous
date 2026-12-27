import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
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

export interface BoardChildObservation {
  refused: boolean;
  reason: string | null;
  boardFileExists: boolean;
}

// The only operational target in this proof is a disposable stand-in, even under mutation.
export function attemptWrite(): void {
  addItem(version, fixture);
}

export function child(root: string, phase: string): BoardChildObservation {
  const ops = join(root, 'ops');
  setElanousConfigDir(ops);
  if (phase === 'ordinary') {
    attemptWrite();
    const found = listChecklist(version).items.some(item => item.id === fixture.id);
    if (!found) throw new Error(`ordinary write: expected fixture on board; observed ${found}`);
    const boardFileExists = existsSync(join(ops, 'release', 'features.sqlite'));
    if (!boardFileExists) throw new Error('ordinary write: expected board file; observed absent');
    return { refused: false, reason: null, boardFileExists };
  }
  let reason: string | null = null;
  try {
    attemptWrite();
    throw new Error(`${phase}: expected operational write refusal; observed success`);
  } catch (error) {
    if (!(error instanceof TestOpsWriteRefusedError)) throw new Error(`${phase}: expected TestOpsWriteRefusedError; observed ${String(error)}`);
    reason = error.message;
    if (phase === 'test' && !error.message.includes('NODE_ENV=test') && !error.message.includes('Bun.main=test-file')) {
      throw new Error(`test: expected test runner reason; observed ${error.message}`);
    }
  }
  const boardFileExists = existsSync(join(ops, 'release', 'features.sqlite'));
  if (boardFileExists) throw new Error(`${phase}: expected no board file; observed features.sqlite`);
  if (phase === 'test') return { refused: true, reason, boardFileExists };
  setElanousConfigDir(join(root, 'isolated'));
  if (phase === 'seed') {
    // Keep a fixture active on the board immediately before the working board. The
    // atomic claim must exclude it too; checking only `version` would make REAL
    // lose its WIP slot after the restart.
    addItem('9.9.8', { ...fixture, id: 'P-OLD', owner: 'TC-1' });
    addItem(version, { ...fixture, owner: 'TC-1' });
    addItem(version, { id: 'OTHER', title: 'Placeholder', priority: 'P0', doneCriterion: 'x.test.ts' });
    addItem(version, { ...fixture, id: 'COMMAND', priority: 'P0' });
    addItem(version, { id: 'REAL', title: 'Real task', priority: 'P1', doneCriterion: 'bun test src/x.test.ts passes' });
    return { refused: true, reason, boardFileExists };
  }
  const rows: Record<string, unknown>[] = [];
  const result = workNext('TC-1', {
    version, now: () => Date.now(), walkedVersions: ['9.9.8', version], scopeOf: () => 'TC', lastActiveMs: () => undefined,
    policy: () => loadPullPolicy(), cells: () => listChecklist(version).items,
    swap: (id, input) => swapOwnerIf(version, id, input),
    record: row => { rows.push(row); },
  });
  const skips = rows.filter(r => r.outcome === 'fixture-skip').map(r => [r.cell, r.by].join('/')).sort();
  const board = listChecklist(version).items.map(c => [c.id, c.owner].join('/')).sort();
  const earlier = listChecklist('9.9.8').items.map(c => [c.id, c.owner].join('/')).sort();
  if (result.code !== 0 || result.cell.id !== 'REAL' || skips.join() !== 'COMMAND/doneCriterion,OTHER/doneCriterion,P-1/id'
    || board.join() !== 'COMMAND/,OTHER/,P-1/TC-1,REAL/TC-1' || earlier.join() !== 'P-OLD/TC-1')
    throw new Error(`pull: expected REAL, three fixture skips and unchanged fixtures across boards; observed ${JSON.stringify({ result, skips, board, earlier })}`);
  return { refused: true, reason, boardFileExists };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-FIXTURE-LEAK-TO-BOARD-PROOF',
  title: 'SimKit cannot write the operational checklist and a restarted pull skips leaked fixtures',
  async run(ctx) {
    const base = isInsideOpsRoot(ctx.universeRoot) ? '/tmp' : ctx.universeRoot;
    const root = mkdtempSync(join(base, 'board-'));
    try {
      const env = { PATH: process.env.PATH, HOME: root, ELANOUS_STATE_DIR: join(root, 'isolated'),
        ELANOUS_STATE_DIR_SOURCE: stateDirSourceForChild(join(root, 'isolated')), [EXTRA_OPS_ROOTS_ENV]: join(root, 'ops') } as unknown as NodeJS.ProcessEnv;
      const testFile = join(root, 'board-child.test.ts');
      writeFileSync(testFile, `import { test } from 'bun:test'; import { child } from ${JSON.stringify(import.meta.path)}; test('board refusal', () => console.log(JSON.stringify(child(${JSON.stringify(root)}, 'test'))));`);
      const testRun = spawnSync(process.execPath, ['test', testFile], { env, encoding: 'utf8', timeout: 15000 });
      const testOutput = `${testRun.stdout ?? ''}${testRun.stderr ?? ''}`;
      ctx.recorder.event('board-child', { phase: 'test', status: testRun.status, output: testOutput });
      if (testRun.status !== 0) return { ok: false, diff: `test runner: expected exit 0; observed status ${testRun.status}, ${testRun.error ?? testOutput}` };
      const observation = testOutput.split(/\r?\n/u).map(line => {
        try { return JSON.parse(line) as Partial<BoardChildObservation>; } catch { return null; }
      }).find(value => value && 'refused' in value);
      if (observation?.refused !== true) return { ok: false, diff: `test refusal: expected refused=true; observed ${JSON.stringify(observation)}` };
      if (typeof observation.reason !== 'string' || (!observation.reason.includes('NODE_ENV=test') && !observation.reason.includes('Bun.main=test-file')))
        return { ok: false, diff: `test reason: expected test runner reason; observed ${JSON.stringify(observation.reason)}` };
      if (observation.boardFileExists !== false) return { ok: false, diff: `test board file: expected absent; observed ${JSON.stringify(observation.boardFileExists)}` };
      const ordinaryScript = `import { child } from ${JSON.stringify(import.meta.path)}; child(${JSON.stringify(root)}, 'ordinary')`;
      const ordinary = spawnSync(process.execPath, ['-e', ordinaryScript], { env, encoding: 'utf8', timeout: 15000 });
      ctx.recorder.event('board-child', { phase: 'ordinary', status: ordinary.status });
      if (ordinary.status !== 0) return { ok: false, diff: `ordinary: expected exit 0; observed status ${ordinary.status}, ${ordinary.error ?? ordinary.stderr}` };
      rmSync(join(root, 'ops'), { recursive: true, force: true });
      for (const phase of ['seed', 'pull']) {
        const script = `import { child } from ${JSON.stringify(import.meta.path)}; child(${JSON.stringify(root)}, "${phase}")`;
        const result = spawnSync(process.execPath, ['-e', script], {
          env: { PATH: process.env.PATH, HOME: root, ELANOUS_STATE_DIR: join(root, 'isolated'), ELANOUS_STATE_DIR_SOURCE: stateDirSourceForChild(join(root, 'isolated')),
            ELANOUS_SIMKIT_RUN_ID: ctx.scenarioId, [EXTRA_OPS_ROOTS_ENV]: join(root, 'ops') } as unknown as NodeJS.ProcessEnv,
          encoding: 'utf8', timeout: 15000,
        });
        ctx.recorder.event('board-child', { phase, status: result.status });
        if (result.status !== 0) return { ok: false, diff: `${phase}: expected exit 0; observed status ${result.status}, ${result.error ?? result.stderr}` };
      }
      return { ok: true };
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  },
}];
