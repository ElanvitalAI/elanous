// KIT mail-route · sender entrance — the ONE routing step both sender entrances (CLI `msg post` · MsgPost tool) run
// before the gate: ✋ hand-block routing by root (hand-routes.yaml), then the upward-mail rule (graphs/policies/upward-mail.yaml ·
// a hand's / sub-coordinator's non-urgent mail to the HQ), then dormant-address reroute (live probe). The
// envelope is updated in place; every move is returned so the entrance logs it and tells the sender one line. A first ✋
// also gets its `hand-ask:` ref here — the post layer answers the same ask inside the dedupe window by reference.
import type { WakeDeps } from '../../loops/msg-wake.js';
import type { RerouteInput } from '../../msg/dormant-reroute.js';
import { routeDormant } from './dormant.js';
import { liveHandCellLookups, liveHandParentOf, type HandCellLookups } from './hand-cells.js';
import { cheapHandClassifier, type ReferencedMail, type ReferencedMailLookup } from './hand-classifier.js';
import { routeHandMail, type HandRoot, type HandRootClassifier } from './hand-route.js';
import type { HandRoutesTable } from './hand-routes.js';
import { applyUpwardRoute, liveUpwardLadder, readUpwardMailPolicy, upwardNote, upwardRoute, type UpwardLadder, type UpwardMailPolicy } from './upward-mail.js';
import { randomUUID } from 'node:crypto';
import type { JevDecideDeps } from '../jev-decide/index.js';
import { appendQuestionKpi, classifyQuestionByJev, defaultQuestionLedgerDir, defaultQuestionPolicyLoad, isHandRaise, policyEnforcementReceipt, questionPolicyAnswerLine, questionPolicyNote, questionPolicyVerdict, QUESTION_GAPS_DEFAULT, type QuestionPolicyLoad } from './question-policy.js';

export interface EntranceEnvelope extends RerouteInput {
  to: string;
  body: string;
  refs?: string[];
  readonly replyTo?: number | null;
  /** QUESTION-GATE-NO-DROP bypass: a human-origin / crown-delegated post goes straight as addressed. */
  readonly origin?: { readonly kind?: string; readonly delegatedByCrown?: boolean } | null;
}

export interface EntranceMove {
  /** `upward-bus` = the post is NOT stored: the caller writes one bus status line in `busSpace` instead (upward-mail.ts ②). */
  /** `policy-batch` = QUESTION-GATE-NO-DROP: the policy answered it — the post IS stored, re-addressed to the COS doorkeeper's
   *  batch (forwarded-from ⊕ door-tier ⊕ policy-answer refs · the answer appended) · `policy-gap` = sent + «정책 구멍» event. */
  readonly kind: 'hand-route' | 'dormant-reroute' | 'upward-route' | 'upward-decision' | 'upward-fold' | 'upward-bus' | 'policy-batch' | 'policy-gap';
  readonly to: string;
  readonly into: string;
  readonly note: string;
  /** QUESTION-TO-POLICY-GATE — the rule id a `policy-batch` move answered with. */
  readonly rule?: string;
  /** QUESTION-TO-POLICY-GATE — the door, its executor and the receipt id (events ledger · absent = not written) of a `policy-batch` move. */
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
  /** QUESTION-GATE-NO-DROP — the Jev deps for the «정책 구멍» path (undefined = the live kit · no live call under bun test ·
   *  null = Jev not asked). Jev only chooses COS batch vs delivery; a failure = delivery as addressed. */
  readonly questionJev?: JevDecideDeps | null;
  /** UPWARD-MAIL — the federation ladder (default: live · null under bun test = door off). */
  readonly upwardLadder?: UpwardLadder | null;
  /** Optional message lookup for resolving `HUMAN_DECISION` original senders (default: live MsgStore outside bun test). */
  readonly messageById?: ReferencedMailLookup | null;
}

function liveMessageLookup(): ReferencedMailLookup | null {
  if (process.env.BUN_TEST !== undefined || process.env.NODE_ENV === 'test') return null;
  return (id: number): ReferencedMail | null => {
    try {
      /* eslint-disable @typescript-eslint/no-require-imports */
      const { openMsgStore } = require('../../msg/msg-store.js') as typeof import('../../msg/msg-store.js');
      const store = openMsgStore();
      try {
        const row = store.db
          .query('SELECT id, sender, recipient, kind, intent, reply_to, body, refs_json FROM msg_messages WHERE id = ?')
          .get(id) as {
            id: number;
            sender: string;
            recipient: string;
            kind: string | null;
            intent: string | null;
            reply_to: number | null;
            body: string | null;
            refs_json: string | null;
          } | null;
        if (!row) return null;
        let parsedRefs: string[] | null = null;
        if (row.refs_json) {
          try { parsedRefs = JSON.parse(row.refs_json) as string[]; } catch { parsedRefs = null; }
        }
        return {
          id: row.id,
          from: row.sender,
          to: row.recipient,
          kind: row.kind,
          intent: row.intent,
          replyTo: row.reply_to,
          body: row.body,
          refs: parsedRefs,
        };
      } finally {
        store.close();
      }
    } catch {
      return null;
    }
  };
}

export async function routeAtEntrance(envelope: EntranceEnvelope, opts: EntranceOptions = {}): Promise<EntranceMove[]> {
  const moves: EntranceMove[] = [];
  // QUESTION-TO-POLICY-GATE (0.4.3 P0) ⊕ QUESTION-GATE-NO-DROP (CROWN 12-03) — before ANY routing: a question aimed at OP · 대표
  // whose STRUCTURED refs name a policy rule is never dropped — it is re-addressed to the COS doorkeeper's batch with the
  // policy answer appended, and the sender reads the same answer. Urgent · crown · decision/alert · human · proxy lane bypass
  // (question-policy.ts questionBypassReason). A miss still goes out as addressed + one «정책 구멍» event; a refused table =
  // fail-open (send + hole event). Any throw in the gate = the post goes out as addressed.
  try {
    const qLoad = defaultQuestionPolicyLoad(opts.questionPolicy);
    const qDir = opts.questionLedgerDir === undefined ? defaultQuestionLedgerDir() : opts.questionLedgerDir;
    if (qLoad?.ok) {
      const p = qLoad.policy;
      let v = questionPolicyVerdict(p, envelope);
      const at = new Date().toISOString();
      const from = envelope.from.toUpperCase();
      const to = envelope.to.toUpperCase();
      const handRaise = v.action === 'pass' ? false : isHandRaise(p, envelope);
      // CROWN 12-03 15:5x — the «정책 구멍» path asks Jev (the decision model) ONE closed choice: which rule answers it, if
      // any (jev-sites.yaml question-gate.classify). A pick ≥ threshold → the COS batch below · anything else → delivered.
      let jevNote: Record<string, unknown> | null = null;
      if (v.action === 'gap' && opts.questionJev !== null) {
        const pick = await classifyQuestionByJev(p, envelope, opts.questionJev ?? {});
        jevNote = pick.ok ? { jev: pick.rule ? 'rule' : 'none', word: pick.word, p: Number(pick.p.toFixed(3)), threshold: pick.threshold, ms: pick.ms } : { jev: 'unavailable', reason: pick.reason, ms: pick.ms };
        if (pick.ok && pick.rule) v = { action: 'enforce', rule: pick.rule, why: 'jev', p: pick.p };
      }
      if (v.action === 'enforce') {
        // Delivered, never dropped: the receipt (events ledger) is best-effort audit — the batched mail row is the record.
        const receipt = policyEnforcementReceipt(p, envelope, v, at, `qp-${randomUUID().slice(0, 12)}`);
        const receipted = qDir !== null && appendQuestionKpi(qDir, p.kpi.eventsLedger, receipt);
        if (qDir) appendQuestionKpi(qDir, p.kpi.ledger, { at, action: 'enforce', rule: v.rule.id, via: v.why, owner: v.rule.owner, from, to, batchedTo: p.batch.to, kind: envelope.kind ?? null, refs: envelope.refs ?? [], handRaise, receipt: receipted ? receipt.id : null, ...(jevNote ?? {}) });
        const note = questionPolicyNote(p, envelope, v, receipted ? receipt.id : undefined);
        const answer = questionPolicyAnswerLine(p, envelope, v.rule);
        const body = `${envelope.body}\n\n${answer}`;
        const refs = [...(envelope.refs ?? []).filter((r) => !r.startsWith('forwarded-from:') && !r.startsWith('door-tier:')),
          `forwarded-from:${to}`, `door-tier:${p.batch.tier}`, `${p.batch.answerRefPrefix}${v.rule.id}`,
          ...(v.why === 'jev' ? [`policy-via:jev`] : []),
          ...(receipted ? [`${p.kpi.enforcementRefPrefix}${receipt.id}`] : [])];
        Object.assign(envelope, { to: p.batch.to, refs, body });
        // the batch seat is the doorkeeper loop's box — no further ✋ / upward / dormant reroute of a row already placed there
        return [...moves, { kind: 'policy-batch', to, into: p.batch.to, note, rule: v.rule.id, door: v.rule.enforceDoor, owner: receipt.executor, ...(receipted ? { receipt: receipt.id } : {}) }];
      } else if (v.action === 'pass' && v.blockedAutoRule && qDir) {
        appendQuestionKpi(qDir, p.kpi.ledger, { at, action: 'auto-rule-kind-blocked', rule: v.blockedAutoRule, from, to, kind: envelope.kind ?? null });
      } else if (v.action === 'gap') {
        const gapRef = `${p.gap.refPrefix}unmatched`;
        Object.assign(envelope, { refs: [...(envelope.refs ?? []), gapRef] });
        if (qDir) {
          appendQuestionKpi(qDir, p.kpi.ledger, { at, action: 'gap', rule: null, from, to, kind: envelope.kind ?? null, refs: envelope.refs ?? [], handRaise, ...(jevNote ?? {}) });
          appendQuestionKpi(qDir, p.gap.ledger, { at, event: p.gap.eventKind, from, to, kind: envelope.kind ?? null, body: envelope.body.slice(0, 300), queue: p.gap.upstreamQueue, handRaise, ...(jevNote ?? {}) });
        }
        const jevWord = jevNote === null ? '' : jevNote.jev === 'unavailable' ? ` · Jev 판정 불가(${String(jevNote.reason)}) — 정상 발신` : ` · Jev: 정책 질문 아님(${String(jevNote.word)} p=${String(jevNote.p)})`;
        moves.push({ kind: 'policy-gap', to: envelope.to, into: envelope.to, note: `policy: ${to} 질문은 정책 규정 없음 — 정상 발신하고 «정책 구멍» 사건 기록 (${gapRef} · upstream ${p.gap.upstreamQueue})${jevWord}` });
      }
    } else if (qLoad && qLoad.reason === 'invalid' && qDir) {
      appendQuestionKpi(qDir, QUESTION_GAPS_DEFAULT, { at: new Date().toISOString(), event: 'policy-hole', reason: 'invalid-policy', from: envelope.from.toUpperCase(), to: envelope.to.toUpperCase() });
      moves.push({ kind: 'policy-gap', to: envelope.to, into: envelope.to, note: 'policy: 정책 YAML 파싱 실패 — fail-open 질문 정상 발신 + policy-hole 사건 기록' });
    }
  } catch { /* fail-open: the gate never blocks a send */ }
  const classify = opts.classifyHand === undefined ? (text: string) => cheapHandClassifier(text) : opts.classifyHand;
  const cells = opts.cells === undefined ? liveHandCellLookups() : opts.cells;
  const parentOf = opts.parentOf === undefined ? liveHandParentOf() : opts.parentOf;
  const messageById = opts.messageById === undefined ? liveMessageLookup() : opts.messageById;
  const hand = await routeHandMail(envelope, classify, { ...(opts.table ? { table: opts.table } : {}), claimedCellOf: cells?.claimedCellOf ?? null, cellOwnerOf: cells?.cellOwnerOf ?? null, parentOf, messageById });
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
