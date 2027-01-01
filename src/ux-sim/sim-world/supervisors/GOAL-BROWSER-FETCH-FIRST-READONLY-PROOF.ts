// Synthetic HTTP responses at the real tool entry; CDP acquisition counts browser opens.
// Process lifecycle edges (setsid, double-fork, sync-busy, reaper, Windows, inherited-fd):
// n/a: URL reads invoke no process or browser lifecycle API.
import { browserReadRuntime, browserNavigateRuntime, setBrowserRuntimeDeps, _resetBrowserRuntimeDepsForTest } from '../../../tool-runtime/browser-runtime.js';
import { _resetWebFetchCache } from '../../../skills/tools/webfetch.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-BROWSER-FETCH-FIRST-READONLY-PROOF',
  title: 'URL reading fetches content with zero browser opens, including failures',
  async run(ctx) {
    const failures: string[] = [];
    const check = (name: string, pass: boolean) => {
      ctx.recorder.event('browser-fetch.check', { name, pass });
      if (!pass) failures.push(name);
    };
    let opens = 0;
    const requests: string[] = [];
    const observations: Record<string, unknown>[] = [];
    _resetWebFetchCache();
    setBrowserRuntimeDeps({
      getClient: async () => { opens++; return null; },
      observe: (_event, data) => { observations.push(data); },
      fetchImpl: (async (url: string) => {
        requests.push(url);
        if (url.endsWith('/offline')) throw new Error('Synthetic network failure');
        if (url.endsWith('/private')) return new Response('Login required', { status: 403 });
        return new Response('<h1>Release notes</h1><p>Read without Chrome.</p><script>untrusted()</script>', {
          headers: { 'content-type': 'text/html' },
        });
      }) as typeof fetch,
    });
    const context = { surface: 'mcp' as const, runId: 'fetch-proof' };
    const url = 'https://read-task.invalid/notes';
    try {
      check('URL is exposed to tool callers', !!(browserReadRuntime.spec.parameters.properties as Record<string, unknown>)?.url);
      const read = await browserReadRuntime.run({ url }, context);
      check('real fetch conversion returns content', read.text === '# Release notes\n\nRead without Chrome.' && read.ok === true);
      check('read task opens no browser', opens === 0 && requests.length === 1);
      const capped = await browserReadRuntime.run({ url, maxChars: 9 }, context);
      check('output limit and fetch cache survive routing', capped.text === '# Release' && capped.truncated === true && requests.length === 1);
      for (const suffix of ['/private', '/offline']) {
        const failed = await browserReadRuntime.run({ url: new URL(suffix, url).href }, context);
        check(`failure ${suffix} does not escalate`, failed.ok === false && failed.output.includes('No browser was opened.') && opens === 0);
      }
      const before = requests.length;
      for (const args of [{ url: 'file:///synthetic' }, { url: '' }, { url, selector: 'h1' }, { url, mode: 'screenshot' as const }, { url, mode: 'html' as const }]) {
        const result = await browserReadRuntime.run(args, context);
        check('unsupported URL read is explicit and has no side effects', result.ok === false && opens === 0 && requests.length === before);
      }
      check('fetch outcome is attributed to parent run', observations.some(row => row.transport === 'fetch' && row.ok === true && row.runId === context.runId));
      check('fetch failures are observable', observations.some(row => row.transport === 'fetch' && row.ok === false));
      await browserReadRuntime.run({ mode: 'screenshot' }, context);
      check('explicit current-page inspection retains CDP', opens === 1);
      const denied = await browserNavigateRuntime.run({ url, waitForLoad: false }, context);
      check('failed read requires approval before navigation', denied.output.includes('not approved') && opens === 1);
      await browserNavigateRuntime.run({ url: 'https://other-task.invalid/notes', waitForLoad: false }, context);
      check('explicit navigation retains CDP', opens === 2);
    } finally {
      _resetWebFetchCache();
      _resetBrowserRuntimeDepsForTest();
    }
    return failures.length ? { ok: false, diff: failures.join('\n') } : { ok: true };
  },
}];
