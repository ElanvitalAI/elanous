import type { DecomposePlan, SubCell } from './fleet-decompose-plan.js';

// ---------- waves ⊕ lanes ----------

/** One lane = sub-cells of one wave whose radius overlaps — run one after another. `wave` = dependency depth. */
export interface DecomposeLane { readonly lane: string; readonly wave: number; readonly serial: boolean; readonly subcells: readonly string[] }

/** Dependency waves (wave = 1 + the deepest depends_on) · inside a wave, overlapping radius → one serial lane (union-find) ·
 *  lanes of one wave run at once (one map-reduce@1 call per wave) · a wave starts when the one before it ended. */
export function planLanes(plan: DecomposePlan, order: readonly string[], radiusOf: (files: readonly string[]) => readonly string[]): DecomposeLane[] {
  const subs = plan.subcells;
  const by = new Map(subs.map((s) => [s.id, s]));
  const wave = new Map<string, number>();
  for (const id of order) wave.set(id, Math.max(-1, ...(by.get(id)?.dependsOn ?? []).map((d) => wave.get(d) ?? -1)) + 1);
  const radii = new Map(subs.map((s) => [s.id, new Set([...s.files, ...radiusOf(s.files)])]));
  const lanes: DecomposeLane[] = [];
  const waves = Math.max(-1, ...wave.values()) + 1;
  for (let w = 0; w < waves; w++) {
    const ids = order.filter((id) => wave.get(id) === w);
    const parent = ids.map((_, i) => i);
    const find = (i: number): number => { while (parent[i] !== i) { parent[i] = parent[parent[i]!]!; i = parent[i]!; } return i; };
    for (let i = 0; i < ids.length; i++) for (let j = i + 1; j < ids.length; j++) {
      const a = radii.get(ids[i]!)!; const b = radii.get(ids[j]!)!;
      if ([...a].some((f) => b.has(f))) { const x = find(i); const y = find(j); if (x !== y) parent[Math.max(x, y)] = Math.min(x, y); }
    }
    const groups = new Map<number, string[]>();
    ids.forEach((id, i) => { const r = find(i); groups.set(r, [...(groups.get(r) ?? []), id]); });
    for (const members of [...groups.entries()].sort(([a], [b]) => a - b).map(([, m]) => m)) {
      lanes.push({ lane: `w${w}:${members[0]}`, wave: w, serial: members.length > 1, subcells: members });
    }
  }
  return lanes;
}

// ---------- a lane run ----------

export interface SubCellTry { readonly subcell: string; readonly attempt: number; readonly ok: boolean; readonly pr: number | null; readonly summary: string }

export interface LaneResult {
  readonly lane: string;
  readonly ok: boolean;
  readonly tries: readonly SubCellTry[];
  /** pr per finished sub-cell. */
  readonly prs: Readonly<Record<string, number | null>>;
  /** Set when a sub-cell failed every attempt — the parent's autopsy line. */
  readonly autopsy: string | null;
  /** Sub-cells never started (after the failed one). */
  readonly skipped: readonly string[];
}

/** Attempts and finished sub-cells across lane runs (a map-reduce retry of a lane resumes — never redoes a finished sub-cell and
 *  never gives a sub-cell more than `attempts` launches in total). */
export interface LaneMemo { readonly tries: Map<string, SubCellTry[]>; readonly prs: Map<string, number | null> }
export const newLaneMemo = (): LaneMemo => ({ tries: new Map(), prs: new Map() });

/** One lane: sub-cells in order · each launched ≤ attempts (in total) · the first sub-cell that fails every attempt stops the lane. */
export async function runLane(lane: DecomposeLane, subs: ReadonlyMap<string, SubCell>, attempts: number,
  runSubCell: (sub: SubCell, attempt: number) => Promise<{ ok: boolean; pr: number | null; summary: string }>,
  opts: { readonly signal?: AbortSignal; readonly memo?: LaneMemo; readonly infraRetries?: number; readonly infraPatterns?: readonly string[]; readonly onInfraRetry?: (sub: string, cause: string) => void } = {}): Promise<LaneResult> {
  const memo = opts.memo ?? newLaneMemo();
  const all = (): SubCellTry[] => lane.subcells.flatMap((id) => memo.tries.get(id) ?? []);
  const prsOf = (): Record<string, number | null> => Object.fromEntries(lane.subcells.filter((id) => memo.prs.has(id)).map((id) => [id, memo.prs.get(id)!]));
  for (let i = 0; i < lane.subcells.length; i++) {
    const id = lane.subcells[i]!;
    if (memo.prs.has(id)) continue;
    const sub = subs.get(id)!;
    const mine = memo.tries.get(id) ?? [];
    memo.tries.set(id, mine);
    while (!memo.prs.has(id)) {
      const infra = (summary: string): boolean => /(?:^|[ ·])graph error(?:[ ·]|$)/i.test(summary) && (opts.infraPatterns ?? []).some((p) => new RegExp(p, 'i').test(summary.split('failed node ').at(-1) ?? ''));
      const infraCount = mine.filter((t) => infra(t.summary)).length;
      const goalCount = mine.length - infraCount;
      const lastInfra = mine.length > 0 && infra(mine.at(-1)!.summary);
      if (lastInfra ? infraCount > (opts.infraRetries ?? 0) : goalCount >= attempts) break;
      if (lastInfra) opts.onInfraRetry?.(id, mine.at(-1)!.summary);
      if (opts.signal?.aborted) return { lane: lane.lane, ok: false, tries: all(), prs: prsOf(), autopsy: `cancelled before ${id}`, skipped: lane.subcells.slice(i) };
      const a = mine.length + 1;
      let r: { ok: boolean; pr: number | null; summary: string };
      try { r = await runSubCell(sub, a); } catch (e) { r = { ok: false, pr: null, summary: `launch threw: ${e instanceof Error ? e.message : String(e)}` }; }
      mine.push({ subcell: id, attempt: a, ok: r.ok, pr: r.pr, summary: r.summary.split('\n').filter((l) => l.trim()).at(-1)?.slice(0, 1000) ?? '' });
      if (r.ok) memo.prs.set(id, r.pr);
    }
    if (!memo.prs.has(id)) {
      const autopsy = `${id} failed ${mine.length}/${attempts} tries — ${mine.map((t) => `#${t.attempt}: ${t.summary || '(no output)'}`).join(' · ')}`;
      return { lane: lane.lane, ok: false, tries: all(), prs: prsOf(), autopsy, skipped: lane.subcells.slice(i + 1) };
    }
  }
  return { lane: lane.lane, ok: true, tries: all(), prs: prsOf(), autopsy: null, skipped: [] };
}
