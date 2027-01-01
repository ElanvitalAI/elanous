// DESKTOP-HITL-CARD — a Rooms decision card (ROOMS-CARD-APPROVAL #42324) stands for one decision-ledger entry
// (`decisionRef`). The card's answer is that decision's answer: the ledger decides first, then the room records the line;
// a decision answered on another surface (Work card · Telegram · phone) closes the card. A card whose ref is not a ledger
// id stays a plain room card (pointer only).
import { choiceNeedsFinger, choiceWords } from '../decisions/choice-needs-finger.js';
import { debug } from '../debug/log.js';
import type { DecisionEntry, DecisionLedger } from '../decisions/decision-ledger.js';
import type { RoomsDecisions } from './rooms-api.js';

const find = (ledger: Pick<DecisionLedger, 'list'>, ref: string): DecisionEntry | undefined => {
  try { return ledger.list({ status: 'all' }).find((e) => e.id === ref); } catch { return undefined; }
};
const optionOf = (entry: DecisionEntry, option: { readonly key: string; readonly label: string }) => entry.options.find((o) => o.key === option.key) ?? entry.options.find((o) => o.label.toLowerCase() === option.label.toLowerCase());
const viaOf = (entry: DecisionEntry): string => (entry.decidedBy?.kind === 'human' ? entry.decidedBy.via ?? 'another surface' : 'another surface');

export function roomsDecisions(ledger: Pick<DecisionLedger, 'list' | 'decide'>, via: 'pwa' | 'telegram' = 'pwa'): RoomsDecisions {
  return {
    decide(card, option, by) {
      const ref = card.decisionRef;
      if (!ref) return null;
      const entry = find(ledger, ref);
      if (!entry) return null;
      if (entry.status !== 'open') {
        const label = entry.options.find((o) => o.key === entry.choice)?.label ?? entry.choice ?? entry.status;
        return { status: 409, error: 'card-closed', message: `already answered «${label}» on ${viaOf(entry)}` };
      }
      const target = optionOf(entry, option);
      if (!target) return { status: 400, error: 'bad-choice', message: `decision ${ref} has no option «${option.label}»` };
      try {
        ledger.decide(ref, target.key, { kind: 'human', via }, `room card answer by ${by.name ?? by.address}`);
        debug.log('rooms.card', 'decided', { decision: ref, choice: target.key });
        return null;
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        debug.log('rooms.card', 'decide-failed', { decision: ref, reason: message.slice(0, 120) }, { level: 'warn' });
        return { status: 409, error: 'decision-refused', message: message.slice(0, 200) };
      }
    },
    needsFinger(card, option) { const entry = card.decisionRef ? find(ledger, card.decisionRef) : undefined; return entry ? choiceNeedsFinger(entry, optionOf(entry, option)?.key) : false; },
    words(card, option) { const entry = card.decisionRef ? find(ledger, card.decisionRef) : undefined, one = entry && optionOf(entry, option); return entry && one ? choiceWords(entry, one.key) : undefined; },
    closed(ref) {
      const entry = find(ledger, ref);
      if (!entry || entry.status !== 'decided') return null;
      const label = entry.options.find((o) => o.key === entry.choice)?.label ?? entry.choice ?? '';
      const at = Date.parse(entry.decidedAt ?? '');
      return { label, at: Number.isFinite(at) ? at : 0, via: viaOf(entry) };
    },
  };
}
