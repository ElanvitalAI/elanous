// PHONE-YES-IS-SIGNED — the page's half in the phone app. The page only carries: the app shows the words of the computer itself, asks for the finger and
// signs; the page takes the signature back. Whatever a page does to the words on the way, the computer finds a signature that fits no question.
export interface FingerAsk { readonly number: string; readonly answer: string; readonly until: string; readonly [more: string]: unknown }
export interface FingerProof { readonly number: string; readonly signature: string }
type Phone = { webkit?: { messageHandlers?: { elanousPhone?: { postMessage(wish: { act: 'finger'; ask: FingerAsk }): void } } }; elanousFinger?: (number: string, signature: string | null) => void };
const phone = (): Phone => window as unknown as Phone;

/** The app around this page marks it only when this phone holds its owner's finger key for this computer. */
export const phoneSigns = (): boolean => typeof window !== 'undefined' && typeof document !== 'undefined'
  && document.documentElement?.hasAttribute?.('data-phone-finger') === true && !!phone().webkit?.messageHandlers?.elanousPhone;
export const inPhoneApp = (): boolean => typeof document !== 'undefined' && document.documentElement?.hasAttribute?.('data-phone-app') === true;

export function fingerAsk(value: unknown): FingerAsk | undefined {
  const ask = value as Partial<FingerAsk> | null | undefined;
  return ask && typeof ask === 'object' && typeof ask.number === 'string' && ask.number && typeof ask.answer === 'string' && typeof ask.until === 'string' ? ask as FingerAsk : undefined;
}
/** A number that is about to run out is not worth a finger: the computer gives a new one. */
export const stillGood = (ask: FingerAsk): boolean => !(Date.parse(ask.until) < Date.now() + 15_000);

const waiting = new Map<string, (proof: FingerProof | null) => void>();
/** null: the person stopped, or there is no such app here. */
export function signOnPhone(ask: FingerAsk): Promise<FingerProof | null> {
  if (!phoneSigns()) return Promise.resolve(null);
  phone().elanousFinger = (number, signature) => {
    const done = waiting.get(number);
    waiting.delete(number);
    done?.(typeof signature === 'string' && signature ? { number, signature } : null);
  };
  return new Promise((resolve) => {
    waiting.set(ask.number, resolve);
    try { phone().webkit!.messageHandlers!.elanousPhone!.postMessage({ act: 'finger', ask }); } catch { waiting.delete(ask.number); resolve(null); }
  });
}

const refused = (error: string): Response => Response.json({ error }, { status: 403 });
/** The same for every answer that goes over HTTP: when the computer asks for the finger, the app signs and the same answer goes once more, signed. Without an app
 *  that can sign the refusal stays as it came. */
export async function withFinger(first: Response, init: RequestInit | undefined, send: (init: RequestInit) => Promise<Response>): Promise<Response> {
  if ((first.status !== 403 && first.status !== 422) || typeof init?.body !== 'string' || !phoneSigns()) return first;
  const ask = fingerAsk((await first.clone().json().catch(() => null) as { ask?: unknown } | null)?.ask);
  if (!ask) return first;
  const finger = await signOnPhone(ask);
  if (!finger) return refused('finger-needed-stopped');
  const { signal: _tooOld, ...same } = init; // the time to answer does not run while the person looks for the finger
  const second = await send({ ...same, body: JSON.stringify({ ...JSON.parse(init.body) as object, finger }) });
  return (second.status === 403 || second.status === 422) && fingerAsk((await second.clone().json().catch(() => null) as { ask?: unknown } | null)?.ask) ? refused('finger-needed-again') : second;
}
