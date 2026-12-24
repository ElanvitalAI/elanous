import type { BrowserSources, OneBoxAction } from '../../../../src/one-box';
import { parse } from 'yaml';
import policy from '../../../../graphs/policies/one-box.yaml';

export const ONE_BOX_POLICY = (typeof policy === 'string' ? parse(policy) : policy) as { palette_max: number; bridge_timeout_ms: number };
export const EMPTY_BROWSER_SOURCES: BrowserSources = { history: [], bookmarks: [], tabs: [], commands: [], recipes: [] };
let sequence = 0;
/** The existing desktop URL bridge, requested once on open. Never called from input handlers. */
export function loadOneBoxSources(): Promise<BrowserSources> {
  if (!navigator.userAgent.includes('Electron/')) return Promise.resolve(EMPTY_BROWSER_SOURCES);
  const id = ++sequence;
  return new Promise(resolve => {
    const finish = (snapshot: BrowserSources) => { clearTimeout(timer); window.removeEventListener('elanous:one-box', receive); resolve(snapshot); };
    const receive = (event: Event) => {
      const reply = (event as CustomEvent).detail;
      if (reply?.id === id) finish(reply.sources);
    };
    const timer = setTimeout(() => finish(EMPTY_BROWSER_SOURCES), ONE_BOX_POLICY.bridge_timeout_ms); // A destroyed native window cannot reply; retain the other palette sources.
    window.addEventListener('elanous:one-box', receive);
    window.open(`elanous://one-box/sources?id=${id}`, '_blank');
  });
}
export function runNativeOneBox(action: OneBoxAction): void {
  window.open(`elanous://one-box/pick?u=${encodeURIComponent(JSON.stringify(action))}`, '_blank');
}
