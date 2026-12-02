// KIT mail-route · sender entrance — the ONE routing step both sender entrances (CLI `msg post` · MsgPost tool) run
// before the gate: ✋ hand-block routing by root (hand-routes.yaml), then the upward-mail rule (graphs/policies/upward-mail.yaml ·
// a hand's / sub-coordinator's non-urgent mail to the HQ), then dormant-address reroute (live probe). The
// envelope is updated in place; every move is returned so the entrance logs it and tells the sender one line. A first ✋
// also gets its `hand-ask:` ref here — the post layer answers the same ask inside the dedupe window by reference.
import type { WakeDeps } from '../../loops/msg-wake.js';
import type { RerouteInput } from '../../msg/dormant-reroute.js';
import { routeDormant } from './dormant.js';
import { liveHandCellLookups, liveHandParentOf, type HandCellLookups } from './hand-cells.js';
import { cheapHandClassifier } from './hand-classifier.js';
import { routeHandMail, type HandRoot, type HandRootClassifier } from './hand-route.js';
import type { HandRoutesTable } from './hand-routes.js';
import { applyUpwardRoute, liveUpwardLadder, readUpwardMailPolicy, upwardNote, upwardRoute, type UpwardLadder, type UpwardMailPolicy } from './upward-mail.js';
import { randomUUID } from 'node:crypto';
import { appendQuestionKpi, defaultQuestionLedgerDir, defaultQuestionPolicyLoad, isHandRaise, policyEnforcementReceipt, questionPolicyNote, questionPolicyVerdict, QUESTION_GAPS_DEFAULT, type QuestionPolicyLoad } from './question-policy.js';

export interface EntranceEnvelope extends RerouteInput {
  to: string;
  body: string;
  refs?: string[];
  readonly replyTo?: number | null;
}

export interface EntranceMove {
  /** `upward-bus` = the post is NOT stored: the caller writes one bus status line in `busSpace` instead (upward-mail.ts ②). */
  /** `policy-enforce` = the post is NOT stored: the policy answered it and the entrance wrote the enforcement receipt
   *  (question-policy.ts) · `policy-gap` = sent + «정책 구멍» event · `policy-failopen` = a rule hit that could not be
   *  receipted (no ledger) — sent as addressed so a question is never silently lost. */
  readonly kind: 'hand-route' | 'dormant-reroute' | 'upward-route' | 'upward-decision' | 'upward-fold' | 'upward-bus' | 'policy-enforce' | 'policy-gap' | 'policy-failopen';
  readonly to: string;
  readonly into: string;
  readonly note: string;
  /** QUESTION-TO-POLICY-GATE — the rule id a `policy-enforce` move enforced. */
  readonly rule?: string;
  /** QUESTION-TO-POLICY-GATE — the enforcement door, its owner and the receipt id (events ledger) of a `policy-enforce` move. */
  readonly door?: string;
  readonly owner?: string;
  readonly receipt?: string;
  readonly digest?: boolean;
  readonly root?: HandRoot;
  readonly busSpace?: string;
}

export interface EntranceOptions {
  readonly isLive?: (address: string) => boolean;
  readonly wakeDeps?: WakeDeps;
  /** Defaults to Jev, the decision model (null under bun test); `null` = structured codes only. */
  readonly classifyHand?: HandRootClassifier | null;
  /** Defaults to the live checklist (null under bun test); `null` = no cell lookups. */
  readonly cells?: HandCellLookups | null;
  readonly table?: HandRoutesTable;
  /** The federation ladder parent of a seat — hand-routes.yaml `defaultOwner: coordinator` (live ladder; null under bun test). */
  readonly parentOf?: ((seat: string) => string | null) | null;
  /** UPWARD-MAIL — the policy (default graphs/policies/upward-mail.yaml · null = door off). */
  readonly upwardPolicy?: UpwardMailPolicy | null;
  /** QUESTION-TO-POLICY-GATE — the policy load (undefined = default graphs/policies/question-routing.yaml · null = door off · `{ok:false,reason:'invalid'}` = fail-closed + hole event). */
  readonly questionPolicy?: QuestionPolicyLoad | null;
  /** QUESTION-TO-POLICY-GATE — the KPI/gap JSONL dir (default `<state>/msg` · null = no writes). */
  readonly questionLedgerDir?: string | null;
  /** UPWARD-MAIL — the federation ladder (default: live · null under bun test = door off). */
  readonly upwardLadder?: UpwardLadder | null;
}

export async function routeAtEntrance(envelope: EntranceEnvelope, opts: EntranceOptions = {}): Promise<EntranceMove[]> {
  const moves: EntranceMove[] = [];
  // QUESTION-TO-POLICY-GATE (0.4.3 P0) — before ANY routing: a question aimed at OP · 대표 that the policy answers is
  // never sent (0건 발신); the caller returns the policy answer instead (both senders early-return on the move).
  // A miss still goes out as addressed + one «정책 구멍» event; a refused table = fail-closed (send + hole event).
  // Fail-open everywhere: any throw in the gate (policy read · verdict · ledger) = the question goes out as before.
  try {
    const qLoad = defaultQuestionPolicyLoad(opts.questionPolicy);
    const qDir = opts.questionLedgerDir === undefined ? defaultQuestionLedgerDir() : opts.questionLedgerDir;
    if (qLoad?.ok) {
      const p = qLoad.policy;
      const v = questionPolicyVerdict(p, envelope);
      const at = new Date().toISOString();
      const from = envelope.from.toUpperCase();
      const to = envelope.to.toUpperCase();
      const handRaise = v.action === 'pass' ? false : isHandRaise(p, envelope);
      if (v.action === 'enforce') {
        // 0건 발신 — the enforcement receipt (events ledger) IS the record; no mail row is written in anyone's name.
        // No durable receipt (no ledger dir · append refused) = fail-open: the question goes out as addressed.
        const receipt = policyEnforcementReceipt(p, envelope, v, at, `qp-${randomUUID().slice(0, 12)}`);
        if (qDir && appendQuestionKpi(qDir, p.kpi.eventsLedger, receipt)) {
          appendQuestionKpi(qDir, p.kpi.ledger, { at, action: 'enforce', rule: v.rule.id, owner: v.rule.owner, from, to, kind: envelope.kind ?? null, refs: envelope.refs ?? [], handRaise, receipt: receipt.id });
          return [...moves, { kind: 'policy-enforce', to, into: receipt.executor, note: questionPolicyNote(p, envelope, v, receipt.id), rule: v.rule.id, door: v.rule.enforceDoor, owner: receipt.executor, receipt: receipt.id }];
        }
        if (qDir) appendQuestionKpi(qDir, p.kpi.ledger, { at, action: 'enforce-failopen', rule: v.rule.id, owner: v.rule.owner, from, to, kind: envelope.kind ?? null, refs: envelope.refs ?? [], handRaise });
        moves.push({ kind: 'policy-failopen', to: envelope.to, into: envelope.to, rule: v.rule.id, note: `policy: ${to} 질문이 정책 «${v.rule.title}»(${v.rule.id}) 적중이나 집행 영수 기록 불가 — fail-open 정상 발신 (문: ${v.rule.enforceDoor})` });
      } else if (v.action === 'gap') {
        const gapRef = `${p.gap.refPrefix}unmatched`;
        Object.assign(envelope, { refs: [...(envelope.refs ?? []), gapRef] });
        if (qDir) {
          appendQuestionKpi(qDir, p.kpi.ledger, { at, action: 'gap', rule: null, from, to, kind: envelope.kind ?? null, refs: envelope.refs ?? [], handRaise });
          appendQuestionKpi(qDir, p.gap.ledger, { at, event: p.gap.eventKind, from, to, kind: envelope.kind ?? null, body: envelope.body.slice(0, 300), queue: p.gap.upstreamQueue, handRaise });
        }
        moves.push({ kind: 'policy-gap', to: envelope.to, into: envelope.to, note: `policy: ${to} 질문은 정책 규정 없음 — 정상 발신하고 «정책 구멍» 사건 기록 (${gapRef} · upstream ${p.gap.upstreamQueue})` });
      }
    } else if (qLoad && qLoad.reason === 'invalid' && qDir) {
      appendQuestionKpi(qDir, QUESTION_GAPS_DEFAULT, { at: new Date().toISOString(), event: 'policy-hole', reason: 'invalid-policy', from: envelope.from.toUpperCase(), to: envelope.to.toUpperCase() });
      moves.push({ kind: 'policy-gap', to: envelope.to, into: envelope.to, note: 'policy: 정책 YAML 파싱 실패 — fail-open 질문 정상 발신 + policy-hole 사건 기록' });
    }
  } catch { /* fail-open: the gate never blocks a send */ }
  const classify = opts.classifyHand === undefined ? (text: string) => cheapHandClassifier(text) : opts.classifyHand;
  const cells = opts.cells === undefined ? liveHandCellLookups() : opts.cells;
  const parentOf = opts.parentOf === undefined ? liveHandParentOf() : opts.parentOf;
  const hand = await routeHandMail(envelope, classify, { ...(opts.table ? { table: opts.table } : {}), claimedCellOf: cells?.claimedCellOf ?? null, cellOwnerOf: cells?.cellOwnerOf ?? null, parentOf });
  if (hand) {
    if (hand.rerouted) moves.push({ kind: 'hand-route', to: envelope.to, into: hand.to, note: hand.note, root: hand.root });
    Object.assign(envelope, { to: hand.to, refs: hand.refs, body: hand.body });
  }
  // UPWARD-MAIL-SUBCOORD-FIRST — a hand's / sub-coordinator's non-urgent mail to the HQ (upward-mail.ts · after the ✋ owner
  // route, before the dormant probe: a rerouted coordinator with no live tab still goes to its live reader).
  const policy = opts.upwardPolicy === undefined ? readUpwardMailPolicy() : opts.upwardPolicy;
  const ladder = opts.upwardLadder === undefined ? liveUpwardLadder() : opts.upwardLadder;
  if (policy && ladder) {
    const addressed = envelope.to;
    const route = upwardRoute(policy, envelope, { ladder, claimedCellOf: cells?.claimedCellOf ?? null, cellOwnerOf: cells?.cellOwnerOf ?? null });
    if (route.action === 'bus') return [...moves, { kind: 'upward-bus', to: addressed, into: addressed, note: upwardNote(policy, route), busSpace: route.space }];
    if (route.action !== 'pass') {
      Object.assign(envelope, applyUpwardRoute(policy, envelope, route));
      if (route.action === 'coordinator') moves.push({ kind: 'upward-route', to: addressed, into: envelope.to, note: upwardNote(policy, route) });
      if (route.action === 'decision' || route.action === 'fold') moves.push({ kind: route.action === 'fold' ? 'upward-fold' : 'upward-decision', to: addressed, into: addressed, note: upwardNote(policy, route) });
    }
  }
  const dormant = routeDormant(envelope, { ...(opts.isLive ? { isLive: opts.isLive } : {}), ...(opts.wakeDeps ? { wakeDeps: opts.wakeDeps } : {}) });
  if (dormant) {
    moves.push({ kind: 'dormant-reroute', to: envelope.to, into: dormant.to, note: dormant.note, digest: dormant.digest });
    Object.assign(envelope, { to: dormant.to, refs: dormant.refs, body: dormant.body });
  }
  return moves;
}
