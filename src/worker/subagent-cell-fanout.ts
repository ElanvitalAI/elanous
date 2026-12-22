// Within-cell coordinator. Ports own isolated snapshots and atomic patch merge; no worker writes the caller's tree.
// Observability: events; judgment: density + policy + assigned files; repair: promote once per failure, re-slice conflicts.
import defaults from '../../graphs/policies/subagent-cell-fanout.yaml';

export interface CellSlice {
  readonly id: string;
  readonly kind: 'research' | 'make' | 'verify';
  readonly files: readonly string[];
  readonly level?: 0 | 1 | 2;
}
export interface CellPatch {
  readonly id: string;
  readonly snapshot: string;
  readonly files: readonly string[];
  readonly ok: boolean;
  readonly patch: string;
  readonly output?: string;
}
export interface CellFanoutPolicy { readonly maxParallel: number; readonly maxReslices: number; readonly maxFiles: number }
export interface CellFanoutPorts {
  /** Identity includes HEAD and dirty/untracked content. Capture once; later calls only compare. */
  snapshot(): Promise<string>;
  density(): number;
  plan(input: { goal: string; files: readonly string[]; snapshot: string; k: number; conflicts: readonly string[] }): Promise<readonly CellSlice[]>;
  run(slice: CellSlice, context: { snapshot: string; level: 0 | 1 | 2; findings: readonly CellPatch[] }): Promise<CellPatch>;
  /** Atomically merge in a private tree; validate actual touched paths against each patch's files. */
  merge(patches: readonly CellPatch[], snapshot: string): Promise<{ ok: true; patch: string } | { ok: false; conflicts: readonly string[] }>;
  verify(patch: string, snapshot: string): Promise<boolean>;
  observe?(event: string): void;
}
export interface CellFanoutResult {
  readonly status: 'green' | 'blocked'; readonly patch?: string; readonly reason: string; readonly events: readonly string[];
}
const clamp = (v: unknown, fallback: number, min: number, max: number): number =>
  typeof v === 'number' && Number.isFinite(v) ? Math.max(min, Math.min(max, Math.floor(v))) : fallback;
export function loadCellFanoutPolicy(raw: Partial<CellFanoutPolicy> = defaults): CellFanoutPolicy {
  return { maxParallel: clamp(raw.maxParallel, defaults.maxParallel, 1, 64),
    maxReslices: clamp(raw.maxReslices, defaults.maxReslices, 0, 8), maxFiles: clamp(raw.maxFiles, defaults.maxFiles, 1, 256) };
}
const safePath = (p: string): boolean => !!p && !/^(?:\/|[A-Za-z]:)/.test(p) && !p.includes('\\')
  && p.split('/').every(part => !!part && part !== '.' && part !== '..');

export async function runSubagentCellFanout(input: { goal: string; files: readonly string[] }, ports: CellFanoutPorts,
  settings: Partial<CellFanoutPolicy> = defaults): Promise<CellFanoutResult> {
  const policy = loadCellFanoutPolicy(settings);
  const events: string[] = [];
  const note = (s: string) => { events.push(s); ports.observe?.(s); };
  const blocked = (reason: string): CellFanoutResult => { note(`blocked:${reason}`); return { status: 'blocked', reason, events }; };
  if (!input.goal.trim() || !input.files.length || input.files.length > policy.maxFiles || !input.files.every(safePath)
    || new Set(input.files).size !== input.files.length) return blocked('invalid input');
  try {
    const snapshot = await ports.snapshot();
    if (!snapshot) return blocked('empty snapshot');
    const k = clamp(ports.density(), 1, 1, policy.maxParallel);
    note(`snapshot:${snapshot}:k=${k}`);
    let conflicts: readonly string[] = [];
    for (let round = 0; round <= policy.maxReslices; round++) {
      const slices = await ports.plan({ ...input, snapshot, k, conflicts });
      if (!slices.length || slices.length > policy.maxFiles || new Set(slices.map(s => s.id)).size !== slices.length
        || slices.some(s => !s.id || !['research', 'make', 'verify'].includes(s.kind)
          || !s.files.length || new Set(s.files).size !== s.files.length || s.files.some(f => !input.files.includes(f))
          || (s.level !== undefined && ![0, 1, 2].includes(s.level)))) return blocked('invalid plan');
      const assigned = slices.filter(s => s.kind === 'make').flatMap(s => [...s.files]);
      if (input.files.some(f => !assigned.includes(f))) return blocked('incomplete plan');
      conflicts = [...new Set(assigned.filter((f, i) => assigned.indexOf(f) !== i))];
      if (conflicts.length) { note(`reslice:assignment:${conflicts.join(',')}`); continue; }
      const patches: CellPatch[] = [];
      const findings: CellPatch[] = [];
      // Research precedes make; verification sees the merged patch via the mandatory verify port.
      for (const kind of ['research', 'make', 'verify'] as const) {
        const group = slices.filter(s => s.kind === kind);
        for (let i = 0; i < group.length; i += k) {
          const results = await Promise.allSettled(group.slice(i, i + k).map(async slice => {
            for (let level = slice.level ?? 0; level <= 2; level++) {
              let r: CellPatch;
              try { r = await ports.run(slice, { snapshot, level: level as 0 | 1 | 2, findings: [...findings] }); }
              catch { note(`failed:${slice.id}:L${level}`); continue; }
              if (!r.ok) { note(`failed:${slice.id}:L${level}`); continue; }
              if (r.id !== slice.id || r.snapshot !== snapshot || new Set(r.files).size !== r.files.length
                || r.files.some(f => !slice.files.includes(f)) || (kind !== 'make' && (r.patch || r.files.length)))
                throw new Error(`invalid patch:${slice.id}`);
              note(`done:${slice.id}:L${level}`);
              return r;
            }
            throw new Error(`failed:${slice.id}:L2`);
          }));
          const failed = results.find(r => r.status === 'rejected');
          if (failed?.status === 'rejected') throw failed.reason;
          for (const r of results) if (r.status === 'fulfilled') {
            if (r.value.patch) patches.push(r.value);
            if (kind === 'research') findings.push(r.value);
          }
        }
      }
      if (await ports.snapshot() !== snapshot) return blocked('stale snapshot');
      if (!patches.length) return blocked('empty patch');
      const merged = await ports.merge(patches, snapshot);
      if (!merged.ok) { conflicts = merged.conflicts; note(`reslice:merge:${conflicts.join(',')}`); continue; }
      if (!merged.patch || !await ports.verify(merged.patch, snapshot)) return blocked('verification failed');
      if (await ports.snapshot() !== snapshot) return blocked('stale snapshot');
      note('green');
      return { status: 'green', patch: merged.patch, reason: 'verified merged patch', events };
    }
    return blocked('re-slice exhausted');
  } catch (e) { return blocked(e instanceof Error ? e.message : String(e)); }
}
