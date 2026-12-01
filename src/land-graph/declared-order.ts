import type { PrInfo } from './land-graph.js';

/** Standalone PR body declarations, including the Korean landing-order form. */
export function declaredAfter(body: string): number[] {
  return [...body.matchAll(/^\s*(?:착지\s*순서\s*:\s*)?after\s*:?\s*#([1-9]\d*)\s*$/gim)].map(m => Number(m[1]));
}

/** Resolve recursively so a cycle is refused even when its first dependency is still open. */
export async function checkDeclaredOrder(pr: PrInfo, lookup: (n: number) => Promise<PrInfo | null>): Promise<string | null> {
  const visiting = new Set<number>();
  const seen = new Set<number>();
  let waiting: number | null = null;
  async function visit(current: PrInfo): Promise<string | null> {
    if (visiting.has(current.number)) return `ordered-after cycle at #${current.number}`;
    if (seen.has(current.number) || current.state === 'MERGED') return null;
    visiting.add(current.number);
    for (const n of declaredAfter(current.body ?? '')) {
      if (visiting.has(n)) return `ordered-after cycle at #${n}`;
      let dep: PrInfo | null;
      try { dep = await lookup(n); } catch { dep = null; }
      if (!dep) return `ordered-after #${n} unavailable`;
      if (dep.state !== 'MERGED') {
        waiting ??= n;
        const cycle = await visit(dep);
        if (cycle) return cycle;
      }
    }
    visiting.delete(current.number);
    seen.add(current.number);
    return null;
  }
  const failure = await visit(pr);
  return failure ?? (waiting === null ? null : `ordered-after #${waiting} not merged`);
}
