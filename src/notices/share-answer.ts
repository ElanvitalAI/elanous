// SHARE-ANSWER-RINGS — an answer that was asked for in the share sheet of a phone calls that one phone when it is there. The mark is on the
// request the computer makes for that one turn, and comes from the device the gate saw behind the phone's key: no words can set it, and no
// other turn of the same chat has it. Only a headquarters needs this: everywhere else a finished answer calls the person anyway.
import { listSubscriptions } from '../web-push/subscriptions.js';
import { callsHere } from './apple-here.js';
import { answerNotice, endToldElsewhere } from './chat-notices.js';
import { iphoneMark, phoneBehind } from './iphone.js';
import { noticeDoor } from './notice-door.js';

const asked = new WeakMap<Request, string>();
export const markAnswerFor = (request: Request, device: string): void => { asked.set(request, device); };

/** What the sheet may promise. Null = this phone will not ring. `night`: it is told in the morning of the phone. */
export async function answerRings(device: string | undefined): Promise<{ night: boolean } | null> {
  const door = noticeDoor();
  if (!device || !door.settings().phone || !await callsHere(device, 'share_answer_done')) return null;
  const marks = listSubscriptions().map(one => iphoneMark(one.subscription.endpoint)).filter(mark => mark !== null);
  for (const mark of marks) if (await phoneBehind(mark) === device) return { night: door.phoneNight() > 0 };
  return null;
}

/** For the turn of this request: its end is told to the phone that asked and to nothing else. Null for every other turn. */
export function answerForPhone(request: Request, sessionId: string): { end(how: 'done' | 'failed' | 'stopped'): void } | null {
  const device = asked.get(request);
  if (!device) return null;
  asked.delete(request);
  const free = endToldElsewhere(sessionId);
  let over = false;
  return { end: (how) => { if (over) return; over = true; free(); if (how !== 'stopped') answerNotice(how === 'done' ? 'share_answer_done' : 'share_answer_failed', sessionId, device); } };
}
