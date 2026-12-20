// WORK-CLAIM-FREEZE-UNTIL-PR-CLEAN (0.4.20 P0 · CEO 12-19 17:1x «오늘 로스터는 얼려서 내일 할 일로 · 오늘은 기존 PR 처리만»). Pure core: the
// policy block (graphs/policies/work-pull.yaml new_claim_freeze · ledger overlay applied by the live reader) and the repair-lane match.
// 세 얼굴: 관측 = `eln work freeze status` ⊕ work-next.jsonl `freeze` / `freeze-empty` rows · 판단 근거 = the ops-value ledger row (who · why) ·
// 수복과 인계 = `eln work freeze off` (manual override) or DSP auto-release.

export interface ClaimFreezePolicy {
  readonly enabled: boolean;
  readonly release?: { max: number; ticks: number };
  readonly repairLanes: readonly string[];
  readonly adoptDraftPrs: boolean;
}

// 출처: graphs/policies/work-pull.yaml new_claim_freeze (the shipped defaults · an unreadable block = these, i.e. off).
export const CLAIM_FREEZE_DEFAULT: ClaimFreezePolicy = { enabled: false, repairLanes: ['LAND-REPAIR-*'], adoptDraftPrs: true };

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => !!v && typeof v === 'object' && !Array.isArray(v);

/** Parse the `new_claim_freeze` block of a (ledger-overlaid) work-pull.yaml document. Absent / malformed fields = the default. */
export function parseClaimFreeze(doc: unknown): ClaimFreezePolicy {
  const b = isObj(doc) && isObj(doc.new_claim_freeze) ? doc.new_claim_freeze : {};
  const lanes = Array.isArray(b.repair_lanes) ? b.repair_lanes.filter((x): x is string => typeof x === 'string' && x.trim() !== '') : CLAIM_FREEZE_DEFAULT.repairLanes;
  const clamp = (v: number, min: number) => Math.min(Number.MAX_SAFE_INTEGER, Math.max(min, Math.trunc(v)));
  const max = b.release_open_pr_max, ticks = b.release_ticks;
  const release = typeof max === 'number' && Number.isFinite(max) && typeof ticks === 'number' && Number.isFinite(ticks)
    ? { max: clamp(max, 0), ticks: clamp(ticks, 1) } : undefined;
  return { ...(release && { release }), enabled: b.enabled === true, repairLanes: lanes, adoptDraftPrs: typeof b.adopt_draft_prs === 'boolean' ? b.adopt_draft_prs : CLAIM_FREEZE_DEFAULT.adoptDraftPrs };
}

const globRe = (g: string): RegExp => new RegExp(`^${g.split('*').map((s) => s.replace(/[.+?^${}()|[\]\\]/g, '\\$&')).join('.*')}$`);
/** A repair-lane cell (LAND-REPAIR-*): PR repair work the freeze still hands out. */
export const isRepairLaneCell = (id: string, p: Pick<ClaimFreezePolicy, 'repairLanes'>): boolean => p.repairLanes.some((g) => globRe(g).test(id));
