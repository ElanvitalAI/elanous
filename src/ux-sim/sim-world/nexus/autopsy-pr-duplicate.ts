import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { loadPipelineCheckPolicy } from '../../../kit/pipeline-check/index.js';
import { extractOpenPrCellIds } from '../../../kit/supply-watermark/index.js';
import { loadRefillPolicy, skipReason } from '../../../kit/supply-refill/index.js';
import { runSupplyRefill } from '../../../kit/supply-refill/live.js';
import type { ChecklistItem } from '../../../release-loop/checklist.js';
import type { SimWorldScenario } from '../types.js';

const id = 'AUTOPSY-PR-DUPLICATE';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id,
  title: 'Supply refill skips cells with an active PR across cell declaration formats',
  async run(ctx) {
    const policy = loadRefillPolicy();
    const inputs = [
      { id: 'LOOP-TICK-ORPHANS', title: 'fix trigger (LOOP-TICK-ORPHANS)', expected: 'open-pr' },
      { id: 'DISK-STEWARD-SWEEP-UNREGISTERED', body: 'Cell: DISK-STEWARD-SWEEP-UNREGISTERED', expected: 'open-pr' },
      { id: 'LAND-LED-FP-PER-PR', title: '[OP] p1 LAND-LED-FP-PER-PR — fingerprint', expected: 'open-pr' },
      { id: 'ACP-QUOTA-FAILOVER', body: 'Cell ACP-QUOTA-FAILOVER', expected: 'open-pr' },
      { id: 'UNRELATED-CELL', body: 'See cell UNRELATED-CELL for context.', expected: null },
      { id: 'CLOSED-CELL', body: 'Cell: CLOSED-CELL', state: 'CLOSED', expected: null },
      { id: 'LANDED-CELL', body: 'Cell: LANDED-CELL', state: 'MERGED', expected: 'landed-on-main' },
    ];
    const offset = ctx.seed % inputs.length;
    const rows = [...inputs.slice(offset), ...inputs.slice(0, offset)];
    const prs = rows.map(({ title, body, state }) => ({
      ...(title ? { title } : {}), ...(body ? { body } : {}), state: state ?? 'OPEN',
    }));
    const openPrCells = extractOpenPrCellIds(prs);
    const mainLog = 'fix: LANDED-CELL';
    const files = rows.flatMap(row => {
      const base = `src/kit/${row.id.toLowerCase()}`;
      return [`${base}.ts`, `${base}.test.ts`];
    });
    const cells: ChecklistItem[] = rows.map(row => ({
      id: row.id, title: 'Repair the cell', body: `대상 경로: src/kit/${row.id.toLowerCase()}.ts`,
      status: 'yellow', updatedAt: '', updatedBy: 'OP', owner: 'OP', priority: 'P2', dispatchKind: 'code',
      doneCriterion: 'The repaired cell passes its regression check',
    }));
    const empty = new Set<string>();
    for (const [index, row] of rows.entries()) {
      const observed = skipReason(cells[index]!, empty, {
        mainLog, openPrCells, conductorLive: empty, recentlyInjected: empty,
      }, policy);
      ctx.recorder.event('refill.cell', { cell: row.id, observed, synthetic: true });
      if (observed !== row.expected) return { ok: false, diff: `${row.id}: expected ${row.expected}, received ${observed}` };
    }

    const pipeline = loadPipelineCheckPolicy();
    const conductor = pipeline.sources.paths.conductor_dir?.replace('{stateRoot}', ctx.universeRoot);
    if (!conductor) return { ok: false, diff: 'Pipeline policy does not declare a conductor directory' };
    const now = new Date('2026-12-12T09:00:00Z');
    const pipelineDir = join(ctx.universeRoot, pipeline.run.stateDir);
    mkdirSync(conductor, { recursive: true });
    mkdirSync(pipelineDir, { recursive: true });
    writeFileSync(join(conductor, 'ledger.json'), JSON.stringify({ goals: {} }));
    writeFileSync(join(pipelineDir, 'last.json'), JSON.stringify({ facts: { at: now.toISOString(), idleHosts: ['synthetic'] } }));
    const { result } = await runSupplyRefill(ctx.universeRoot, {
      now: () => now,
      boards: () => [{ version: 'sim-board', items: cells }],
      openPrs: () => prs,
      git(args) {
        if (args[0] === 'log') return mainLog;
        if (args[0] === 'ls-tree') return files.join('\n');
        return '';
      },
      setCellBody: () => {},
      hotFiles: () => [],
    });
    const expected = rows.filter(row => row.expected === null).map(row => row.id).sort();
    const observed = [...result.injected].sort();
    ctx.recorder.event('refill.tick', { observed, skipped: result.skipped, synthetic: true });
    if (JSON.stringify(observed) !== JSON.stringify(expected)) {
      return { ok: false, diff: `Expected refill ${expected.join(', ')}, received ${observed.join(', ')} (${result.reason})` };
    }
    ctx.recorder.event('done-when', { cell: id, pass: true, synthetic: true });
    return { ok: true };
  },
}];
