// ROOMS-BOT-TOOLS — a bot's question before it does something, as a card in the owner's own room. The room keeps that it was asked and what was
// answered. What exactly would be done is shown only while the question waits and is never written down: a command or a form may hold a private value.
import { redactSecretText } from '../debug/secret-redaction.js';
import { debug } from '../debug/log.js';
import type { RoomCard } from './room-ledger.js';
import type { RoomsDecisions } from './rooms-api.js';
import { TOOL_ASK } from './room-talk.js';

export type RoomAskAnswer = string | 'timeout' | 'cancelled';
const OWNER = 'human:owner';
const open = new Map<string, (answer: RoomAskAnswer) => void>(), final = new Set<string>();

/** Resolves with the key of the pressed answer, `timeout`, or `cancelled` when the turn was stopped. After that the card takes no press. */
export function waitForAsk(ref: string, ms: number, signal: AbortSignal, needsFinger = false): Promise<RoomAskAnswer> {
  return new Promise((resolve) => {
    const done = (answer: RoomAskAnswer): void => { if (!open.delete(ref)) return; final.delete(ref); clearTimeout(timer); signal.removeEventListener('abort', stop); resolve(answer); };
    const stop = (): void => done('cancelled');
    const timer = setTimeout(() => done('timeout'), ms); // wait: the person may not be there; the turn then ends without doing it
    open.set(ref, done);
    if (needsFinger) final.add(ref);
    signal.addEventListener('abort', stop, { once: true });
    if (signal.aborted) stop();
  });
}

/** The card could not be shown: nobody can answer it. */
export const dropAsk = (ref: string): void => { open.get(ref)?.('cancelled'); };

const mine = (card: RoomCard): string | undefined => (card.decisionRef?.startsWith(TOOL_ASK) ? card.decisionRef : undefined);

/** The answers to tool questions beside the decisions ledger. `here` = this surface shows what would be done; without it the card cannot be pressed. */
export function withToolAsks(inner: RoomsDecisions, here: boolean): RoomsDecisions {
  return {
    decide(card, option, by) {
      const ref = mine(card);
      if (!ref) return inner.decide(card, option, by);
      if (!here) return { status: 409, error: 'answer-in-the-app', message: 'Open the room in Elanous to see what would be done, and answer there.' };
      if (by.address !== OWNER) return { status: 409, error: 'owner-only', message: 'Only the owner of this room answers this.' };
      const answer = open.get(ref);
      if (!answer) return { status: 409, error: 'card-closed', message: 'This question is over. Ask the bot again.' };
      debug.log('rooms.ask', 'answered', { choice: option.key });
      answer(option.key);
      return null;
    },
    needsFinger: (card, option) => { const ref = mine(card); return ref ? option.key !== 'no' && final.has(ref) : inner.needsFinger?.(card, option) ?? false; },
    closed(ref) {
      if (!ref.startsWith(TOOL_ASK)) return inner.closed(ref);
      return here && open.has(ref) ? null : { label: 'over', at: 0, via: 'time' };
    },
  };
}

const flat = (value: unknown): string => (typeof value === 'string' ? value : JSON.stringify(value) ?? '');
/** What would be done, in plain lines, without keys and passwords. */
export function askDetail(args: Record<string, unknown> | undefined): string {
  if (!args) return '';
  const { locale: _locale, browserConfirmation, ...rest } = args;
  const b = browserConfirmation as { site?: unknown; button?: unknown; fields?: unknown } | undefined;
  const fields = Array.isArray(b?.fields) ? b.fields as { name?: unknown; value?: unknown; password?: unknown }[] : [];
  const lines = b && typeof b === 'object'
    ? [flat(b.site ?? ''), flat(b.button ?? ''), ...fields.map((f) => `${flat(f.name ?? '')}: ${f.password ? '••••' : flat(f.value ?? '')}`)]
    : typeof rest.drawing === 'string' && typeof rest.change === 'string' ? [`«${rest.drawing}»`, rest.change]
      : Object.keys(rest).length === 1 ? [flat(Object.values(rest)[0])] : Object.entries(rest).map(([name, value]) => `${name}: ${flat(value)}`);
  return redactSecretText(lines.filter(Boolean).join('\n')).slice(0, 4_000); // not-policy: what one card shows
}
