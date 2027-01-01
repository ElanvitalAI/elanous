import type { Shard, ShardRow } from '../../worker/map-reduce.js';

export type MeasuredGroup = { name: string; severity: string; rule: string; example: string };
export type MeasuredResult = { groups: { name: string; count: number | null }[]; other: string[]; inputCount: number; counted: number | null; open: string[] };

/** Validate the wire format before arithmetic: a missing count is not zero. */
export function reduceMeasured(shards: readonly Shard[], rows: readonly ShardRow[], groups: MeasuredGroup[]): MeasuredResult {
  const names = groups.map(g => g.name);
  const totals = new Map(names.map(name => [name, 0]));
  const other: string[] = [], open: string[] = [];
  let inputCount = 0, counted = 0, complete = true;
  for (const shard of shards) {
    const items = Array.isArray(shard.payload) ? shard.payload : [shard.payload];
    inputCount += items.length;
    const row = rows.find(r => r.shard === shard.id);
    try {
      if (!row?.ok) throw new Error('part did not complete');
      const data = JSON.parse(row.output);
      if (!data || !Array.isArray(data.groups) || !Array.isArray(data.other) || data.groups.length !== names.length ||
          data.other.some((x: unknown) => typeof x !== 'string') ||
          data.groups.some((g: { name?: unknown; count?: unknown }) => !g || typeof g.name !== 'string' || !names.includes(g.name) || !Number.isSafeInteger(g.count) || (g.count as number) < 0) ||
          new Set(data.groups.map((g: { name: string }) => g.name)).size !== names.length) throw new Error('invalid counts or other');
      const remaining = [...items];
      for (const text of data.other as string[]) {
        const index = remaining.indexOf(text);
        if (index < 0) throw new Error('other does not retain an input answer');
        remaining.splice(index, 1);
      }
      let partCount = data.other.length;
      for (const group of data.groups as { name: string; count: number }[]) {
        const sum = totals.get(group.name)! + group.count;
        if (!Number.isSafeInteger(sum)) throw new Error('count overflow');
        partCount += group.count;
      }
      if (!Number.isSafeInteger(partCount) || !Number.isSafeInteger(counted + partCount)) throw new Error('count overflow');
      for (const group of data.groups as { name: string; count: number }[]) totals.set(group.name, totals.get(group.name)! + group.count);
      counted += partCount;
      other.push(...data.other);
    } catch (error) { complete = false; open.push(`Part ${shard.id}: ${error instanceof Error ? error.message : 'invalid result'}`); }
  }
  if (complete && counted !== inputCount) open.push(`Count discrepancy: counted ${counted}, expected ${inputCount}, difference ${counted - inputCount}.`);
  return { groups: names.map(name => ({ name, count: complete ? totals.get(name)! : null })), other, inputCount, counted: complete ? counted : null, open };
}
