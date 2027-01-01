// The page of a design link asks its own address with its own cookie, never with a key of the app. At the outside door of a headquarters the session ends
// after a while: the door then answers which step is missing, and the page is locked (OutsideLock).
import type { DaemonClient } from '../daemon-client';

let missing = false, reached = true;
const heard = new Set<() => void>();
const say = (now: boolean): void => { if (missing !== now) { missing = now; for (const tell of heard) tell(); } };

/** A question that got no answer at all is asked again for a while: on a train the line breaks, and a page that then says «this link has ended» is wrong.
 *  Only reading is repeated; a change could arrive twice. */
async function asked(path: string, init: RequestInit): Promise<Response> {
  for (const wait of [300, 1000, 2000, 4000, 0]) { // not-policy: about seven seconds, then the page says it
    try { const response = await fetch(path, init); reached = true; return response; } catch (error) {
      if (init.signal?.aborted || (init.method ?? 'GET') !== 'GET' || !wait) { reached = init.signal?.aborted ? reached : false; throw error; }
      await new Promise((done) => setTimeout(done, wait)); // wait-reason: the line needs a moment to come back
    }
  }
  throw new Error('no answer');
}
/** False when the last question got no answer at all, in contrast to a refusal. */
export const lineStands = (): boolean => reached;

/** Does the door want the finger or the sign-in again? A link that ended answers with other words. */
async function wantsStep(response: Response): Promise<boolean> {
  if (response.status !== 401) return false;
  const body = await response.clone().json().catch(() => null) as { reason?: unknown } | null;
  return body?.reason === 'finger' || body?.reason === 'sign-in';
}
export const linkClient: Pick<DaemonClient, 'fetchResponse'> = {
  fetchResponse: async (path: string, init?: RequestInit): Promise<Response> => {
    const response = await asked(path, { ...init, credentials: 'same-origin' });
    if (await wantsStep(response)) say(true); else if (response.ok) say(false);
    return response;
  },
};
export const stepMissing = { get: (): boolean => missing, subscribe: (tell: () => void): (() => void) => { heard.add(tell); return () => { heard.delete(tell); }; } };
