// TSC-RADIUS graph — the import graph of a TypeScript program as arrays (CSR), SCC condensation (Tarjan), reverse BFS layers from
// changed files, exact forward-closure sizes (bitset DP on the condensation DAG), closure-overlap shard plan, and the «make this module a
// leaf» chain-cut ranking. Pure over (files, imports): the edge map is built by the caller (ts.preProcessFile per file · cacheable by
// content hash). Traversal stays in-process (~8.5k nodes · milliseconds) — only edge extraction is worth distributing.
//
// Measured 12-04 aws1 (main 40a27424 · land program src ⊕ scripts, tests excluded): 8,552 files · 33,108 edges · edges via
// preProcessFile 1.7 s (the AST walk in pwa-import-graph.ts takes 17–19 s) · 6,414 SCCs, the largest = 2,033 files — every root that
// enters it loads ~4,000 files, which is why 13 affected roots cost a 4,050-file program.

export interface ImportGraph { files: string[]; index: Map<string, number>; out: Int32Array[]; inn: Int32Array[] }

export function buildGraph(files: readonly string[], importsOf: (file: string) => readonly string[]): ImportGraph {
  const index = new Map(files.map((f, i) => [f, i]));
  const outSets = files.map((f) => {
    const s = new Set<number>();
    for (const target of importsOf(f)) { const j = index.get(target); if (j !== undefined && j !== index.get(f)) s.add(j); }
    return s;
  });
  const innLists: number[][] = files.map(() => []);
  outSets.forEach((s, i) => { for (const j of s) innLists[j]!.push(i); });
  return { files: [...files], index, out: outSets.map((s) => Int32Array.from(s)), inn: innLists.map((l) => Int32Array.from(l)) };
}

/** Tarjan (iterative). comp[v] = SCC id; ids come out in reverse topological order (a sink SCC first). */
export function sccOf(g: ImportGraph): { comp: Int32Array; size: number[] } {
  const n = g.files.length;
  const idx = new Int32Array(n).fill(-1); const low = new Int32Array(n); const on = new Uint8Array(n);
  const comp = new Int32Array(n).fill(-1); const size: number[] = []; const stack: number[] = [];
  let counter = 0;
  for (let s = 0; s < n; s++) {
    if (idx[s] !== -1) continue;
    const work: [number, number][] = [[s, 0]]; idx[s] = low[s] = counter++; stack.push(s); on[s] = 1;
    while (work.length) {
      const top = work[work.length - 1]!; const v = top[0]; const ws = g.out[v]!;
      if (top[1] < ws.length) {
        const w = ws[top[1]++]!;
        if (idx[w] === -1) { idx[w] = low[w] = counter++; stack.push(w); on[w] = 1; work.push([w, 0]); }
        else if (on[w]) low[v] = Math.min(low[v]!, idx[w]!);
      } else {
        work.pop();
        if (work.length) { const p = work[work.length - 1]![0]; low[p] = Math.min(low[p]!, low[v]!); }
        if (low[v] === idx[v]) {
          let k = 0; const id = size.length;
          for (;;) { const w = stack.pop()!; on[w] = 0; comp[w] = id; k++; if (w === v) break; }
          size.push(k);
        }
      }
    }
  }
  return { comp, size };
}

/** Multi-source BFS on the reverse graph: distance (import hops) from the nearest changed file to each importer, up to maxDepth. */
export function reverseLayers(g: ImportGraph, changed: readonly string[], maxDepth = Infinity): Map<string, number> {
  const dist = new Map<number, number>(); const q: number[] = [];
  for (const f of changed) { const i = g.index.get(f); if (i !== undefined && !dist.has(i)) { dist.set(i, 0); q.push(i); } }
  for (let h = 0; h < q.length; h++) {
    const v = q[h]!; const d = dist.get(v)!;
    if (d >= maxDepth) continue;
    for (const u of g.inn[v]!) if (!dist.has(u)) { dist.set(u, d + 1); q.push(u); }
  }
  return new Map([...dist].map(([i, d]) => [g.files[i]!, d]));
}

/** Exact forward closure (files a program rooted here loads) per SCC, as bitsets — DP in reverse topological order. */
export function closureBits(g: ImportGraph, scc = sccOf(g)): { scc: ReturnType<typeof sccOf>; bits: Uint32Array[]; sizeOfFile(file: string): number } {
  const n = g.files.length; const words = (n + 31) >>> 5;
  const members: number[][] = scc.size.map(() => []);
  scc.comp.forEach((c, v) => members[c]!.push(v));
  const bits: Uint32Array[] = new Array(scc.size.length);
  for (let c = 0; c < scc.size.length; c++) { // ids are reverse-topological: every successor SCC has a smaller id → already done
    const b = new Uint32Array(words);
    for (const v of members[c]!) {
      b[v >>> 5]! |= 1 << (v & 31);
      for (const w of g.out[v]!) { const cw = scc.comp[w]!; if (cw !== c) { const o = bits[cw]!; for (let k = 0; k < words; k++) b[k]! |= o[k]!; } }
    }
    bits[c] = b;
  }
  const pop = (b: Uint32Array) => { let s = 0; for (let x of b) { x -= (x >>> 1) & 0x55555555; x = (x & 0x33333333) + ((x >>> 2) & 0x33333333); s += (((x + (x >>> 4)) & 0xf0f0f0f) * 0x1010101) >>> 24; } return s; };
  const memo = new Map<number, number>();
  return { scc, bits, sizeOfFile: (file) => { const i = g.index.get(file); if (i === undefined) return 0; const c = scc.comp[i]!; if (!memo.has(c)) memo.set(c, pop(bits[c]!)); return memo.get(c)!; } };
}

function popcount(b: Uint32Array): number {
  let s = 0;
  for (let x of b) { x -= (x >>> 1) & 0x55555555; x = (x & 0x33333333) + ((x >>> 2) & 0x33333333); s += (((x + (x >>> 4)) & 0xf0f0f0f) * 0x1010101) >>> 24; }
  return s;
}

export interface ShardPlan { shards: string[][]; programFiles: number[]; totalLoaded: number; unionFiles: number }

/**
 * Shard roots so that roots sharing a forward closure go together (an SCC is never split: roots in one SCC share it whole) and the
 * largest shard program stays small: greedy over roots by closure size (largest first) — put each root where it adds the fewest new
 * files, unless that shard's program would exceed the balance cap (union / n × slack); then the least-loaded shard (LPT).
 */
export function planShards(g: ImportGraph, roots: readonly string[], n: number, slack = 1.25, cb = closureBits(g)): ShardPlan {
  const words = cb.bits[0]?.length ?? 0;
  const items = [...new Set(roots)].filter((r) => g.index.has(r)).map((r) => ({ r, c: cb.scc.comp[g.index.get(r)!]! }));
  const byComp = new Map<number, string[]>();
  for (const { r, c } of items) byComp.set(c, [...(byComp.get(c) ?? []), r]);
  const groups = [...byComp].map(([c, rs]) => ({ rs, bits: cb.bits[c]!, size: popcount(cb.bits[c]!) })).sort((a, b) => b.size - a.size);
  const union = new Uint32Array(words); for (const gr of groups) for (let k = 0; k < words; k++) union[k]! |= gr.bits[k]!;
  const unionFiles = popcount(union);
  const k = Math.max(1, Math.min(n, groups.length));
  const cap = Math.ceil((unionFiles / k) * slack);
  const shards = Array.from({ length: k }, () => ({ rs: [] as string[], bits: new Uint32Array(words), size: 0 }));
  for (const gr of groups) {
    let best = -1; let bestAdd = Infinity;
    for (let s = 0; s < k; s++) {
      const merged = new Uint32Array(words); for (let w = 0; w < words; w++) merged[w] = shards[s]!.bits[w]! | gr.bits[w]!;
      const size = popcount(merged); const add = size - shards[s]!.size;
      if ((size <= cap || shards[s]!.rs.length === 0) && add < bestAdd) { bestAdd = add; best = s; }
    }
    if (best < 0) best = shards.reduce((m, s, i) => (s.size < shards[m]!.size ? i : m), 0);
    const sh = shards[best]!; for (let w = 0; w < words; w++) sh.bits[w]! |= gr.bits[w]!; sh.size = popcount(sh.bits); sh.rs.push(...gr.rs);
  }
  const used = shards.filter((s) => s.rs.length);
  return { shards: used.map((s) => s.rs.sort()), programFiles: used.map((s) => s.size), totalLoaded: used.reduce((a, s) => a + s.size, 0), unionFiles };
}

/** Naive split for comparison: sorted roots cut into n equal runs. */
export function naiveShards(g: ImportGraph, roots: readonly string[], n: number, cb = closureBits(g)): ShardPlan {
  const sorted = [...new Set(roots)].filter((r) => g.index.has(r)).sort();
  const per = Math.ceil(sorted.length / n); const words = cb.bits[0]?.length ?? 0;
  const shards = Array.from({ length: n }, (_, i) => sorted.slice(i * per, (i + 1) * per)).filter((s) => s.length);
  const programFiles = shards.map((s) => { const b = new Uint32Array(words); for (const r of s) { const o = cb.bits[cb.scc.comp[g.index.get(r)!]!]!; for (let w = 0; w < words; w++) b[w]! |= o[w]!; } return popcount(b); });
  const union = new Uint32Array(words); for (const r of sorted) { const o = cb.bits[cb.scc.comp[g.index.get(r)!]!]!; for (let w = 0; w < words; w++) union[w]! |= o[w]!; }
  return { shards, programFiles, totalLoaded: programFiles.reduce((a, b) => a + b, 0), unionFiles: popcount(union) };
}

/** Largest SCC size when the given modules stop importing (become leaves behind an interface / .d.ts). */
export function largestSccWithLeaves(g: ImportGraph, leaves: ReadonlySet<number>): number {
  const cut: ImportGraph = { ...g, out: g.out.map((o, i) => (leaves.has(i) ? new Int32Array(0) : o)) };
  return Math.max(0, ...sccOf(cut).size);
}

/** Greedy chain-cut ranking: each step picks the candidate whose leaf-ification shrinks the largest SCC most. */
export function rankChainCuts(g: ImportGraph, steps: number, candidates: number): { file: string; fanIn: number; fanOut: number; before: number; after: number }[] {
  const fanIn = g.inn.map((l) => l.length);
  const cands = g.files.map((_, i) => i).sort((a, b) => fanIn[b]! * g.out[b]!.length - fanIn[a]! * g.out[a]!.length).slice(0, candidates);
  const leaves = new Set<number>(); const ranked: { file: string; fanIn: number; fanOut: number; before: number; after: number }[] = [];
  let cur = largestSccWithLeaves(g, leaves);
  for (let s = 0; s < steps; s++) {
    let best = -1; let bestVal = cur;
    for (const c of cands) { if (leaves.has(c)) continue; leaves.add(c); const v = largestSccWithLeaves(g, leaves); leaves.delete(c); if (v < bestVal) { bestVal = v; best = c; } }
    if (best < 0) break;
    leaves.add(best);
    ranked.push({ file: g.files[best]!, fanIn: fanIn[best]!, fanOut: g.out[best]!.length, before: cur, after: bestVal });
    cur = bestVal;
  }
  return ranked;
}
