import { redactSecretText } from '../debug/secret-redaction.js';
import { containsSecret } from '../nexus/apps/app-source-snapshot.js';
import { readShared, saidWith } from '../share/shared-thing.js';
import { madePictureFromOutput, PICTURE_EDIT } from '../works/made-picture.js';
import type { SerializedMessage } from './index.js';

const MASK = '[masked]';

/** A conservative text guard: the snapshot detector also catches encoded forms. */
function safeText(text: string): string {
  const redacted = redactSecretText(text);
  return containsSecret(redacted) ? MASK : redacted;
}

/** CHAT-EDITS-A-PICTURE — a picture the chat showed stands there again. Of that one tool only this leaves, written anew: where the picture
 * lies, who made it and its size. Not its words, not its arguments. And only a picture that was made in this very chat, by the service's own
 * mark (madeIn); the door that gives the bytes asks the same again. Without `made` nothing of a tool leaves. */
export type MadeHere = (place: string) => boolean;
function madePicture(message: SerializedMessage, made?: MadeHere): Pick<SerializedMessage, 'toolName' | 'toolResult'> | undefined {
  const picture = made && message.toolName === PICTURE_EDIT ? madePictureFromOutput(PICTURE_EDIT, message.toolResult) : null;
  return picture && made!(picture.place) && safeText(picture.place) === picture.place ? { toolName: PICTURE_EDIT, toolResult: JSON.stringify({ picture }) } : undefined;
}

/** Which bot answered, so that the answer keeps its name when the chat is opened again. Only the id, only of an answer, and only in the form
 * that the ids of this home have (persona/loader.ts; those made here have at most 32 letters and a number). Everything else is dropped. */
const BOT_ID = /^[a-z0-9_][a-z0-9_-]{0,39}$/i; // not-policy: the form of an id
function answeredBy(message: SerializedMessage): Pick<SerializedMessage, 'botTurnOwner'> {
  const id: unknown = message.role === 'assistant' ? message.botTurnOwner : undefined;
  return typeof id === 'string' && BOT_ID.test(id) && safeText(id) === id ? { botTurnOwner: id } : {};
}

/** Only the visible words and attachment names are eligible for a device copy.
 * Tool records and their arguments/results are deliberately not serialized. */
export function forAnotherDevice(message: SerializedMessage, made?: MadeHere): SerializedMessage {
  if (message.role === 'tool') return { role: message.role, ts: message.ts, content: MASK, ...madePicture(message, made) };
  const shared = readShared(message.content);
  const content = shared
    ? saidWith(safeText(shared.said), shared.things.map((thing) => ({ kind: thing.kind, title: safeText(thing.title),
      ...(thing.kind === 'picture' && thing.file && thing.file.type.startsWith('image/') && thing.file.size <= 256_000
        ? { file: { ...thing.file, name: safeText(thing.file.name) } } : {}) })))
    : safeText(message.content);
  return { role: message.role, ts: message.ts, content, ...answeredBy(message) };
}

/** Use this for a transcript, rather than projecting messages independently:
 * a detector match spanning adjacent visible lines requires hiding both lines. */
export function transcriptForAnotherDevice(messages: readonly SerializedMessage[], made?: MadeHere): SerializedMessage[] {
  const visible = messages.map((message) => readShared(message.content)?.said ?? message.content);
  const hidden = new Set<number>();
  for (let i = 0; i + 1 < visible.length; i++) {
    const joined = visible[i]! + visible[i + 1]!;
    if (containsSecret(joined) || redactSecretText(joined) !== joined) {
      hidden.add(i); hidden.add(i + 1);
    }
  }
  return messages.map((message, i) => {
    if (!hidden.has(i)) return forAnotherDevice(message, made);
    const shared = readShared(message.content);
    return shared
      ? forAnotherDevice({ ...message, content: saidWith(MASK, shared.things.map((thing) => ({ kind: thing.kind, title: safeText(thing.title) }))) })
      : { role: message.role, ts: message.ts, content: MASK, ...answeredBy(message) };
  });
}
