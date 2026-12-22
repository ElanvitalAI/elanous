// JUD-SPLIT-FU-CONSUMERS (CEO 11-26) — landing and veto are two duties on the org map, read here and nowhere else.
//   landing (executor ⊕ owner): owns land-graph cards, receives landing exceptions and refusal mail, may run land/train ops.
//   veto (independent judiciary): may set or clear HOLD · NO-GO · security veto, receives disputes. A veto from the
//   veto owner stops landing whoever owns landing; a HOLD from the HQ seat (escalation-parent) stops it too (TRAIN-HONOR-LAND-HOLD);
//   a HOLD from any other seat is ignored (recorded, never blocks).
// Fallback: an unreadable org map (load errors) keeps DEFAULT_ORG — landing = TRAIN-MANAGER (R&R A · 대표 11-30) · veto = JUD.
import { DEFAULT_ORG, loadOrgMap, type OrgDeps } from './org-map.js';

const up = (s: string) => s.trim().toUpperCase();

function duty(name: 'landing' | 'veto' | 'escalation-parent', deps: OrgDeps): string {
  const fallback = DEFAULT_ORG.duties[name]!;
  try {
    const { org, errors } = loadOrgMap(deps);
    if (errors.length) return fallback;
    return org.duties[name] ?? fallback;
  } catch { return fallback; }
}

/** Seat that owns and executes landing (land-graph cards, land/train ops). */
export const landingOwner = (deps: OrgDeps = {}): string => duty('landing', deps);
/** Seat that holds HOLD / NO-GO / security veto and receives disputes. */
export const vetoOwner = (deps: OrgDeps = {}): string => duty('veto', deps);
/** Land-graph refusal cards and landing exceptions go to the landing owner. */
export const landRefusalRecipient = (deps: OrgDeps = {}): string => landingOwner(deps);
/** Disputes over a verdict or a HOLD go to the veto owner. */
export const disputeRecipient = (deps: OrgDeps = {}): string => vetoOwner(deps);

/** SMART-MERGE-FINISHER-SEAT (DIRECTOR 12-22): the land graph's own finisher worker seat. It may run ONE land op — smart merge
 *  (a plain push of main merged into a PR branch, stopping when the head moved). Landing, waivers and every other land/train op
 *  stay refused for it (mayRunLandOps). It never borrows the landing owner's name. */
export const SMART_MERGE_WORKER_SEAT = 'LAND-GRAPH-FINISHER';
export function mayRunSmartMerge(seat: string, deps: OrgDeps = {}): boolean {
  return mayRunLandOps(seat, deps) || up(seat) === SMART_MERGE_WORKER_SEAT;
}

/** Land and train ops: the landing owner, or the HQ seat (escalation-parent) as manual override. */
export function mayRunLandOps(seat: string, deps: OrgDeps = {}): boolean {
  const s = up(seat);
  return s === landingOwner(deps) || s === duty('escalation-parent', deps);
}

export type VetoKind = 'hold' | 'no-go' | 'security-veto';
export interface VetoMark { readonly seat: string; readonly kind: VetoKind; readonly reason?: string }

/** Only the veto owner may set or clear a HOLD / NO-GO / security veto. */
export function maySetVeto(seat: string, deps: OrgDeps = {}): boolean { return up(seat) === vetoOwner(deps); }

/**
 * TRAIN-HONOR-LAND-HOLD (12-15 04:20 KST · #45971): the HQ seat (escalation-parent) may also HOLD (pause) a PR — the reviewer's
 * brake, the same manual override mayRunLandOps gives it. 17 of 17 holds on file were by OP and every one was «ignored (not veto
 * owner)», so a held r1-core PR boarded a train and landed. NO-GO and security vetoes stay the judiciary's alone.
 */
export function mayHoldLanding(seat: string, deps: OrgDeps = {}): boolean {
  const s = up(seat);
  return s === vetoOwner(deps) || s === duty('escalation-parent', deps);
}

/** Policy: veto-owner marks block landing · the HQ seat's HOLD blocks · any other mark is ignored (returned for the audit/refusal line). */
export function evaluateLandVetoes(marks: readonly VetoMark[], deps: OrgDeps = {}): { blocked: boolean; honored: VetoMark[]; ignored: VetoMark[] } {
  const owner = vetoOwner(deps);
  const binds = (m: VetoMark) => up(m.seat) === owner || (m.kind === 'hold' && mayHoldLanding(m.seat, deps));
  const honored = marks.filter(binds);
  const ignored = marks.filter(m => !binds(m));
  return { blocked: honored.length > 0, honored, ignored };
}
