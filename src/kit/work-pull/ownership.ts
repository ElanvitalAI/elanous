// CELL-OWNERSHIP-SPLIT (0.4.18 P0 · 대표 12-17 01:5x «TC·OP 소유권 구조 자체가 맞나 · 이름 지정됐다고 못 돌아가는 건 이상») —
// a cell's owner is its ACCOUNTABLE seat, not its executor. The executor is the hand holding its lease (writer · nexus lease).
// S (12-17 01:4x): `eln work next` hand pulls skipped every coordinator-owned cell unless hinted → 16 hands held 0 cells ·
//   348 of 400 pulls empty · OP 494 / TC 689 yellow (LAND-REPAIR 283 · TC-MAIL 631) · TC had no live body (ticks 0).
// This module reads `ownership:` of graphs/policies/work-pull.yaml (one reader · values never in TS):
//   split            — true = a hand pull takes a ready code cell whoever is accountable (the coordinator stays owner, the
//                      hand becomes writer through the existing lease path) · false = the pre-split rule (rollback switch).
//   supervisor_seats — seats that never take an execution lease from the pool (E3 · Claude OP …).
//   off_pool_lanes   — id globs of incident / mail-conversion lanes kept off the hand pool and the board supply KPI (C3).
//   requires         — C2 adapter: today's marks (crown · 실기 · 보안4 · case-insensitive) read as `requires` capability tags;
//                      a hand needs every tag in its skills to take such a cell, whoever owns it (pool pull and `work claim`).
// 세 얼굴: 관측 = work-next.jsonl `skipped.{off-pool-lane, requires}` ⊕ `supervisor-no-lease` rows · 판단 근거 = this policy
//   (rules, no LLM) · 수복과 인계 = `split: false` restores the old pull in one line; off-pool cells stay with their lane owner.

export interface OwnershipPolicy {
  readonly split: boolean;
  readonly supervisorSeats: readonly string[];
  readonly offPoolLanes: readonly string[];
  /** requires tag → marks (substring of title or the evidence first line) that imply it. */
  readonly requires: Readonly<Record<string, readonly string[]>>;
}

const list = (v: unknown, key: string): string[] => {
  if (v === undefined || v === null) return [];
  if (!Array.isArray(v) || v.some((x) => typeof x !== 'string' || !x.trim())) throw new Error(`work-pull policy: ownership.${key} must be a list of strings`);
  return (v as string[]).map((x) => x.trim());
};

export function parseOwnershipPolicy(raw: unknown): OwnershipPolicy | undefined {
  if (raw === undefined || raw === null) return undefined;
  if (typeof raw !== 'object' || Array.isArray(raw)) throw new Error('work-pull policy: ownership must be a mapping');
  const o = raw as Record<string, unknown>;
  const split = o.split ?? false;
  if (typeof split !== 'boolean') throw new Error('work-pull policy: ownership.split must be true or false');
  const reqRaw = o.requires ?? {};
  if (typeof reqRaw !== 'object' || reqRaw === null || Array.isArray(reqRaw)) throw new Error('work-pull policy: ownership.requires must be a mapping tag → marks');
  const requires: Record<string, string[]> = {};
  for (const [tag, marks] of Object.entries(reqRaw as Record<string, unknown>)) requires[tag] = list(marks, `requires.${tag}`);
  return {
    split,
    supervisorSeats: list(o.supervisor_seats, 'supervisor_seats').map((s) => s.toUpperCase()),
    offPoolLanes: list(o.off_pool_lanes, 'off_pool_lanes'),
    requires,
  };
}

const globRe = (glob: string): RegExp =>
  new RegExp(`^${glob.split('*').map((part) => part.replace(/[.+?^${}()|[\]\\]/g, '\\$&')).join('.*')}$`, 'i');
const reCache = new Map<string, RegExp>();
const matches = (glob: string, id: string): boolean => {
  let re = reCache.get(glob);
  if (!re) { re = globRe(glob); reCache.set(glob, re); }
  return re.test(id);
};

/** C3 — the incident / mail lane glob this cell id falls in (undefined = a board cell). Off when the split is off. */
export function offPoolLane(cellId: string, p: OwnershipPolicy | undefined): string | undefined {
  if (!p?.split) return undefined;
  return p.offPoolLanes.find((g) => matches(g, cellId));
}

/** E3 — a supervisor seat never takes an execution lease (pool pull or a named claim). Off when the split is off. */
export const isSupervisorSeat = (seat: string, p: OwnershipPolicy | undefined): boolean =>
  !!p?.split && p.supervisorSeats.includes(seat.trim().toUpperCase());

/** C2 adapter — `requires` tags this cell carries (native skills of the same name ⊕ today's marks in title / evidence head). */
export function requiresOf(cell: { readonly title?: string; readonly evidence?: string; readonly skills?: readonly string[] }, p: OwnershipPolicy | undefined): string[] {
  if (!p) return [];
  // Case-insensitive (r1 ①): «SECURITY4» · «[CROWN]» are the same marks.
  const head = `${cell.title ?? ''}\n${(cell.evidence ?? '').split('\n')[0] ?? ''}`.toLowerCase();
  const skills = new Set((cell.skills ?? []).map((s) => s.toLowerCase()));
  return Object.entries(p.requires)
    .filter(([tag, marks]) => skills.has(tag.toLowerCase()) || marks.some((m) => head.includes(m.toLowerCase())))
    .map(([tag]) => tag);
}

/** The `requires` tags a hand with these skills lacks for this cell (empty = it may take it). */
export function missingRequires(cell: Parameters<typeof requiresOf>[0], handSkills: readonly string[], p: OwnershipPolicy | undefined): string[] {
  const have = new Set(handSkills.map((s) => s.toLowerCase()));
  return requiresOf(cell, p).filter((t) => !have.has(t.toLowerCase()));
}
