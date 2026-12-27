import type { CdpClient } from '../../../browser-cdp/client.js';
import { browserReadRuntime, browserNavigateRuntime, setBrowserRuntimeDeps, _resetBrowserRuntimeDepsForTest } from '../../../tool-runtime/browser-runtime.js';
import { _resetWebFetchCache } from '../../../skills/tools/webfetch.js';
import type { ToolRuntimeContext } from '../../../tool-runtime/types.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'COREFIX-51614',
  title: 'A failed read does not affect a later unnamed execution',
  async run(ctx) {
    let opens = 0;
    let prompts = 0;
    let answer = false;
    const failures: string[] = [];
    const check = (part: string, expected: unknown, observed: unknown) => {
      if (JSON.stringify(expected) !== JSON.stringify(observed)) failures.push(`${part}: expected ${JSON.stringify(expected)}, observed ${JSON.stringify(observed)}`);
    };
    const context = (): ToolRuntimeContext => ({ surface: 'chat', confirmChannels: [{ name: 'person', request: async () => { prompts++; return answer; }, cancel() {} }] });
    const first = context();
    const later = context();
    const url = 'https://example.invalid/corefix-51614';
    setBrowserRuntimeDeps({
      getClient: async () => ({ navigate: async () => { opens++; }, evaluate: async () => '' }) as unknown as CdpClient,
      fetchImpl: (async (input: string | URL | Request) => String(input).endsWith('/readable')
        ? new Response('readable text', { headers: { 'content-type': 'text/plain' } })
        : new Response('forbidden', { status: 403 })) as typeof fetch,
    });
    _resetWebFetchCache();
    try {
      const readable = await browserReadRuntime.run({ url: 'https://example.invalid/readable' }, first);
      check('C1 fetch read', { ok: true, text: 'readable text', opens: 0 }, { ok: readable.ok, text: readable.text, opens });
      const failed = await browserReadRuntime.run({ url }, first);
      check('E1 refused read', { ok: false, reason: true, opens: 0 }, { ok: failed.ok, reason: /403/.test(failed.output), opens });
      await browserNavigateRuntime.run({ url, waitForLoad: false }, first);
      check('E1 same execution', { prompts: 1, opens: 0 }, { prompts, opens });
      await browserNavigateRuntime.run({ url, waitForLoad: false }, later);
      check('C1 later execution', { prompts: 1, opens: 1 }, { prompts, opens });
      check('U1 runtime entry', { prompts: 1, opens: 1 }, { prompts, opens });
      const beforeApproval = { prompts, opens };
      answer = true;
      await browserNavigateRuntime.run({ url, waitForLoad: false }, first);
      check('E1 approved opening', { prompts: beforeApproval.prompts + 1, opens: beforeApproval.opens + 1 }, { prompts, opens });
      ctx.recorder.event('browser-corefix', { prompts, opens });
      return failures.length ? { ok: false, diff: failures.join('\u2028') } : { ok: true };
    } finally {
      _resetBrowserRuntimeDepsForTest();
      _resetWebFetchCache();
    }
  },
}];
