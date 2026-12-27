import policy from '../../graphs/policies/browser-l0-research.yaml';
import { executeBrowserDoor, type BrowserDoorDeps } from '../cli/browser-door.js';
import { browserReadRuntime, type BrowserReadArgs, type BrowserReadResult } from '../tool-runtime/browser-runtime.js';
import { DESKTOP_BROWSER_RUNTIMES } from '../tool-runtime/desktop-browser-runtimes.js';
import { pageResult } from '../browser-shared/page-trust.js';
import { debug } from '../debug/log.js';
import type { SearchToolkitExtras } from './search-toolkit.js';

/** L0 capability is created by the research worker, never by page/tool arguments.
 * Observe: verb/result receipt, without page text. Judge: fail-closed read allowlist.
 * Repair: a refused action needs a separately authorized workflow; no automatic handoff.
 */
export function buildL0BrowserResearchCatalog(deps: BrowserDoorDeps = {}): SearchToolkitExtras {
  const configured = (policy as { verbs?: unknown }).verbs;
  const configuredVerbs = new Set(Array.isArray(configured) ? configured.filter((v): v is string => typeof v === 'string') : []);
  const doorReads = new Set([...configuredVerbs].filter(v => ['open', 'state', 'snapshot', 'steps'].includes(v)));
  const specs = [
    ...(configuredVerbs.has('read') ? [browserReadRuntime.spec] : []),
    ...DESKTOP_BROWSER_RUNTIMES
      .filter(rt => doorReads.has(rt.id.slice('desktop_browser_'.length))).map(rt => rt.spec),
  ];
  const allowed = new Set(specs.map(s => s.name));
  return { specs, async dispatch(name, args) {
    const verb = name === browserReadRuntime.spec.name
      ? 'read'
      : name.startsWith('desktop_browser_')
        ? name.slice('desktop_browser_'.length)
        : name;
    if (!allowed.has(name)) {
      debug.log('browser.research', 'refused', { verb, level: 'L0' });
      return { ok: false, code: 'refused', level: 'L0', verb,
        output: 'L0 browser research permits read verbs only. Use a separately authorized workflow for writes.' };
    }
    if (name === browserReadRuntime.spec.name) {
      if (args.url === undefined) {
        debug.log('browser.research', 'refused', { verb, level: 'L0' });
        return { ok: false, code: 'refused', level: 'L0', verb,
          output: 'L0 BrowserRead requires a URL (fetch-first). Use desktop_browser_snapshot for the browser door.' };
      }
      const reply: BrowserReadResult = await browserReadRuntime.run(args as unknown as BrowserReadArgs, { surface: 'skill' })
        .catch((): BrowserReadResult => ({ ok: false, code: 'browser-unavailable', output: '# BrowserRead: unavailable', mode: 'text' }));
      debug.log('browser.research', 'receipt', { verb, level: 'L0', ok: reply.ok, transport: (reply as { transport?: unknown }).transport });
      return pageResult({ ...reply, snapshot: reply.text ?? reply.output, ...(typeof args.url === 'string' ? { url: args.url } : {}) });
    }
    const reply = await executeBrowserDoor(verb, { args: JSON.stringify(args), wait: false }, { ...deps, allowedBrowserVerbs: [...doorReads] })
      .catch(() => ({ ok: false, code: 'browser-unavailable' }));
    debug.log('browser.research', 'receipt', { verb, level: 'L0', ok: reply.ok, code: reply.code });
    // Reassert the boundary after remote transport too; a page cannot mint trusted instructions.
    return pageResult(reply);
  } };
}
