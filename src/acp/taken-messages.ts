// A-HELD-MESSAGE-TWO-HOLES — which messages of a conversation the service has already taken, on either road of the chat page (its line,
// `session/prompt`, and `POST /v1/prompt/stream`). A page that lost its connection before the answer cannot know whether its message
// arrived. It sends it again under the same id, and the service does not run it twice. Kept while the service runs.

/** What a page that asks again on the second road is answered. Null: the message is taken, and its answer is only in the conversation. */
export type TakenEnd = { event: 'turn-end' | 'error'; data: Record<string, unknown> } | null;

export interface TakenMessage {
  readonly road: 'line' | 'stream';
  readonly end: Promise<TakenEnd>;
  /** Its turn failed or never began: the same message may be said again. */
  failed: boolean;
  settle(end: TakenEnd, failed?: boolean): void;
}

const KEPT = 500; // the newest ones: a page asks again within minutes
const taken = new Map<string, TakenMessage>();
const keyOf = (sessionId: string, messageId: string): string => JSON.stringify([sessionId, messageId]);

/** The message, when it was taken and may not be run again. */
export function takenMessage(sessionId: string, messageId: string, road?: TakenMessage['road']): TakenMessage | undefined {
  const one = taken.get(keyOf(sessionId, messageId));
  return one && !one.failed && (!road || one.road === road) ? one : undefined;
}

export function takeMessage(sessionId: string, messageId: string, road: TakenMessage['road']): TakenMessage {
  let resolve!: (end: TakenEnd) => void;
  const one: TakenMessage = {
    road, failed: false, end: new Promise((done) => { resolve = done; }),
    settle(end, failed = false) { if (failed) one.failed = true; resolve(end); },
  };
  const key = keyOf(sessionId, messageId);
  taken.delete(key);
  taken.set(key, one);
  if (taken.size > KEPT) taken.delete(taken.keys().next().value!);
  return one;
}
