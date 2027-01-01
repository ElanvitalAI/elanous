// CONDUCTOR-LENDS-A-CHUNK — the numbers of `grid.lend` and the row a chunk has in the conductor's ledger. What is done with them: ./lend-chunk.ts.
/** GOALS-GO-TO-THE-CAPTAIN (./lend-goals.ts) */
export interface GoalLanePolicy { /** goals with a captain at the beginning; 0 = no new one */ readonly atOnce: number; readonly most: number; /** ended goals before the lane is judged */ readonly sample: number; readonly minutes: number; readonly worlds: readonly string[]; /** a goal with one of these words stays on the ordinary road */ readonly never: readonly string[] }
export interface LendPolicy { readonly goals?: GoalLanePolicy; /** chunks at the same time: 1, or 0 = no new one */ readonly atOnce: number; readonly perDay: number; readonly minutes: number; readonly places: number; readonly want: number; readonly pieces: number; readonly loopSec: number; readonly placeMin: number; readonly awayMin: number; readonly resultShare: number; readonly againMin: number; readonly loadMax: number; readonly loadMin: number; readonly restart: number; readonly cells: string; readonly busy: string; readonly taken: string; readonly locked: string }
export interface ChunkEnd { readonly at: string; readonly why: string; /** no captain ever got a place: no chunk of the day, and no judgement of the grid */ readonly noPlace?: true; readonly pieces: number; readonly results: number; /** seen green by the captain, and the commit is at HQ */ readonly green: number; /** read by a brain of another company, which said yes to each open condition */ readonly read: number; readonly awayMin: number; readonly captains: number }
export interface ChunkRow { /** whose work it is: none = cells to be measured */ readonly lane?: 'goals'; readonly batch: string; readonly captain: string; readonly at: string; readonly until: number; /** goal → its piece */ readonly goals: Readonly<Record<string, string>>; end?: ChunkEnd;
  /** The plan that reserved this chunk; the same plan cannot lend it again. */ readonly planAt?: number; readonly planStep?: number; readonly job?: string;
  /** goals an ordinary body had as well · `restart` = grid.lend.restart then: a higher number is the yes of a person */ twice?: { readonly goals: readonly string[]; readonly restart: number }; /** goals whose piece ended with a result → its commit, if it has one */ ended?: Record<string, string | null>; servers?: readonly string[]; subscriptions?: readonly string[] }

export function lendPolicyOf(x: Readonly<Record<string, unknown>>): LendPolicy {
  const n = (key: string): number => { const v = x[key]; if (typeof v !== 'number' || !Number.isFinite(v) || v < 0) throw new Error(`fleet-conductor policy: grid.lend.${key} must be a number`); return v; };
  const t = (key: string): string => { const v = x[key]; if (typeof v !== 'string' || !v) throw new Error(`fleet-conductor policy: grid.lend.${key} must be a path`); return v; };
  return { atOnce: n('at_once'), perDay: n('per_day'), minutes: n('minutes'), places: n('places'), want: n('want'), pieces: n('pieces'), loopSec: n('loop_sec'), placeMin: n('place_min'), awayMin: n('away_min'), resultShare: n('result_share'), againMin: n('again_min'),
    loadMax: n('load_max'), loadMin: n('load_min'), restart: n('restart'), cells: t('cells'), busy: t('busy'), taken: t('taken'), locked: t('locked'), ...(x.goals ? { goals: goalLaneOf(x.goals as Readonly<Record<string, unknown>>) } : {}) };
}
function goalLaneOf(x: Readonly<Record<string, unknown>>): GoalLanePolicy {
  const n = (key: string): number => { const v = x[key]; if (!Number.isInteger(v) || (v as number) < 0) throw new Error(`fleet-conductor policy: grid.lend.goals.${key} must be a whole number`); return v as number; };
  const list = (key: string): string[] => { const v = x[key]; if (!Array.isArray(v) || !v.length || v.some(w => typeof w !== 'string' || !w)) throw new Error(`fleet-conductor policy: grid.lend.goals.${key} must name words`); return v as string[]; };
  return { atOnce: n('at_once'), most: n('most'), sample: Math.max(1, n('sample')), minutes: n('minutes'), worlds: list('worlds'), never: list('never') };
}
type Chunks = { readonly chunks?: Readonly<Record<string, ChunkRow>> };
export const chunkRows = (l: Chunks): ChunkRow[] => Object.values(l.chunks ?? {}).sort((a, b) => a.at.localeCompare(b.at));
/** Goals a chunk has now. No ordinary body starts for them. */
export const goalsInChunk = (l: Chunks): Set<string> => new Set(chunkRows(l).filter(r => !r.end).flatMap(r => Object.keys(r.goals)));
