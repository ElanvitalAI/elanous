// ONE-DOOR-FOR-NOTICES — the decision cards of the app: the same service as Telegram's (src/decisions/decision-cards.ts), with the door as
// its messenger. Answered anywhere = over here.
import { DECISION_IN_CARD, DECISION_IN_REMINDER, webPushRings, webPushUrgency } from '../decisions/web-push-decision-cards.js';
import { CROWN_SIGN_PRIVATE_REF, type CardTransport } from '../decisions/decision-cards.js';
import type { DecisionEntry, DecisionLedger } from '../decisions/decision-ledger.js';
import { askOf, hitlPolicy, tierRef, TO_OWNER_REF } from '../work-canvas/hitl.js';
import { callsOwnPhones } from './apple-here.js';
import { noticeDoor, noticeHappened, noticeOver } from './notice-door.js';

export const decisionKey = (id: string): string => `decision-${id}`;

/** An elan's question opens the Work board of its organ, where it is answered on the unit that waits; any other opens Home. */
export function decisionUrl(entry: Pick<DecisionEntry, 'id' | 'refs'>): string {
  const id = encodeURIComponent(entry.id), organ = askOf(entry.refs).ask?.organ;
  return organ ? `/app/work/?organ=${encodeURIComponent(organ)}&decision=${id}` : `/app/home/?decision=${id}`;
}

/** Is it the owner who is asked? The card says first class, and it is raised to them, or only they can sign it, or it is of what is always
 *  theirs (money, security, secrets, what cannot be undone, publishing). First class alone is also OP's: organisation, targets, phases. */
export const asksOwner = (entry: Pick<DecisionEntry, 'category' | 'refs'>): boolean => entry.refs?.find(ref => ref.startsWith('tier:')) === tierRef('first_class')
  && (entry.refs.includes(TO_OWNER_REF) || entry.refs.includes(CROWN_SIGN_PRIVATE_REF) || hitlPolicy().firstClassCategories.includes(entry.category));

export function decisionNotices(ledger: DecisionLedger, now: () => Date = () => new Date()): CardTransport {
  const happened = (id: string, kind?: string): boolean => {
    const entry = ledger.show(id);
    if (entry.status !== 'open') return false;
    const due = entry.dueAt === undefined ? NaN : Date.parse(entry.dueAt);
    // At a headquarters a question of the owner's own goes to their phone, once; what another seat may answer never does.
    const own = callsOwnPhones() && asksOwner(entry);
    if (own && kind && noticeDoor().ledger.get(decisionKey(id))?.kind === 'owner_decision') return true;
    noticeHappened({ key: decisionKey(id), ...(own ? { only: 'phone' as const } : {}), kind: own ? 'owner_decision' : kind ?? (webPushRings(webPushUrgency(entry, now())) ? 'decision' : 'decision_later'), place: decisionKey(id),
      url: decisionUrl(entry), name: entry.title, ...(Number.isFinite(due) ? { deadline: due } : {}) });
    return true;
  };
  return {
    platform: 'webpush', // the name its card book already has on every computer: no old decision is announced again
    ownerChats: async () => ['notices'],
    send: async (_chat, view) => { const id = DECISION_IN_CARD.exec(view.text)?.[1]; return id && happened(id) ? { chat: 'notices', message: id } : null; },
    edit: async (ref) => { if (ledger.show(ref.message).status !== 'open') noticeOver(decisionKey(ref.message)); },
    notify: async (_chat, text) => { const id = DECISION_IN_REMINDER.exec(text)?.[1]; if (id) happened(id, 'decision_soon'); },
  };
}
