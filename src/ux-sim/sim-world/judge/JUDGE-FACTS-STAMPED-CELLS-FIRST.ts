import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { CellIn } from '../../../judge-butler/done-when.js';
import type { GoalContract } from '../../../kit/goal-contract/index.js';
import type { Measurement } from '../../../kit/undo-records/assessment.js';
import { sealRecord } from '../../../kit/undo-records/seal.js';
import { writeUndoStore } from '../../../kit/undo-records/store.js';
import { orderedFactsRead } from '../../../kit/pr-facts/read-order.js';
import { measureEmptiedCache } from './JUDGE-FACTS-STAMPED-CELLS-FIRST-cache.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: SimWorldScenario[] = [{
  id: 'JUDGE-FACTS-STAMPED-CELLS-FIRST', title: 'Stamped cells have their facts read first',
  async run(ctx) {
    const root = join(ctx.universeRoot, 'stamped-facts');
    mkdirSync(root, { recursive: true });
    const proof = { kind: 'sim', ref: 'judge/example', status: 'exists' } as const;
    const contract: GoalContract = { contract: 'goal-contract@1', core: [{ id: 'C1', claim: 'core', security4: 'none', proof }], edges: [{ id: 'E1', case: 'edge', expect: 'fixed', proof }], universe: [{ id: 'U1', universe: 'test', event: 'universe', proof }] };
    const cell = (id: string, pr: number, stamped = false): CellIn => ({ id, status: 'yellow', evidence: `#${pr}`, updatedAt: stamped ? '2026-12-20' : '2026-12-01', contract });
    const other = Array.from({ length: 3000 }, (_, i) => cell(`other-${i}`, i + 10001));
    const priority = [cell('first', 14001, true), cell('second', 14002, true), cell('third', 14003, true)];
    const cells = [...other, ...priority, cell('shared', 14001)];
    const records: Measurement[] = priority.flatMap(c => ['C1', 'E1', 'U1'].map(row => ({ cell: c.id, row, part: 'part', rowHash: '', scene: '', sceneFiles: {}, productFiles: {}, commit: '', patch: '', firstRedLine: '', greenSeeds: [], without: 'red' as const, server: '', time: '' })));
    writeUndoStore(root, [], records);
    const all = new Set([...other.map((_, i) => i + 10001), 14001, 14002, 14003]);
    const sources = { merged: new Map([...all].map(pr => [pr, 'head'])), landedHead: () => null, mergedHead: () => null, receipt: () => null };
    const order = () => {
      let jobs: readonly number[] = [];
      orderedFactsRead({ cells, pending: new Set(), due: new Set(), stateRoot: root, sources: sources as never,
        batch: () => ({ open: () => ({ sources: { ...sources, cells: [] } }) } as never), handOff: result => { jobs = result; } })(all);
      return jobs;
    };
    writeFileSync(join(root, 'undo-records', 'records.jsonl'), 'unreadable');
    let fallback: readonly number[];
    try { fallback = order(); } catch (error) {
      return { ok: false, diff: `E1 unreadable records expected original place, observed error ${String(error)}` };
    }
    if (fallback[0] !== 10001 || fallback.indexOf(14001) !== 3000) return { ok: false, diff: `E1 unreadable records expected original place, observed first ${fallback[0]} and stamped position ${fallback.indexOf(14001)}` };
    writeFileSync(join(root, 'undo-records', 'records.jsonl'), records.map(r => JSON.stringify(sealRecord(root, r))).join('\n') + '\n');
    const metaFile = join(root, 'refresh-meta.json');
    writeFileSync(metaFile, JSON.stringify({ 10001: { head: 'head', files: ['src/change.ts'], body: '', title: '', textReadAt: 0 } }));
    const refreshSources = { ...sources, cells: [other[0]!] };
    let overlap: readonly number[] = [];
    orderedFactsRead({ cells, pending: new Set(), due: new Set(), stateRoot: root, sources: refreshSources as never,
      batch: () => ({ metaFile, now: () => 1_000_000_000, open: () => ({ sources: refreshSources }) } as never),
      handOff: result => { overlap = result; } })(all);
    if (overlap[3] !== 10001) return { ok: false, diff: `E1 overlapping refresh expected PR 10001 refreshed after stamped cells, observed index ${overlap.indexOf(10001)}` };
    const repeated = overlap.filter(pr => pr === 10001).length;
    if (repeated !== 1) return { ok: false, diff: `E1 no duplicate reads expected PR 10001 once, observed ${repeated} requests` };
    for (const missingRow of ['C1', 'E1', 'U1']) {
      const incomplete = records.filter(r => r.cell !== 'first' || r.row !== missingRow);
      writeFileSync(join(root, 'undo-records', 'records.jsonl'), incomplete.map(r => JSON.stringify(sealRecord(root, r))).join('\n') + '\n');
      const partial = order();
      if (partial.indexOf(14001) < 3000) return { ok: false, diff: `C1 every contract row expected missing ${missingRow} to prevent priority, observed position ${partial.indexOf(14001)}` };
    }
    const forged = records.map(r => r.cell === 'first' && r.row === 'C1' ? { ...sealRecord(root, r), part: 'changed' } : sealRecord(root, r));
    writeFileSync(join(root, 'undo-records', 'records.jsonl'), forged.map(r => JSON.stringify(r)).join('\n') + '\n');
    const invalid = order();
    if (invalid.indexOf(14001) < 3000) return { ok: false, diff: `C1 sealed records expected a changed seal to prevent priority, observed position ${invalid.indexOf(14001)}` };
    const green = records.map(r => sealRecord(root, r.cell === 'first' && r.row === 'C1' ? { ...r, without: 'green' } : r));
    writeFileSync(join(root, 'undo-records', 'records.jsonl'), green.map(r => JSON.stringify(r)).join('\n') + '\n');
    const notRed = order();
    if (notRed.indexOf(14001) < 3000) return { ok: false, diff: `C1 red records expected a green record to prevent priority, observed position ${notRed.indexOf(14001)}` };
    writeFileSync(join(root, 'undo-records', 'records.jsonl'), records.map(r => JSON.stringify(sealRecord(root, r))).join('\n') + '\n');
    const jobs = order();
    for (const pr of [14001, 14002, 14003]) if (!jobs.slice(0, 3).includes(pr)) return { ok: false, diff: `C1 stamped cell facts expected PR ${pr} before all other cells, observed position ${jobs.indexOf(pr)}` };
    const cacheDiff = await measureEmptiedCache(root, cells, [14001, 14002, 14003]);
    if (cacheDiff) return { ok: false, diff: cacheDiff };
    if (jobs.length !== all.size || new Set(jobs).size !== all.size) return { ok: false, diff: `E1 no duplicate reads expected ${all.size} unique PRs, observed ${jobs.length} requests and ${new Set(jobs).size} unique` };
    if (other.length !== 3000) return { ok: false, diff: `U1 empty saved facts expected 3000 landed PRs waiting, observed ${other.length}` };
    for (const pr of [14001, 14002, 14003]) if (jobs.indexOf(pr) >= 3) return { ok: false, diff: `U1 three far behind stamped cells expected PR ${pr} first, observed position ${jobs.indexOf(pr)}` };
    return { ok: true };
  },
}];
