import { runOfficeJob } from '../../../desktop/office-job.js';
import type { JobItem } from '../../../rtcu/multi-os/split-parts.js';

async function prepare(items: readonly JobItem[], pcs: readonly string[]) {
  const result = await runOfficeJob({ kind: 'divide', items, pcs });
  if (result.status !== 'prepared') throw Error(`Expected prepared job, observed ${result.status}`);
  return result.parts;
}
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'WINGRID-JOB-SPLIT-INTO-PARTS',
  title: 'Split workbook jobs across Windows PCs',
  async run(ctx) {
    const items = Array.from({ length: 120 }, (_, i) => ({ id: `item-${i}`, file: `file-${Math.floor(i / 2)}`, weight: 1 + (i * 17 + ctx.seed) % 23 }));
    // Include 120 distinct files and multiple pieces for one file.
    items.push(...Array.from({ length: 60 }, (_, i) => ({ id: `extra-${i}`, file: `file-${i + 60}`, weight: 1 + (i * 13 + ctx.seed) % 23 })));
    const pcs = ['win-c', 'win-a', 'win-b'];
    const parts = await prepare(items, pcs);
    const failures: string[] = [];
    const check = (ok: boolean, message: string) => { if (!ok) failures.push(message); };
    check(parts.length === 3 && parts.map(p => p.pc).join(',') === 'win-a,win-b,win-c', `Expected three distinct PC owners, observed ${parts.map(p => p.pc)}`);
    const actual = parts.flatMap(p => p.items.map(i => i.id)).sort();
    check(JSON.stringify(actual) === JSON.stringify(items.map(i => i.id).sort()), `Expected all 180 items once, observed ${actual.length} assignments`);
    const files = new Map<string, string>();
    for (const part of parts) for (const item of part.items) {
      const owner = files.get(item.file);
      check(!owner || owner === part.pc, `Expected ${item.file} on one PC, observed ${owner} and ${part.pc}`);
      files.set(item.file, part.pc);
    }
    check(files.size === 120, `Expected 120 files, observed ${files.size}`);
    const weights = parts.map(p => p.weight);
    check(Math.max(...weights) - Math.min(...weights) <= 46, `Expected weight spread at most 46, observed ${weights}`);
    check(parts.every(p => p.resultFilename === `part-${p.id}.json` && /^[0-9a-f]{64}$/.test(p.id)), 'Expected a content ID and matching result filename for every part');
    check(JSON.stringify(parts) === JSON.stringify(await prepare([...items].reverse(), [...pcs].reverse())), 'Expected identical parts and IDs for reversed input');
    const few = await prepare([{ id: 'only', file: 'one', weight: 1 }], pcs);
    check(few.length === 3 && few.filter(p => p.items.length === 0).length === 2, `Expected two empty parts for one item, observed ${few.map(p => p.items.length)}`);
    const heavy = await prepare([{ id: 'h', file: 'h', weight: 100 }, { id: 'a', file: 'a', weight: 2 }, { id: 'b', file: 'b', weight: 1 }], pcs);
    check(heavy.map(p => p.weight).join(',') === '100,2,1', `Expected heavy item alone and weights 100,2,1, observed ${heavy.map(p => p.weight)}`);
    return failures.length ? simWorldFailure(failures.join('; '), failures.join('; ')) : { ok: true };
  },
}];
