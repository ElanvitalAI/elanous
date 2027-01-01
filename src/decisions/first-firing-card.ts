// The person channel for «first firing» gates (WORKFLOW-CANVAS §13-2 · GRAPH-SCHEDULER §1-3): one decision ledger card
// («Needs you» — the same door as graph HITL approval cards, src/graph-runner/graph-approval-card.ts) per held pairing.
// A human «허용» approves; «거절» denies; no answer yet = timeout (the door holds and asks again on its next firing — the
// card is never raised twice for the same pairing). Automated answers never count: only a person allows a first firing.
import { debug } from '../debug/log.js';
import { DecisionLedger } from './decision-ledger.js';

export type FirstFiringCardLedger = Pick<DecisionLedger, 'list' | 'raise'>;

export interface FirstFiringCard {
  /** One ref per exact pairing (door · trigger · target/time · risk class). */
  readonly ref: string;
  readonly title: string;
  /** What is about to fire. */
  readonly situation: string;
  /** Which nodes leave the system / write. */
  readonly why: string;
  readonly raisedBy: string;
}

export async function askFirstFiringByCard(root: string, card: FirstFiringCard, ledger: FirstFiringCardLedger = new DecisionLedger({ stateDir: root })): Promise<'approve' | 'deny' | 'timeout'> {
  const entries = ledger.list({ status: 'all' }).filter(entry => entry.refs?.includes(card.ref));
  const decided = entries.find(entry => entry.decidedBy?.kind === 'human' && typeof entry.choice === 'string');
  if (decided) return decided.choice === 'a' ? 'approve' : 'deny';
  if (entries.length) return 'timeout';
  const entry = ledger.raise({
    title: card.title,
    category: 'scope',
    scqa: { s: card.situation.slice(0, 220), c: card.why.slice(0, 220) },
    options: [{ key: 'a', label: '허용', consequence: '이 짝(트리거·대상·위험 등급)을 허용 — 다음 발화부터 돈다' },
      { key: 'b', label: '거절', consequence: '실행하지 않는다 — 대상이나 위험 등급이 바뀌면 다시 묻는다', refuses: true }],
    recommendation: { skipped: true, reason: '사람 판단' }, raisedBy: { agent: card.raisedBy }, refs: [card.ref],
  });
  debug.log('trigger.first-firing', 'card-raised', { ref: card.ref, decisionId: entry.id });
  return 'timeout';
}

const safe = (value: string) => value.replace(/[^A-Za-z0-9._:*,/@-]/g, '_');
/** Canonical refs: `<door>-first-fire:<key>|<target or time>|<risk>`. */
export const firstFiringCardRef = (door: 'cron' | 'hook', key: string, target: string, danger: string): string =>
  `${door}-first-fire:${safe(key)}|${safe(target)}|${danger}`;
