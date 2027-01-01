import type { BrowserSources, OneBoxAction } from '../../../../src/one-box';
import { parse } from 'yaml';
import policy from '../../../../graphs/policies/one-box.yaml';

export const ONE_BOX_POLICY = (typeof policy === 'string' ? parse(policy) : policy) as { palette_max: number; bridge_timeout_ms: number; find_timeout_ms: number; find_max: number };
export const EMPTY_BROWSER_SOURCES: BrowserSources = { history: [], bookmarks: [], tabs: [], commands: [], recipes: [] };
let sequence = 0;
/** The existing desktop URL bridge, requested once on open. Never called from input handlers. */
export function loadOneBoxSources(): Promise<BrowserSources> {
  if (!navigator.userAgent.includes('Electron/')) return Promise.resolve(EMPTY_BROWSER_SOURCES);
  const id = ++sequence;
  return new Promise((resolve, reject) => {
    const cleanup = () => { clearTimeout(timer); window.removeEventListener('elanous:one-box', receive); };
    const finish = (snapshot: BrowserSources) => { cleanup(); resolve(snapshot); };
    const receive = (event: Event) => {
      const reply = (event as CustomEvent).detail;
      if (reply?.id === id) finish(reply.sources);
    };
    const timer = setTimeout(() => { cleanup(); reject(new Error('browser source timeout')); }, ONE_BOX_POLICY.bridge_timeout_ms); // A destroyed native window cannot reply; retain the other palette sources and name the missing one.
    window.addEventListener('elanous:one-box', receive);
    window.open(`elanous://one-box/sources?id=${id}`, '_blank');
  });
}
export function runNativeOneBox(action: OneBoxAction): void {
  window.open(`elanous://one-box/pick?u=${encodeURIComponent(JSON.stringify(action))}`, '_blank');
}
