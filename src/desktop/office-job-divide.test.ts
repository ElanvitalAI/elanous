import { expect, test } from 'bun:test';
import { runOfficeJob } from './office-job.js';

test('divide entry prepares owned parts without execution ports', async () => {
  const result = await runOfficeJob({ kind: 'divide', pcs: ['b', 'a'], items: [
    { id: 's1', file: 'book', weight: 3 }, { id: 's2', file: 'book', weight: 1 },
    { id: 'x', file: 'other', weight: 2 },
  ] });
  expect(result.status).toBe('prepared');
  expect(result.parts.map(p => [p.pc, p.items.map(i => i.id)])).toEqual([['a', ['s1', 's2']], ['b', ['x']]]);
  expect(result.parts.every(p => p.resultFilename === `part-${p.id}.json`)).toBe(true);
});

test('divide entry rejects malformed inputs', async () => {
  await expect(runOfficeJob({ kind: 'divide', pcs: [], items: [] })).rejects.toThrow();
  await expect(runOfficeJob({ kind: 'divide', pcs: ['a'], items: [{ id: 'a', file: 'f', weight: NaN }] })).rejects.toThrow();
});
