// Is the internet away? Asked only after a model gave no answer, and then until it is back, so that a screen can say both. A computer that works asks nothing.
import { debug } from '../debug/log.js';

/** Two addresses Elanous uses anyway: its own site and the place its updates come from. Any reply counts, also a refusal; both silent is «away». */
const PLACES = ['https://elanous.ai', 'https://registry.npmjs.org'];
const REPLY_MS = 3_000, AGAIN_MS = 5_000; // not-policy: a reply takes well under a second; a person waits in front of a screen

const reach = (): Promise<boolean> => Promise.any(PLACES.map((place) => fetch(place, { method: 'HEAD', redirect: 'manual', signal: AbortSignal.timeout(REPLY_MS) }))).then(() => true, () => false);

export function createInternet(o: { readonly reach?: () => Promise<boolean>; readonly againMs?: number } = {}) {
  const ask = o.reach ?? reach; let away = false, asking: Promise<boolean> | undefined;
  const look = (): Promise<boolean> => asking ??= ask().then(here => !here).finally(() => { asking = undefined; });
  const again = (): void => {
    const t = setTimeout(() => void ask().then((here) => { if (!here) return again(); away = false; debug.log('exec-requests', 'internet-back'); }), o.againMs ?? AGAIN_MS); // wait-reason: nothing tells this process that the internet is back
    t.unref?.();
  };
  return {
    away: (): boolean => away,
    /** Looks now. Several who ask at once share one look. */
    look,
    isAway: (): Promise<boolean> => away ? Promise.resolve(true) : look().then((missing) => { if (missing && !away) { away = true; debug.log('exec-requests', 'internet-away'); again(); } return missing; }),
  };
}
export const internet = createInternet();
