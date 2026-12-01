// KIT mail-route · GUARDIAN-HAND-SLA-ENV (0.4.5 P1 · 11-28 03:0x #199671 42m · #199748 32m):
// Environment-reason ✋ mails (TOOL_DENIED · PROVIDER_ERROR · APPROVAL_PENDING) sitting in front of GUARDIAN never wait
// silently until an OP beacon card:
//   1. When GUARDIAN already holds the structured fact in its own world/decision state (credential metadata · fuel quota
//      route · approval decision fact), it closes the ✋ directly with an atomic `hand-outcome:<rootId>` reply.
//   2. When GUARDIAN cannot answer from its own facts, `sweepLoopHandSla` hands the ✋ off past SLA (hand-routes.yaml
//      `loopHands.byReason` → TC) so OP beacon cards stay 0.
//
// Security invariant: never emits credential values or secrets — only metadata (provider id · status · route · ref).
import type { MsgStore } from '../../msg/msg-store.js';
import { appendOnce, keepsWaiting, openHands, type HandMail } from '../../msg/hand-raise-ladder.js';
import type { FuelRoutes } from '../../guardian-agent/fuel.js';
import type { WorldEntry } from '../../guardian-agent/world.js';
import { readHandRoutes, type HandRoutesTable } from './hand-routes.js';
import { sweepLoopHandSla, type LoopHandReport } from './dormant-watch.js';

export const ENV_HAND_REASONS = ['TOOL_DENIED', 'PROVIDER_ERROR', 'APPROVAL_PENDING'] as const;
export type EnvHandReason = (typeof ENV_HAND_REASONS)[number];

export const GUARDIAN_ENV_ANSWER_REF = 'guardian-env-answer';

const ENV_REASON_SET = new Set<string>(ENV_HAND_REASONS);

export function isEnvHandReason(reason: string): reason is EnvHandReason {
  return ENV_REASON_SET.has(reason.trim().toUpperCase());
}

export interface GuardianApprovalFact {
  readonly key: string;
  readonly status: 'approved' | 'denied' | 'pending-owner';
  readonly ref: string;
  readonly detail: string;
  /** Required when status === 'pending-owner' so the reply satisfies BEACON-LADDER ② (owner ⊕ deadline). */
  readonly owner?: string;
  readonly deadline?: string;
}

export interface GuardianEnvFacts {
  readonly world: readonly WorldEntry[];
  readonly routes?: FuelRoutes | null;
  readonly approvals?: readonly GuardianApprovalFact[];
}

export interface GuardianDirectAnswer {
  readonly action: 'resolve' | 'reject';
  readonly factKind: 'credential' | 'quota' | 'approval';
  readonly text: string;
  readonly refs: readonly string[];
  readonly owner?: string;
  readonly deadline?: string;
}

export interface GuardianEnvHandAnswered {
  readonly msgId: number;
  readonly rootId: number;
  readonly seat: string;
  readonly reason: EnvHandReason;
  readonly action: 'resolve' | 'reject';
  readonly factKind: 'credential' | 'quota' | 'approval';
  readonly mailId: number | null;
  readonly waitedMin: number;
}

export interface ReconcileGuardianEnvHandsInput {
  readonly nowMs?: number;
  readonly live?: boolean;
  readonly hq?: string;
  readonly table?: HandRoutesTable;
  readonly parentOf?: ((seat: string) => string) | null;
  readonly facts: GuardianEnvFacts;
  readonly log?: (event: string, data: Record<string, unknown>) => void;
}

export interface GuardianEnvHandsReport {
  readonly answered: readonly GuardianEnvHandAnswered[];
  readonly sla: LoopHandReport;
  readonly closedCount: number;
  readonly beaconCards: number;
  readonly line: string;
}

const CRED_HINT_RE = /cred|oauth|auth|token|key|lease|mirror|login|codex|자격|인증|토큰|열쇠|키|로그인/i;
const HOST_HINT_RE = /host|ssh|remote|unreachable|overload|호스트|원격/i;

const pctLabel = (e: WorldEntry): string =>
  typeof e.facts.used === 'number' ? `${Math.round((e.facts.used as number) * 100)}%` : e.status;

const handHaystack = (hand: Pick<HandMail, 'body' | 'refs' | 'blockedSeat' | 'blockId'>): string =>
  `${hand.body} ${(hand.refs ?? []).join(' ')} ${hand.blockedSeat} ${hand.blockId}`.toLowerCase();

function matchAccounts(hand: Pick<HandMail, 'body' | 'refs' | 'blockedSeat' | 'blockId'>, accounts: readonly WorldEntry[]): readonly WorldEntry[] {
  const hay = handHaystack(hand);
  const direct = accounts.filter((a) => {
    const id = a.id.toLowerCase();
    const prov = id.split(':')[0] ?? id;
    const pack = typeof a.facts.pack === 'string' ? a.facts.pack.toLowerCase() : '';
    return hay.includes(id) || (prov.length >= 3 && hay.includes(prov)) || (pack.length >= 3 && hay.includes(pack));
  });
  return direct.length > 0 ? direct : accounts;
}

function answerProviderError(
  hand: Pick<HandMail, 'body' | 'refs' | 'blockedSeat' | 'blockId'>,
  facts: GuardianEnvFacts,
): GuardianDirectAnswer | null {
  const accounts = facts.world.filter((e) => e.kind === 'account');
  if (accounts.length === 0) return null;
  const matched = matchAccounts(hand, accounts);
  const healthy = matched.filter((a) => a.status === 'ok' || a.status === 'low');
  const bad = matched.filter((a) => a.status === 'exhausted' || a.status === 'stale' || a.status === 'bad' || a.status === 'broken');
  const routeParts: string[] = [];
  if (facts.routes) {
    for (const [prov, order] of Object.entries(facts.routes.providers)) {
      if (order.length > 0) routeParts.push(`${prov}:${order.join('→')}`);
    }
  }
  const summary = matched.slice(0, 4).map((a) => `${a.id}=${a.status}(${pctLabel(a)})`).join(', ');
  const factRefs = ['guardian-fact:quota', ...matched.slice(0, 4).map((a) => `guardian-account:${a.id}`)];
  if (healthy.length > 0) {
    const pick = healthy.slice(0, 3).map((a) => `${a.id}(${pctLabel(a)})`).join(', ');
    const routeNote = routeParts.length > 0 ? ` · route ${routeParts.slice(0, 2).join(' | ')}` : '';
    return {
      action: 'resolve',
      factKind: 'quota',
      refs: factRefs,
      text: `수호자 쿼터 사실 확인: 가용 계정 ${pick} 확인됨(${summary}${routeNote}) — 해당 경로로 즉시 재개`,
    };
  }
  if (bad.length > 0) {
    const routeNote = routeParts.length > 0 ? ` · 전환 가능 경로 ${routeParts.slice(0, 2).join(' | ')}` : ' · 가용 구독 경로 없음';
    return {
      action: 'resolve',
      factKind: 'quota',
      refs: [...factRefs, 'guardian-fact:quota-exhausted'],
      text: `수호자 쿼터 사실 확인: 요청 프로바이더 소진/이상(${summary}${routeNote}) — 모델/계정 전환 후 재시도`,
    };
  }
  return null;
}

function answerToolDenied(
  hand: Pick<HandMail, 'body' | 'refs' | 'blockedSeat' | 'blockId'>,
  facts: GuardianEnvFacts,
): GuardianDirectAnswer | null {
  const hay = handHaystack(hand);
  const creds = facts.world.filter((e) => e.kind === 'credential');
  const matchedCreds = creds.filter((c) => {
    const id = c.id.toLowerCase();
    const short = id.split(':')[0] ?? id;
    return hay.includes(id) || (short.length >= 3 && hay.includes(short));
  });
  const useCreds = matchedCreds.length > 0 ? matchedCreds : (CRED_HINT_RE.test(hay) ? creds : []);
  if (useCreds.length > 0) {
    const degraded = useCreds.filter((c) => c.status !== 'ok');
    const summary = useCreds.slice(0, 4).map((c) => `${c.id}=${c.status}`).join(', ');
    const factRefs = ['guardian-fact:credential', ...useCreds.slice(0, 4).map((c) => `guardian-cred:${c.id}`)];
    if (degraded.length > 0) {
      return {
        action: 'resolve',
        factKind: 'credential',
        refs: [...factRefs, 'guardian-fact:credential-degraded'],
        text: `수호자 자격 사실 확인: 자격 이상(${summary}) — 열쇠지기 갱신/재로그인 카드 기준으로 전환 후 재실행`,
      };
    }
    return {
      action: 'resolve',
      factKind: 'credential',
      refs: factRefs,
      text: `수호자 자격 사실 확인: 자격 메타데이터 정상(${summary}) — 동일 자격으로 즉시 재시도 가능`,
    };
  }
  const hosts = facts.world.filter((e) => e.kind === 'host');
  const matchedHosts = hosts.filter((h) => hay.includes(h.id.toLowerCase()));
  const useHosts = matchedHosts.length > 0 ? matchedHosts : (HOST_HINT_RE.test(hay) ? hosts.filter((h) => h.status !== 'ok') : []);
  if (useHosts.length > 0) {
    const healthy = hosts.filter((h) => h.status === 'ok').map((h) => h.id);
    const summary = useHosts.slice(0, 4).map((h) => `${h.id}=${h.status}`).join(', ');
    return {
      action: 'resolve',
      factKind: 'credential',
      refs: ['guardian-fact:host', ...useHosts.slice(0, 4).map((h) => `guardian-host:${h.id}`)],
      text: `수호자 호스트 사실 확인: ${summary}${healthy.length > 0 ? ` · 정상 호스트 ${healthy.slice(0, 3).join(', ')}로 전환` : ' · 가용 호스트 없음'}`,
    };
  }
  return null;
}

function answerApprovalPending(
  hand: Pick<HandMail, 'body' | 'refs' | 'blockedSeat' | 'blockId'>,
  facts: GuardianEnvFacts,
): GuardianDirectAnswer | null {
  const approvals = facts.approvals ?? [];
  if (approvals.length === 0) return null;
  const hay = handHaystack(hand);
  const refs = (hand.refs ?? []).map((r) => r.toLowerCase());
  const matched = approvals.find((a) => {
    const k = a.key.toLowerCase();
    const r = a.ref.toLowerCase();
    return (k.length > 0 && (hay.includes(k) || refs.some((x) => x.includes(k))))
      || (r.length > 0 && (hay.includes(r) || refs.some((x) => x.includes(r))));
  });
  if (!matched) return null;
  if (matched.status === 'approved') {
    return {
      action: 'resolve',
      factKind: 'approval',
      refs: ['guardian-fact:approval', matched.ref],
      text: `수호자 승인 사실 확인: 승인 완료(${matched.ref}) — ${matched.detail}`,
    };
  }
  if (matched.status === 'denied') {
    return {
      action: 'reject',
      factKind: 'approval',
      refs: ['guardian-fact:approval', matched.ref],
      text: `수호자 승인 사실 확인: 승인 거절(${matched.ref}) — ${matched.detail}`,
    };
  }
  // pending-owner closes only when concrete owner ⊕ deadline exist (BEACON-LADDER ②)
  if (matched.owner?.trim() && matched.deadline?.trim()) {
    return {
      action: 'resolve',
      factKind: 'approval',
      owner: matched.owner.trim().toUpperCase(),
      deadline: matched.deadline.trim(),
      refs: ['guardian-fact:approval', matched.ref],
      text: `수호자 승인 현황 확인(${matched.ref}): 담당 ${matched.owner.trim().toUpperCase()} · 기한 ${matched.deadline.trim()} — ${matched.detail}`,
    };
  }
  return null;
}

/** Pure: if GUARDIAN holds a concrete structured fact answering an env-reason ✋, return the direct outcome; else null. */
export function answerEnvHandFromFacts(
  hand: Pick<HandMail, 'id' | 'reason' | 'body' | 'refs' | 'blockedSeat' | 'blockId'>,
  facts: GuardianEnvFacts,
): GuardianDirectAnswer | null {
  const reason = hand.reason.trim().toUpperCase();
  if (reason === 'PROVIDER_ERROR') return answerProviderError(hand, facts);
  if (reason === 'TOOL_DENIED') return answerToolDenied(hand, facts);
  if (reason === 'APPROVAL_PENDING') return answerApprovalPending(hand, facts);
  return null;
}

/**
 * Reconcile open environment-reason ✋ mails at GUARDIAN:
 *  1) Directly close any env ✋ answerable from GUARDIAN's own structured facts (`hand-outcome:<rootId>`).
 *  2) Run `sweepLoopHandSla` so remaining open ✋ past SLA hand off via `hand-routes.yaml loopHands.byReason` (TC, 0 OP beacon).
 */
export function reconcileGuardianEnvHands(
  store: MsgStore,
  input: ReconcileGuardianEnvHandsInput,
): GuardianEnvHandsReport {
  const table = input.table ?? readHandRoutes();
  const nowMs = input.nowMs ?? Date.now();
  const receivers = table.loopHands.receivers;
  const answered: GuardianEnvHandAnswered[] = [];

  if (receivers.size > 0) {
    const opens = openHands(store, { now: nowMs })
      .filter((h) => receivers.has(h.receiver.trim().toUpperCase()))
      .filter((h) => isEnvHandReason(h.reason));

    for (const hand of opens) {
      const reason = hand.reason.trim().toUpperCase() as EnvHandReason;
      const ans = answerEnvHandFromFacts(hand, input.facts);
      if (!ans) continue;
      const extraOwnerRefs = ans.owner && ans.deadline ? [`hand-owner:${ans.owner}`, `hand-deadline:${ans.deadline}`] : [];
      const refs = [
        `hand-outcome:${ans.action}`,
        `hand-of:${hand.rootId}`,
        `hand-msg:${hand.id}`,
        GUARDIAN_ENV_ANSWER_REF,
        ...extraOwnerRefs,
        ...ans.refs,
      ];
      // Guard against BEACON-LADDER ② silent holds: never emit an outcome that keepsWaiting() would reject.
      if (ans.action === 'resolve' && keepsWaiting(ans.text, refs)) continue;

      const waitedMin = Math.max(0, Math.floor(hand.waitedMs / 60_000));
      if (input.live === false) {
        answered.push({
          msgId: hand.id, rootId: hand.rootId, seat: hand.blockedSeat, reason,
          action: ans.action, factKind: ans.factKind, mailId: null, waitedMin,
        });
        continue;
      }

      try {
        const label = ans.action === 'resolve' ? 'RESOLVED' : 'REJECTED';
        const ownerPrefix = ans.owner && ans.deadline ? ` owner ${ans.owner} · by ${ans.deadline} ·` : '';
        const written = appendOnce(store, `hand-outcome:${hand.rootId}`, () => ({
          from: hand.receiver.trim().toUpperCase(),
          to: hand.blockedSeat,
          kind: 'reply',
          intent: 'decision',
          replyTo: hand.rootId,
          ...(hand.correlationId ? { correlationId: hand.correlationId } : {}),
          refs,
          body: `[✋ ${label} · ${hand.receiver.trim().toUpperCase()}]${ownerPrefix} ${ans.text}`,
        }));
        if (!written.fresh) continue;
        answered.push({
          msgId: hand.id, rootId: hand.rootId, seat: hand.blockedSeat, reason,
          action: ans.action, factKind: ans.factKind, mailId: written.mail.id, waitedMin,
        });
        try {
          input.log?.('guardian.env-hand-answered', {
            msgId: hand.id, rootId: hand.rootId, seat: hand.blockedSeat, reason,
            action: ans.action, factKind: ans.factKind, mailId: written.mail.id, waitedMin,
          });
        } catch { /* fail-open */ }
      } catch (error) {
        try {
          input.log?.('guardian.env-hand-answer-failed', {
            msgId: hand.id, reason, error: String(error).slice(0, 200),
          });
        } catch { /* fail-open */ }
      }
    }
  }

  const sla = sweepLoopHandSla(store, {
    nowMs,
    live: input.live,
    hq: input.hq,
    table,
    parentOf: input.parentOf,
    log: input.log,
  });
  const closedCount = answered.length + sla.moved.length;
  const beaconCards = sla.toBeacon.length;
  const line = `guardian env ✋: answered=${answered.length} · handed=${sla.moved.length} · op-beacon=${beaconCards}`;
  return { answered, sla, closedCount, beaconCards, line };
}

/** Fail-open read of DecisionLedger approval facts for `livePulseDeps`. */
export function liveApprovalFacts(stateRoot: string): readonly GuardianApprovalFact[] {
  try {
    const mod = require('../../decisions/decision-ledger.js') as typeof import('../../decisions/decision-ledger.js');
    const items = new mod.DecisionLedger({ stateDir: stateRoot }).list({ status: 'all' });
    const out: GuardianApprovalFact[] = [];
    for (const d of items) {
      const refs = d.refs ?? [];
      const key = refs.find((r) => r.startsWith('block:') || r.startsWith('hand-ask:') || r.startsWith('approval:')) ?? d.id;
      if (d.status === 'decided') {
        const choice = (d.choice ?? '').toLowerCase();
        const denied = /reject|deny|cancel|stop|중단|거절|취소/.test(choice);
        out.push({
          key,
          status: denied ? 'denied' : 'approved',
          ref: `decision:${d.id}`,
          detail: `${d.title} (choice=${d.choice ?? 'decided'})`,
        });
      } else if (d.status === 'open') {
        const owner = refs.find((r) => r.startsWith('hand-owner:'))?.slice('hand-owner:'.length);
        const deadline = refs.find((r) => r.startsWith('hand-deadline:'))?.slice('hand-deadline:'.length);
        if (owner && deadline) {
          out.push({
            key,
            status: 'pending-owner',
            ref: `decision:${d.id}`,
            owner,
            deadline,
            detail: d.title,
          });
        }
      }
    }
    return out;
  } catch {
    return [];
  }
}
