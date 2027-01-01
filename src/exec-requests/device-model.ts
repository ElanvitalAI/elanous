import { INTERNET_AWAY } from './ask-model.js';
import { internet } from './internet.js';

/** A device's model and the shared look start together. A reachable place never delays the model. */
export function deviceModel<T extends unknown[]>(from: string | undefined, model: (...args: T) => Promise<string>, isAway: () => Promise<boolean> = () => internet.look()): (...args: T) => Promise<string> {
  if (from !== 'device') return model;
  let look: Promise<boolean> | undefined;
  return (...args) => {
    let active = true;
    const callback = args[2];
    if (typeof callback === 'function') args[2] = ((...chunks: unknown[]) => { if (active) callback(...chunks); }) as T[number];
    const answer = model(...args);
    const offline = (look ??= isAway()).then((away) => { if (away) throw new Error(INTERNET_AWAY); return new Promise<never>(() => {}); });
    return Promise.race([answer, offline]).finally(() => { active = false; });
  };
}
