import type { FleetVerdict } from '../../kit/fleet-audit/index.js';
import type { MsgStore } from '../../msg/msg-store.js';
import { ackInboundReplies, loadOwnInboxPolicy, pendingOwnMail, viaAlias } from '../own-inbox.js';

/** Answer from the current audit's observations. A receipt must never trigger another audit or a judge turn. */
export interface AuditOwnerInbox {
  readonly store: MsgStore;
  readonly address: string;
  readonly now: Date;
  readonly verdicts: readonly FleetVerdict[];
}

function auditReply(refs: readonly string[], verdicts: readonly FleetVerdict[]): string {
  const targets = refs.filter(ref => ref.startsWith('agent:'));
  if (targets.length !== 1 || !/^agent:[a-z][a-z0-9-]{0,62}$/u.test(targets[0]!)) {
    return 'Blocked: provide exactly one agent:<id> reference so the audit can identify its subject.';
  }
  const id = targets[0]!.slice('agent:'.length);
  const verdict = verdicts.find(row => row.id === id);
  if (!verdict) {
    return `Blocked: the current fleet audit has no reading for ${id}. Verify its registration and last tick, then resubmit.`;
  }
  return `Audit observed ${id}: last tick ${verdict.tickAt ?? 'unknown'}, KPI ${verdict.kpiState}, findings ${verdict.flags.join(', ') || 'none'}.`;
}

/** One reply per request, even if the next tick retries after sending but before recording seen. */
export function answerAuditOwnerInbox({ store, address, now, verdicts }: AuditOwnerInbox): number {
  const nowMs = now.getTime();
  ackInboundReplies(store, address, nowMs);
  // An existing reply may precede a failed seen receipt. Provenance lets this pass finish that receipt.
  const pending = pendingOwnMail(store, address, nowMs, loadOwnInboxPolicy().pendingFetchMax, { retryUnackedAnswers: true });
  let answered = 0;
  for (const mail of pending) {
    const receipt = { messageId: mail.id, recipient: mail.to, source: 'loop-agent' } as const;
    store.recordReceipt({ ...receipt, state: 'delivered' });
    const decision = mail.kind === 'decision' || mail.intent === 'decision';
    const request = mail.intent === 'request' || mail.kind === 'request' || mail.kind === 'question';
    if (mail.kind !== 'reply' && (decision || request)) {
      const body = decision
        ? 'Blocked: AUD reports fleet observations. Submit sign-off requests through the judgment queue.'
        : auditReply(mail.refs ?? [], verdicts);
      store.appendWithProvenance({
        from: address, to: mail.from, kind: 'reply', replyTo: mail.id, refs: [`msg:${mail.id}`], body: viaAlias(address, mail) + body,
      }, `audit-owner-reply:${mail.id}`);
      answered += 1;
    }
    store.recordReceipt({ ...receipt, state: 'seen' });
  }
  return answered;
}
