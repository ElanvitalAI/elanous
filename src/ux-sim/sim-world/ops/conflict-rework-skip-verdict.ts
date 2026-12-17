// A synthetic land repair pass with file-backed fake release boards in the isolated universe.
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { loadRepairCellPolicy, repairCellPass } from '../../../land-graph/repair-cell.js';
import type { PrInfo, TickResult } from '../../../land-graph/land-graph.js';
import { cellDoor, type ChecklistAddInput } from '../../../release-loop/checklist.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'CONFLICT-REWORK-SKIP-VERDICT',
  title: 'Land ticks dispatch repair-lane rework and reuse cross-board cells',
  async run(ctx) {
    const dir = join(ctx.universeRoot, `repair-${ctx.engine}-${ctx.seed}`);
    mkdirSync(dir, { recursive: true });
    const current = join(dir, 'current.json');
    const old = join(dir, 'old.json');
    writeFileSync(current, JSON.stringify(['LAND-REPAIR-105']));
    writeFileSync(old, JSON.stringify(['LAND-REPAIR-104']));
    const rows = (path: string): string[] => JSON.parse(readFileSync(path, 'utf8'));
    const mk = (number: number, state: PrInfo['state'] = 'OPEN'): PrInfo => ({ number, state, head: String(number).padEnd(40, 'a'), base: 'main', draft: false, title: 'Rework', author: 'author', files: ['src/a.ts'], headRef: `branch-${number}` });
    const prs = [mk(101), mk(102), mk(103), mk(104), mk(105), mk(106, 'CLOSED'), mk(107, 'MERGED'), mk(108)];
    const decisions: TickResult['decisions'] = prs.map(p => ({ pr: p.number, head: p.number === 108 ? 'b'.repeat(40) : p.head, action: 'skip', cls: 'merge-conflict', why: 'semantic conflict', next: { owner: 'author', action: 'rework' } }));
    const inputs: ChecklistAddInput[] = [];
    const deps = {
      policy: loadRepairCellPolicy,
      board: () => ({ version: '0.4.10', ids: new Set(rows(current)) }),
      add: (_version: string, input: ChecklistAddInput, opts?: { reuse?: boolean }) => {
        if (rows(old).includes(input.id) && !opts?.reuse) throw new Error('다른 판에 이미 있는 칸');
        cellDoor({ ...input, origin: { by: 'generator', generator: 'land-graph', purpose: 'work' } });
        inputs.push(input); writeFileSync(current, JSON.stringify([...rows(current), input.id]));
      },
    };
    const tick = repairCellPass(deps, decisions, new Map(prs.map(p => [p.number, p])), [], true);
    const got = tick.outcomes.map(o => `${o.pr}:${o.action}`);
    const expected = ['101:added', '102:added', '103:added', '104:reused', '105:skip', '106:skip', '107:skip'];
    if (JSON.stringify(got) !== JSON.stringify(expected) || tick.error) return simWorldFailure('batch mismatch', JSON.stringify(tick));
    if (JSON.stringify(rows(current)) !== JSON.stringify(['LAND-REPAIR-105', 'LAND-REPAIR-101', 'LAND-REPAIR-102', 'LAND-REPAIR-103', 'LAND-REPAIR-104']) || JSON.stringify(rows(old)) !== JSON.stringify(['LAND-REPAIR-104'])) return simWorldFailure('board mismatch', JSON.stringify(rows(current)));
    if (inputs.length !== 4 || inputs.some(i => i.contract?.contract !== 'goal-contract@1' || !i.body?.includes('repair lane rework verdict (merge-conflict)'))) return simWorldFailure('contract mismatch', JSON.stringify(inputs));
    const cap = repairCellPass({ ...deps, policy: () => ({ ...loadRepairCellPolicy(), perTickMax: 1 }), board: () => ({ version: '0.4.10', ids: new Set<string>() }), add: () => {} }, decisions.slice(0, 2), new Map(prs.map(p => [p.number, p])), [], true);
    if (JSON.stringify(cap.outcomes.map(o => [o.pr, o.action, o.action === 'skip' ? o.why : ''])) !== JSON.stringify([[101, 'added', ''], [102, 'skip', 'per_tick_max 1 reached']])) return simWorldFailure('cap mismatch', JSON.stringify(cap));
    ctx.recorder.event('repair-outcomes', { outcomes: got, contracts: inputs.length, cap: 'pinned' });
    return { ok: true };
  },
}];
