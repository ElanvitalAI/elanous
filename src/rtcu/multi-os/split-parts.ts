import { createHash } from 'node:crypto';

export interface JobItem {
  readonly id: string;
  readonly file: string;
  readonly weight: number;
}
export interface JobPart {
  readonly id: string;
  readonly pc: string;
  readonly items: readonly JobItem[];
  readonly weight: number;
  readonly resultFilename: string;
}

const compare = (a: string, b: string): number => a < b ? -1 : a > b ? 1 : 0;

/** Group by file, then greedily place the heaviest groups on the lightest PC.
 * IDs are hashes of canonical content and ownership, including for empty parts. */
export function splitParts(items: readonly JobItem[], pcs: readonly string[]): JobPart[] {
  if (!pcs.length || pcs.some(pc => !pc) || new Set(pcs).size !== pcs.length) throw Error('PC identifiers must be non-empty and unique');
  if (items.some(item => !item.id || !item.file || !Number.isFinite(item.weight) || item.weight < 0) || new Set(items.map(item => item.id)).size !== items.length) throw Error('Items need unique IDs, file names, and finite non-negative weights');
  const groups = new Map<string, JobItem[]>();
  for (const item of items) {
    const group = groups.get(item.file) ?? [];
    group.push({ id: item.id, file: item.file, weight: item.weight });
    groups.set(item.file, group);
  }
  const ordered = [...groups].map(([file, group]) => {
    group.sort((a, b) => compare(a.id, b.id));
    const weight = group.reduce((sum, item) => sum + item.weight, 0);
    if (!Number.isFinite(weight)) throw Error('Total weight must be finite');
    return { file, group, weight };
  }).sort((a, b) => b.weight - a.weight || compare(a.file, b.file));
  const parts = [...pcs].sort(compare).map(pc => ({ pc, items: [] as JobItem[], weight: 0 }));
  for (const group of ordered) {
    const target = parts.reduce((a, b) => a.weight <= b.weight ? a : b);
    target.items.push(...group.group);
    target.weight += group.weight;
    if (!Number.isFinite(target.weight)) throw Error('Total weight must be finite');
  }
  const result = parts.map(part => {
    part.items.sort((a, b) => compare(a.file, b.file) || compare(a.id, b.id));
    const id = createHash('sha256').update(JSON.stringify([part.pc, part.items])).digest('hex');
    return { ...part, id, resultFilename: `part-${id}.json` };
  });
  const assigned = result.flatMap(part => part.items.map(item => item.id));
  if (assigned.length !== items.length || new Set(assigned).size !== items.length) throw Error('Partition coverage failed');
  return result;
}
