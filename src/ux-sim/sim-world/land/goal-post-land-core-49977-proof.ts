import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { createResearchSubagent, runResearchFanout, type ResearchSubagentDeps } from '../../../auto-research/research-fanout.js';
import { _resetWebFetchCache } from '../../../skills/tools/webfetch.js';
import { _resetBrowserRuntimeDepsForTest, setBrowserRuntimeDeps } from '../../../tool-runtime/browser-runtime.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const page = 'https://browser-only.example.test/article';
const missing = 'https://browser-only.example.test/missing';
const search = 'https://search.example.test/report';
const check = (condition: unknown, message: string) => { if (!condition) throw new Error(message); };

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-POST-LAND-CORE-49977-PROOF',
  title: 'Browser research citations and fetch-first through the real entry',
  async run(ctx) {
    const fixture = join(ctx.universeRoot, 'synthetic-research-page.html');
    writeFileSync(fixture, '<title>Synthetic article</title><p>Research evidence.</p>');
    let browserAcquisitions = 0;
    let fetches = 0;
    _resetWebFetchCache();
    setBrowserRuntimeDeps({
      getClient: async () => { browserAcquisitions++; return null; },
      fetchImpl: (async (url: string) => {
        fetches++;
        if (url === missing) return new Response('Not found', { status: 404 });
        if (url !== page) throw new Error('Unexpected network URL');
        return new Response(readFileSync(fixture, 'utf8'), { headers: { 'content-type': 'text/html' } });
      }) as typeof fetch,
    });
    try {
      const makeWorker = (mode: 'browser' | 'missing' | 'search') => createResearchSubagent({
        buildReadOnlySearchCatalog: () => ({ specs: [], dispatch: async () => { throw new Error('Unexpected local tool'); } }),
        buildOmniSearchTool: () => ({ name: 'OmniSearch', description: 'Synthetic search', parameters: {} }),
        dispatchResearchOmniSearch: async (_args, options) => {
          if (mode !== 'search') throw new Error('Browser-only page must not come from OmniSearch');
          options?.onSource?.({ url: search, title: 'Report', snippet: 'Synthetic search result', engine: 'synthetic' });
          return {
            output: '[Report](https://search.example.test/report)',
            metadata: { perEngine: { synthetic: { hits: 1, durationMs: 0 } }, totalHits: 1, merge: 'interleave' },
          };
        },
        dispatchAgent: (async (_args, opts) => {
          const tools = opts!.hostTools!.map(tool => tool.name);
          check(tools.includes('BrowserRead'), 'L0 policy/catalog lacks BrowserRead');
          const url = mode === 'missing' ? missing : page;
          if (mode === 'search') {
            await opts!.dispatchTool!('OmniSearch', { query: 'synthetic' });
          } else {
            const reply = await opts!.dispatchTool!('BrowserRead', { url }) as { ok?: boolean; transport?: string };
            if (mode === 'browser') check(reply.ok === true && reply.transport === 'fetch', 'BrowserRead was not a successful fetch-first read');
            else check(reply.ok === false, 'Failed read was reported as successful');
          }
          return { output: mode === 'search' ? 'Search claim [Report](https://search.example.test/report).' : `Browser claim [Article](${url}).`, agent: 'research', cid: 'synthetic', taskId: 'synthetic' };
        }) as ResearchSubagentDeps['dispatchAgent'],
      });
      const angle = { id: 'primary-data' as const, label: 'Primary', instruction: 'Read evidence' };
      const worker = await makeWorker('browser')(angle, 'Synthetic research');
      check(worker.verified === true, 'Browser-only citation did not verify');
      check(worker.sources?.length === 1 && worker.sources[0]?.url === 'https://browser-only.example.test/article', 'Browser-only source was not recorded');
      const fanout = await runResearchFanout('Synthetic research', makeWorker('browser'));
      check(fanout.angles.length === 3 && fanout.angles.every(result => result.status === 'complete'), 'Browser-only research did not complete');
      check(fetches > 0 && browserAcquisitions === 0, 'Fetch-first read acquired the browser');
      const normal = await makeWorker('search')(angle, 'Synthetic research');
      check(normal.verified === true && normal.sources?.[0]?.url === 'https://search.example.test/report', 'OmniSearch citation regressed');
      const failed = await makeWorker('missing')(angle, 'Synthetic research');
      check(failed.verified === false && failed.sources?.length === 0, 'Failed read became a verified source');
      ctx.recorder.event('research.browser-citation', { verified: worker.verified, completed: fanout.angles.length, fetchFirst: true, failedReadVerified: failed.verified });
      return { ok: true };
    } catch (error) {
      return simWorldFailure(String(error));
    } finally {
      _resetWebFetchCache();
      _resetBrowserRuntimeDepsForTest();
    }
  },
}];
