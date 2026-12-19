import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { getElanousConfigDirOverride, getElanousConfigDirOverrideSource, resetElanousConfigDir, setElanousConfigDir } from '../../../elanous-config-dir.js';
import { addItem, listChecklist, setItem } from '../../../release-loop/checklist.js';
import { rolloverAtCutBoard } from '../../../release-loop/cut-rollover.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';
import { simCellContract } from '../fleet/cell-contract.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-RELEASE-ROLLOVER-DUP-ID-PROOF',
  title: 'A duplicate merges once at cut while the other four cells move',
  async run(ctx) {
    const before = getElanousConfigDirOverride(), origin = getElanousConfigDirOverrideSource();
    const root = mkdtempSync(join(ctx.universeRoot, 'rollover-'));
    const from = '9.9.1', to = '9.9.2', id = 'LAND-REPAIR-46951';
    const others = ['SIM-A', 'SIM-B', 'SIM-C', 'SIM-D'];
    try {
      for (const status of ['done', 'yellow'] as const) {
        setElanousConfigDir(join(root, status));
        for (const key of others) addItem(from, { id: key, title: key, contract: simCellContract(key) });
        const contract = simCellContract(id);
        addItem(from, { id, title: 'previous', contract, priority: 'P0', refs: ['AGENTS.md', 'README.md'] });
        addItem(to, { id, title: 'current', contract, priority: 'P2', refs: ['README.md'] }, { allowDuplicateId: true });
        setItem(from, id, { evidence: 'previous proof' }, 'OP');
        setItem(to, id, { status, evidence: 'current proof' }, 'OP');
        const cut = rolloverAtCutBoard({ from, to });
        const retry = rolloverAtCutBoard({ from, to });
        const board = listChecklist(to);
        const cell = board.items.find(item => item.id === id);
        const history = board.history.filter(row => row.id === id && row.field === 'rollover.merge');
        const observed = { moved: cut.moved, merged: cut.merged, left: listChecklist(from).items.length,
          ids: board.items.map(item => item.id).sort(), status: cell?.status, priority: cell?.priority,
          evidence: cell?.evidence, refs: cell?.refs, history: history.map(row => row.to),
          retried: [...retry.moved, ...retry.merged] };
        ctx.recorder.event('cut.rollover', observed);
        const proof = { evidence: 'current proof\nprevious proof', refs: ['README.md', 'AGENTS.md'], priority: status === 'done' ? 'P2' : 'P0' };
        const expected = { moved: others, merged: [id], left: 0, ids: [id, ...others], status,
          priority: proof.priority, evidence: proof.evidence, refs: proof.refs, history: [proof], retried: [] };
        if (JSON.stringify(observed) !== JSON.stringify(expected)) return simWorldFailure(JSON.stringify({ observed, expected }), status);
      }
      return { ok: true };
    } finally {
      if (before) setElanousConfigDir(before, origin); else resetElanousConfigDir();
      rmSync(root, { recursive: true, force: true });
    }
  },
}];
