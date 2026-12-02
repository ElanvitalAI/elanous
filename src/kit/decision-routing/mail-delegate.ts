// kit/decision-routing/mail-delegate — the COS «주인 위임» thread's one question (COS-LOOP-V4 · DECISION-TIERS §10 «행동 필요 예외(B)
// 는 결정 등급 표의 주인에게(OP 아님)»): a mail in OP's queue that would climb as an OP decision — does the decision-routing table name
// another owner for it?
//
// Structured fields only (standing rule 11-20 · never the body): an explicit `decision-kind:<kind>` ref, then each ref as a signal
// head (with the usual wrappers `signal:` · `incident:` · `reason:` · `exception:` peeled), then the ✋ reason / cause. First match
// wins. A first_class kind, an unrouted signal, or an owner that is OP itself → null (it stays an OP decision — conservative).
import { routeDecision, type DecisionRoute, type DecisionRouting } from './index.js';

export interface DelegateInput {
  readonly from: string;
  readonly refs: readonly string[];
  /** The open ✋'s structured reason / cause (null = a plain mail). */
  readonly handReason?: string | null;
  readonly handCause?: string | null;
}

const WRAPPERS = ['signal:', 'incident:', 'reason:', 'exception:', 'cause:'];
export const DECISION_KIND_REF = 'decision-kind:';
/** The ref a delegated mail carries back to the seat it left (audit · reopen). */
export const DELEGATED_FROM_REF = 'delegated-from:';

/** The signal candidates of one mail, in the order they are tried. Pure. */
export function signalCandidates(input: DelegateInput): string[] {
  const out: string[] = [];
  for (const r of input.refs) {
    const ref = r.trim();
    if (!ref || ref.startsWith('msg:') || ref.startsWith(DECISION_KIND_REF) || ref.startsWith('forwarded-from:') || ref.startsWith('door-tier:') || ref.startsWith(DELEGATED_FROM_REF)) continue;
    const w = WRAPPERS.find(p => ref.startsWith(p));
    out.push(w ? ref.slice(w.length) : ref);
  }
  for (const h of [input.handReason, input.handCause]) if (typeof h === 'string' && h.trim()) out.push(h.trim().toLowerCase());
  return out;
}

/** Pure: the owner this OP-bound decision belongs to, or null (it stays OP's). `seat` = the queue it sits in (OP). */
export function delegateRoute(routing: DecisionRouting | null, input: DelegateInput, seat: string): DecisionRoute | null {
  if (!routing) return null;
  const explicit = input.refs.find(r => r.startsWith(DECISION_KIND_REF))?.slice(DECISION_KIND_REF.length).trim();
  const tries: Array<{ kind?: string; signal?: string }> = [...(explicit ? [{ kind: explicit }] : []), ...signalCandidates(input).map(signal => ({ signal }))];
  for (const t of tries) {
    const r = routeDecision(routing, { ...t, from: input.from, fallback: seat });
    if (r.kind === null) continue;
    if (r.tier === 'first_class' || !r.rerouted || r.to === seat.toUpperCase() || r.to === 'CROWN' || r.to === 'CEO') return null;
    return r;
  }
  return null;
}
