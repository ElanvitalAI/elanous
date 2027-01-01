// LIVE-EYES-TALK — the door of live talks: GET says whether this computer can and what it costs, POST starts, keeps alive and ends one.
// Only the owner of this daemon gets here (http-server.ts asks first). «hand» ends a running hand of Skydive too, at once.
import policy from '../../../graphs/policies/live-eyes.yaml';
import { effectiveInstanceRoot } from '../../instance/resolve.js';
import { createLiveEyes, type LiveEyes, type LiveEyesPolicy } from '../../live-eyes/session.js';
import { cleanLiveEyesError, liveEyesKeyPlan, missingLiveEyesKeyMessage } from '../../live-eyes/key.js';
import { stopHand } from '../../live-eyes/stop.js';
import { guestAllowsHand } from '../../live-eyes/guest.js';
import { checkLiveKey } from '../../live-eyes/check-key.js';

export const LIVE_EYES_PATH = '/v1/live-eyes';
const OFFER_MOST = 64_000; // not-policy: an offer of a browser is a few thousand letters
const say = (body: unknown, status = 200): Response => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', 'access-control-allow-origin': '*' } });

type HandAnswer = { stopped: boolean; unsure?: true };
/** Ends a hand run of this computer: the request first, then the desktop app, whose run may live under another folder. */
export async function stopHandNow(root = effectiveInstanceRoot(), app = async (): Promise<HandAnswer> => (await import('../../tool-runtime/desktop-browser-runtimes.js')).callDesktopScreenStop()): Promise<HandAnswer> {
  return stopHand(root, app);
}

let live: LiveEyes | null = null;
export function stopLiveEyes(): void { live?.shutdown(); }

const shipped = (): LiveEyes => {
  const livePolicy = policy as unknown as LiveEyesPolicy;
  const chosen = liveEyesKeyPlan(livePolicy.keys);
  return live ??= createLiveEyes({
  root: effectiveInstanceRoot(), policy: livePolicy,
  // The resolver is the daemon-only boundary.  It ignores every policy candidate
  // except the one selected by the home rule, so a person's daemon can never fall
  // through to HQ's trial key (and the page never receives this value).
  keyOf: async (name) => name === chosen.name
    ? process.env[name]?.trim() || (await import('../config/secrets/index.js')).getSecretAsync(name)
    : undefined,
  post: (url, init) => fetch(url, init),
  attach: (url, key, events) => {
    const socket = new WebSocket(url, { headers: { Authorization: `Bearer ${key}` } } as never);
    socket.onopen = () => events.open();
    socket.onmessage = (message) => { try { events.event(JSON.parse(String(message.data)) as Record<string, unknown>); } catch { /* not an event of the service */ } };
    socket.onclose = () => events.gone();
    socket.onerror = () => undefined; // a close follows
    return { send: (event) => { if (socket.readyState !== WebSocket.OPEN) throw new Error('Live eyes watch is not open'); socket.send(JSON.stringify(event)); }, close: () => socket.close() };
  },
  });
};

export async function handleLiveEyes(
  request: Request,
  eyes: LiveEyes = shipped(),
  stopHand: () => Promise<HandAnswer> = () => stopHandNow(),
  allowHand: () => boolean = () => guestAllowsHand(effectiveInstanceRoot()),
  authenticateMember?: (request: Request) => Promise<string | null> | string | null,
  checkKey: typeof checkLiveKey = checkLiveKey,
  storedKey: () => Promise<string | undefined> = async () => {
    const name = liveEyesKeyPlan((policy as unknown as LiveEyesPolicy).keys).name;
    return process.env[name]?.trim() || (await import('../config/secrets/index.js')).getSecretAsync(name);
  },
): Promise<Response> {
  let memberId: string | undefined;
  if (authenticateMember) {
    const resolved = await authenticateMember(request);
    if (!resolved) return say({ ok: false, why: 'not-allowed', error: 'unauthenticated' }, 401);
    memberId = resolved;
  }
  if (request.method === 'GET') return say(await eyes.about(memberId));
  if (request.method !== 'POST') return say({ error: 'method not allowed' }, 405);
  const asked = await request.json().catch(() => null) as { do?: unknown; sdp?: unknown; id?: unknown; korean?: unknown; names?: unknown; limit?: unknown; key?: unknown } | null;
  const id = typeof asked?.id === 'string' ? asked.id : '';
  switch (asked?.do) {
    case 'check-key': {
      if (asked.key !== undefined && typeof asked.key !== 'string') return say({ result: 'unknown' }, 400);
      try {
        const key = typeof asked.key === 'string' ? asked.key : await storedKey();
        return say({ result: await checkKey(key, (policy as unknown as LiveEyesPolicy).model) });
      } catch { return say({ result: 'unknown' }); }
    }
    case 'start':
      if (typeof asked.sdp !== 'string' || !asked.sdp.startsWith('v=0') || asked.sdp.length > OFFER_MOST) return say({ error: 'no offer' }, 400);
      const answer = await eyes.start(asked.sdp, asked.korean === true, asked.names, memberId);
      if (!answer.ok) {
        const home = liveEyesKeyPlan((policy as unknown as LiveEyesPolicy).keys).home;
        if (answer.why === 'guest-unavailable' || answer.why === 'guest-unknown') return say(answer);
        return say({ ...answer, message: answer.why === 'no-key' ? missingLiveEyesKeyMessage(home) : cleanLiveEyesError(answer.why) });
      }
      return say(answer);
    case 'set-limit':
      if (typeof asked.limit !== 'number' || !Number.isFinite(asked.limit) || asked.limit < 0) return say({ error: 'invalid limit' }, 400);
      eyes.setLimit(asked.limit);
      return say({ limit: asked.limit });
    case 'beat': return say(eyes.beat(id));
    case 'working': eyes.working(id); return say(eyes.beat(id));
    case 'stop': {
      const active = eyes.beat(id).on;
      const result = eyes.stop(id);
      if (active && allowHand()) await stopHand();
      return say(result);
    }
    // A spoken stop is also a hand action. Only a still-authorized owner talk may request it.
    case 'hand': return allowHand() && eyes.beat(id).on ? say(await stopHand()) : say({ stopped: false, unsure: true });
    default: return say({ error: 'not known' }, 400);
  }
}
