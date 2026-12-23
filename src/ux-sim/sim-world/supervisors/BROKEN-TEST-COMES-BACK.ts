// BROKEN-TEST-COMES-BACK: a test on main keeps one goal id. When its cell of last time had moved to another board, the board refused the
// new cell and the failure stayed in the inbox without one. Everything here is the shipped inbox and board on the universe's own files.
import { getElanousConfigDirOverride, getElanousConfigDirOverrideSource, resetElanousConfigDir, setElanousConfigDir } from '../../../elanous-config-dir.js';
import { closeFailure, failures, submitFailure } from '../../../kit/failure-inbox/index.js';
import { listChecklist } from '../../../release-loop/checklist.js';
import { moveMany } from '../../../release-loop/feature-store.js';
import { releaseLine } from '../../../release-loop/release-line.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'BROKEN-TEST-COMES-BACK',
  title: 'A test that breaks again gets a cell on the working board although its old cell was archived',
  async run({ universeRoot: root, recorder }) {
    const env = { dir: process.env.ELANOUS_STATE_DIR, source: process.env.ELANOUS_STATE_DIR_SOURCE };
    process.env.ELANOUS_STATE_DIR = root; process.env.ELANOUS_STATE_DIR_SOURCE = 'explicit';
    const before = getElanousConfigDirOverride(), origin = getElanousConfigDirOverrideSource();
    setElanousConfigDir(root);
    try {
      const goalId = 'FU-MAIN-0123456789ABCDEF0123', name = 'src/a.test.ts > keeps its word', board = releaseLine().working;
      const breaks = () => submitFailure(name, { kind: 'test', ref: name, goalId, by: 'LAND' }, root);
      const has = (version: string) => listChecklist(version).items.some(i => i.id === goalId);
      const first = await breaks(), made = has(board);
      await closeFailure(first.id, 'test green receipt-1', root);
      moveMany([goalId], board, 'archive-sim', 'OP', undefined, undefined, 'finished');
      const parked = [has(board), has('archive-sim')];
      const second = await breaks(), row = failures(root).find(r => r.id === second.id)!;
      const seen = { made, parked, another: second.id !== first.id, back: has(board), kept: has('archive-sim'), error: row.error ?? null, cell: row.cell };
      recorder.event('test.back', seen);
      const want = { made: true, parked: [false, true], another: true, back: true, kept: true, error: null, cell: goalId };
      return JSON.stringify(seen) === JSON.stringify(want) ? { ok: true } : { ok: false, reason: 'The failure came back without a cell', diff: JSON.stringify({ seen, want }) };
    } finally {
      if (before) setElanousConfigDir(before, origin); else resetElanousConfigDir();
      for (const [k, v] of [['ELANOUS_STATE_DIR', env.dir], ['ELANOUS_STATE_DIR_SOURCE', env.source]] as const) if (v === undefined) delete process.env[k]; else process.env[k] = v;
    }
  },
}];
