import { isDeepStrictEqual } from 'node:util';
import { runCodeNode } from '../../../graph-kinds/code-node.js';
import type { SimWorldScenario } from '../types.js';

const source = (path: string) => JSON.stringify(new URL(path, import.meta.url).pathname);
const cases = [
  { id: 'GOAL-BROWSER-SDK-TS-CLIENT-PROOF', event: 'state', expected: { ok: true, open: true, calls: ['state'], inputs: [{}] } },
  { id: 'BROWSER-SDK-TS-CLIENT-INVALID-INPUT', event: 'invalid', expected: { ok: false, code: 'bad-request', calls: [], inputs: [] } },
  { id: 'BROWSER-SDK-TS-CLIENT-HOST-LOSS', event: 'host-loss', expected: { ok: false, code: 'desktop-not-running', calls: ['state'], inputs: [{}] } },
] as const;

// Synthetic discovery and HTTP failure at the existing bridge seam, inside a real graph code child.
// No new process implementation: setsid/double-fork/sync-busy/reaper/windows/inherited-fd are n/a.
export const simWorldScenarios: readonly SimWorldScenario[] = cases.map(row => ({
  id: row.id,
  title: `Browser SDK graph code node: ${row.event}`,
  async run(ctx) {
    const result = await runCodeNode({
      language: 'js', input: { event: row.event, home: ctx.universeRoot },
      outputSchema: ['ok', 'calls', 'inputs'],
      code: `
        import { createBrowser } from ${source('../../../../packages/elanous-browser/index.ts')};
        import { localBrowserTransport } from ${source('../../../browser-sdk/local.ts')};
        import { setDesktopBrowserDeps } from ${source('../../../tool-runtime/desktop-browser-runtimes.ts')};
        import policy from ${source('../../../../graphs/policies/desktop-browser-policy.js')};
        const input = JSON.parse(await Bun.stdin.text());
        const calls = [], inputs = [];
        setDesktopBrowserDeps({
          home: () => input.home, paneId: () => undefined,
          readDir: () => [policy.agent.bridge_file],
          readText: () => JSON.stringify({port: 1, token: 'synthetic-bridge'}),
          fetchImpl: async (url, init) => {
            calls.push(new URL(url).pathname.split('/').pop());
            inputs.push(JSON.parse(init.body));
            if (input.event === 'host-loss') throw new Error('Synthetic host loss');
            return Response.json({ok: true, open: true});
          },
        });
        const browser = createBrowser(localBrowserTransport());
        const reply = input.event === 'invalid' ? await browser.click({}) : await browser.state();
        console.log(JSON.stringify({ok: reply.ok, ...(reply.code ? {code: reply.code} : {}),
          ...(reply.open !== undefined ? {open: reply.open} : {}), calls, inputs}));
      `,
    });
    ctx.recorder.event('browser-sdk.code-node', { event: row.event, result });
    return result.ok && isDeepStrictEqual(result.output, row.expected)
      ? { ok: true } : { ok: false, reason: 'SDK graph result differs', diff: JSON.stringify(result) };
  },
}));
