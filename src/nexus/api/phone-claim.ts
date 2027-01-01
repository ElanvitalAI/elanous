// A phone that read the QR changes its one-time code for a key of its own (src/auth/phone-keys.ts). On an ordinary computer the
// code alone is the proof. On a headquarters only its Tailnet gate answers, and it asks for more: a granted login, a device the
// headquarters lists under `operator.phones`, and then the code. The key is bound to that device.
import { hostname } from 'node:os';
import hqLimits from '../../../graphs/policies/nexus-hq-operator.yaml';
import limits from '../../../graphs/policies/phone-keys.yaml';
import { addFingerKey, goodFingerKey } from '../../auth/finger-proof.js';
import { claimPhoneInvite, endsWithPhoneKey, matchPhoneKey, PHONE_KEY_PREFIX, type PhoneInfo } from '../../auth/phone-keys.js';
import { debug } from '../../debug/log.js';
import { noticeHappened } from '../../notices/notice-door.js';
import { askingDevice, HQ_OPERATOR_PORTS, hqOperatorPolicy, type HqOperatorPorts } from './hq-operator-session.js';
import { jsonResponse } from './json-response.js';
import { registerRequestDevice, requestDevice } from './request-device.js';
import { HQ_OPERATOR_SESSION_PATH, type TailnetAccessPolicy } from './tailnet-auth-contract.js';

export const PHONE_CLAIM_PATH = '/v1/phone/claim';

const answer = (body: unknown, status = 200): Response => { const said = jsonResponse(body, status); said.headers.set('cache-control', 'no-store'); return said; };

export async function handlePhoneClaim(req: Request, where: { device?: string; dir?: string } = {}): Promise<Response> {
  if (req.method !== 'POST') return answer({ error: 'method-not-allowed' }, 405);
  const text = await req.text().catch(() => '');
  const asked = ((): { code?: unknown; device?: unknown; finger?: unknown } | null => {
    try { return text.length <= limits.claim_max_characters ? JSON.parse(text) as { code?: unknown; device?: unknown; finger?: unknown } | null : null; } catch { return null; }
  })();
  if (typeof asked?.code !== 'string' && asked?.finger !== undefined) return handleFingerKey(req, asked.finger, where);
  if (typeof asked?.code !== 'string') return answer({ error: 'no-code' }, 400);
  try {
    // With the QR a phone brings the key of its owner's finger at once. One it cannot prove uses up nothing.
    const finger = asked.finger === undefined ? undefined : goodFingerKey(asked.finger);
    if (finger === null) return answer({ error: 'bad-key' }, 400);
    const made = claimPhoneInvite(asked.code, asked.device, { ...where, ...(finger ? { finger } : {}) });
    if (made?.phone.finger) tellFinger(made.phone);
    return made ? answer({ token: made.key, name: hostname().split('.')[0] ?? '' }) : answer({ error: 'code-over' }, 410);
  } catch { return answer({ error: 'unavailable' }, 503); }
}

/** Every other screen is told in one quiet line that this phone may now say yes with a finger. No phone rings. */
const tellFinger = (phone: PhoneInfo): void => noticeHappened({ key: `phone-finger-${phone.id}`, kind: 'phone_finger_added', place: 'settings', url: '/app/settings/', name: phone.name });

/** A phone that is joined already hands over the key of its owner's finger. */
function handleFingerKey(req: Request, finger: unknown, where: { device?: string; dir?: string }): Response {
  const phone = matchPhoneKey(req.headers.get('authorization')?.replace(/^Bearer /u, '').trim(), where);
  if (!phone) return answer({ error: 'unauthorized' }, 401);
  try {
    const done = addFingerKey(phone.id, finger, where);
    if (done === 'bad-key') return answer({ error: done }, 400);
    if (done === 'join-again') return answer({ error: done, message: '컴퓨터의 엘라누스에서 설정 → 휴대폰을 열고 QR을 다시 찍으면 이 휴대폰의 지문으로 허락할 수 있어요.' }, 409);
    tellFinger(phone);
    return answer({ ok: true });
  } catch { return answer({ error: 'unavailable' }, 503); }
}

// One question to the Tailnet per address and minute; the answer is about a device, not about a person's rights.
const known = new Map<string, { at: number; device: ReturnType<typeof askingDevice> }>();
/** The Tailnet program did not end in time, did not start, or did not reach its own service while that starts again: that says nothing about the phone. Any other end with a number is an answer. */
const silent = (error: unknown): boolean => { const { code, stderr } = (error ?? {}) as { code?: unknown; stderr?: unknown }; return typeof code !== 'number' || /^failed to connect to local tailscale/iu.test(String(stderr ?? '').trim()); };
/** `busy`: nobody could say which device it is. */
async function listedPhone(req: Request, access: TailnetAccessPolicy, ports: HqOperatorPorts): Promise<string | 'busy' | null> {
  let unanswered = false;
  const began = Date.now();
  const whois: HqOperatorPorts['whois'] = async (address) => { unanswered = false; try { return await ports.whois(address); } catch (error) { unanswered = silent(error); throw error; } };
  const login = req.headers.get('tailscale-user-login'), policy = hqOperatorPolicy(access), ip = req.headers.get('x-forwarded-for')?.trim() ?? '';
  const granted = !!login && access.routes.some((grant) => grant.path === HQ_OPERATOR_SESSION_PATH && grant.method === 'POST' && grant.logins.includes(login));
  if (!granted || !policy?.phones?.length) return null;
  const before = known.get(ip), fresh = before && ports === HQ_OPERATOR_PORTS && Date.now() - before.at < limits.device_known_ms;
  const looked = fresh ? before.device : askingDevice(req, whois);
  if (!fresh) { if (known.size > 500) known.clear(); known.set(ip, { at: Date.now(), device: looked }); } // not-policy: a small memory, emptied when it grows
  // An answer that did not come is not remembered, and asked for once more: a slow Tailnet must not look like an ended phone. After a whole wait without
  // an answer the phone hears «once more» at once: its own patience ends soon after.
  let device = await looked;
  if (!device) known.delete(ip);
  if (!device && !(unanswered && Date.now() - began >= hqLimits.device_lookup_ms)) { device = await askingDevice(req, whois); }
  if (!device && unanswered) return 'busy';
  return device && device.login === login && policy.phones.includes(device.id) ? device.id : null;
}

// In `error` too: that is the field the app on the phone shows as it is.
const ONCE_MORE = '컴퓨터가 잠깐 바빴어요. 한 번 더 눌러 주세요.';
/** Not a no: the phone keeps its key, and the same thing pressed again goes through. */
const onceMore = (): Response => {
  debug.log('nexus.phone', 'busy-at-gate', {}, { level: 'warn' });
  const said = answer({ error: ONCE_MORE, said: ONCE_MORE, message: ONCE_MORE }, 503);
  said.headers.set('retry-after', '2'); return said;
};

/** The gate of a headquarters: answers the claim itself, and tells the ordinary handler which listed phone asks. */
export async function phoneAtGate(req: Request, path: string, access: TailnetAccessPolicy, ports: HqOperatorPorts = HQ_OPERATOR_PORTS): Promise<Response | undefined> {
  if (path === PHONE_CLAIM_PATH) {
    const device = await listedPhone(req, access, ports);
    if (device === 'busy') return onceMore();
    if (device) return handlePhoneClaim(req, { device, ...(ports.tokenDir ? { dir: ports.tokenDir } : {}) });
    debug.log('nexus.phone', 'refused-at-gate', { reason: 'device-not-listed' });
    return answer({ error: 'device-not-approved' }, 403);
  }
  // A socket may bring its key in the first message, so there the device is always looked up.
  if (req.headers.get('upgrade') || req.headers.get('authorization')?.startsWith(`Bearer ${PHONE_KEY_PREFIX}`)) {
    const device = await listedPhone(req, access, ports);
    // A line without a key in its header may be another program of the owner: it is checked by its first message, as before.
    if (device === 'busy') return req.headers.get('authorization')?.startsWith(`Bearer ${PHONE_KEY_PREFIX}`) ? onceMore() : undefined;
    if (device) registerRequestDevice(req, device);
  }
  return undefined;
}

/** An answer that stays open (events) ends with the phone's key. */
export function endStreamWithPhoneKey(req: Request, response: Response): Response {
  const key = req.headers.get('authorization')?.slice('Bearer '.length).trim() ?? '';
  if (!key.startsWith(PHONE_KEY_PREFIX) || !response.body || !response.headers.get('content-type')?.startsWith('text/event-stream')) return response;
  const device = requestDevice(req), reader = response.body.getReader();
  let stop = (): void => {};
  const body = new ReadableStream<Uint8Array>({
    start(out) { stop = endsWithPhoneKey(key, () => { void reader.cancel(); try { out.close(); } catch { /* closed already */ } }, device ? { device } : {}); },
    async pull(out) {
      try {
        const next = await reader.read();
        if (next.done) { stop(); try { out.close(); } catch { /* closed already */ } } else out.enqueue(next.value);
      } catch (error) { stop(); out.error(error); }
    },
    cancel(reason) { stop(); return reader.cancel(reason); },
  });
  return new Response(body, { status: response.status, statusText: response.statusText, headers: response.headers });
}
