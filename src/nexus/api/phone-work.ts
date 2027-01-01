// PHONE-STOPS-ITS-OWN-WORK — the stop button of a watch, a control or a phone ends what that one phone started, and nothing else.
// Who started an answer is written down here when it begins, from the key the phone came with. The door takes no id and no name:
// it looks up the key that asks, so no program on a phone can point it at the work of another screen or of this computer.
// 세 얼굴: 관측 = `phone.work` / 판단 근거 = the key of the request / 인계 = what would not end is counted in the answer.
import { matchPhoneKey } from '../../auth/phone-keys.js';
import { debug } from '../../debug/log.js';
import { requestDevice } from './request-device.js';
import { findSessionMeta } from './webchat-session-owner.js';

export const PHONE_WORK_PATH = '/v1/phone/work';
export const PHONE_WORK_STOP_PATH = '/v1/phone/work/stop';
const ENDS_WITHIN_MS = 5_000; // not-policy: how long a person looks at a wrist for the answer; the stop itself was given at once

interface PhoneWork { readonly phone: string; readonly sessionId: string; readonly since: number; readonly stop: () => void; readonly ended: Promise<void> }
const going = new Set<PhoneWork>();

/** Call it when a phone's answer begins, and what it gives back when that answer is over. */
export function beginPhoneWork(phone: string, sessionId: string, stop: () => void): () => void {
  let over!: () => void;
  const work: PhoneWork = { phone, sessionId, since: Date.now(), stop, ended: new Promise((resolve) => { over = resolve; }) };
  going.add(work);
  return () => { going.delete(work); over(); };
}

/** The phone behind a request: by its key, never by what its program says. */
export const phoneOf = (req: Request): string | undefined =>
  matchPhoneKey(req.headers.get('authorization')?.replace(/^Bearer /u, '').trim(), { device: requestDevice(req) })?.id;

/** For a turn over HTTP. Nothing to end when no phone asked. */
export const phoneWorkOf = (req: Request, sessionId: string, stop: () => void): (() => void) | undefined => {
  const phone = phoneOf(req);
  return phone === undefined ? undefined : beginPhoneWork(phone, sessionId, stop);
};

const say = (status: number, body: unknown): Response => Response.json(body, { status, headers: { 'cache-control': 'no-store' } });

export async function handlePhoneWork(req: Request): Promise<Response> {
  const stops = new URL(req.url).pathname === PHONE_WORK_STOP_PATH;
  if (req.method !== (stops ? 'POST' : 'GET')) return say(405, { error: 'method-not-allowed' });
  const phone = phoneOf(req);
  if (phone === undefined) return say(403, { error: 'not-a-phone' });
  const mine = [...going].filter((work) => work.phone === phone);
  if (!stops) return say(200, { items: mine.map(({ sessionId, since }) => ({ id: sessionId, title: findSessionMeta(sessionId)?.title ?? '', since: new Date(since).toISOString() })) });
  let refused = 0;
  for (const work of mine) try { work.stop(); } catch { refused++; }
  let timer: ReturnType<typeof setTimeout> | undefined;
  await Promise.race([Promise.all(mine.map((work) => work.ended)), new Promise<void>((resolve) => { timer = setTimeout(resolve, ENDS_WITHIN_MS); })]); // wait-reason: a tool may take a moment to let go
  clearTimeout(timer);
  const still = mine.filter((work) => going.has(work)).length;
  debug.log('phone.work', 'stop', { phone, asked: mine.length, still, refused });
  return say(200, { stopped: mine.length - still, still });
}
