// The outside door lets a few requests through only with the finger for exactly this one (graphs/policies/hq-outside.yaml `yes`). This asks for it, in the
// place where the person pressed. The door checks everything; what is made here opens nothing by itself.
import { hqOutsideNow } from './hq-outside-rules';

/** The header that carries the yes. */
export const DOOR_YES = 'x-door-yes';
type Send = (path: string, init: RequestInit) => Promise<Response>;
type Keys = Pick<CredentialsContainer, 'get'>;

const from64 = (text: string): Uint8Array<ArrayBuffer> => Uint8Array.from(atob(text.replace(/-/gu, '+').replace(/_/gu, '/')), (one) => one.charCodeAt(0));
const to64 = (bytes: ArrayBuffer): string => btoa(String.fromCharCode(...new Uint8Array(bytes))).replace(/\+/gu, '-').replace(/\//gu, '_').replace(/=+$/u, '');

/** The same sum as the door makes (src/hq-door/forward.ts requestSum): this method, this address, this very body. */
export async function requestSum(method: string, path: string, body = ''): Promise<string> {
  const sum = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(`${method}\n${path}\n${body}`));
  return [...new Uint8Array(sum)].map((one) => one.toString(16).padStart(2, '0')).join('');
}

/** No finger was given (the person closed it, or the door did not take it): the request was not sent. */
export class NoFinger extends Error {}
interface Ask { readonly question: string; readonly host: string; readonly keys: readonly string[] }
/** The door keeps a question for a minute. */
const KEEPS_MS = 50_000; // not-policy: a little less than the door's own finger_ms
let ready: { readonly sum: string; readonly at: number; readonly ask: Promise<Ask> } | null = null;

const poster = (send: Send) => async (to: string, what: unknown): Promise<Record<string, unknown>> => {
  const answer = await (await send(to, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(what) })).json().catch(() => null) as Record<string, unknown> | null;
  if (answer?.ok !== true) throw new NoFinger(typeof answer?.reason === 'string' ? answer.reason : 'no-answer');
  return answer;
};
const sendIt: Send = (to, init) => fetch(to, init);
const asked = async (sum: string, send: Send): Promise<Ask> => await poster(send)('/door/ask', { what: sum }) as unknown as Ask;

async function signedBy({ question, host, keys: known }: Ask, keys?: Keys): Promise<Record<string, string>> {
  let by: PublicKeyCredential | null;
  try {
    by = await (keys ?? navigator.credentials).get({ publicKey: { challenge: from64(question), rpId: host, userVerification: 'required',
      allowCredentials: known.map((id) => ({ type: 'public-key' as const, id: from64(id) })) } }) as PublicKeyCredential | null;
  } catch (error) { throw new NoFinger(error instanceof Error ? error.name : 'refused'); }
  if (!by) throw new NoFinger('refused');
  const signed = by.response as AuthenticatorAssertionResponse;
  return { id: by.id, client: to64(signed.clientDataJSON), data: to64(signed.authenticatorData), signature: to64(signed.signature) };
}

/** Fetches the question before the press: a phone asks for the finger only right after one, and a slow line would use that moment up. */
export async function prepareFinger(method: string, path: string, body = '', send: Send = sendIt): Promise<void> {
  if (!hqOutsideNow()) return;
  const sum = await requestSum(method, path, body), ask = asked(sum, send);
  ready = { sum, at: Date.now(), ask };
  await ask.catch(() => { if (ready?.ask === ask) ready = null; });
}

/** The headers of one request that needs the finger; none at the headquarters itself. Throws `NoFinger` when none was given. */
export async function withFinger(method: string, path: string, body = '', send: Send = sendIt, keys?: Keys): Promise<Record<string, string>> {
  if (!hqOutsideNow()) return {};
  const sum = await requestSum(method, path, body);
  const ask = ready?.sum === sum && Date.now() - ready.at < KEEPS_MS ? ready.ask : asked(sum, send);
  ready = null; // one question, one answer
  const passkey = await signedBy(await ask, keys);
  const yes = await poster(send)('/door/yes', { passkey });
  return { [DOOR_YES]: String(yes.yes) };
}

/** The door's own question, for the whole page. */
export interface DoorAsk { readonly at: number; readonly question: Promise<Ask> }
export const fetchDoorAsk = (send: Send = sendIt): DoorAsk => ({ at: Date.now(), question: poster(send)('/door/ask', {}) as unknown as Promise<Ask> });
/** The finger that opens a locked session again. True when it is the device that had opened it before. */
export async function giveDoorFinger(ask: DoorAsk | null, send: Send = sendIt, keys?: Keys): Promise<boolean> {
  const fresh = ask && Date.now() - ask.at < KEEPS_MS ? ask : fetchDoorAsk(send);
  return (await poster(send)('/door/finger', { passkey: await signedBy(await fresh.question, keys) })).same === true;
}
