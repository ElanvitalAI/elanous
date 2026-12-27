import { expect, test } from 'bun:test';
import { createResearchSubagent, runResearchFanout, type ResearchSubagentDeps } from './research-fanout.js';
import { _resetWebFetchCache } from '../skills/tools/webfetch.js';
import { _resetBrowserRuntimeDepsForTest, setBrowserRuntimeDeps } from '../tool-runtime/browser-runtime.js';

type Args = Record<string, unknown>;

test('fan-out child gets the read-only search extras next to OmniSearch, and they dispatch locally', async () => {
  let seenOpts: { hostTools?: { name: string }[]; resolveAgentDef?: () => { tools?: string[]; permissionMode?: string }; dispatchTool?: (n: string, a: Args) => Promise<unknown> } = {};
  const localCalls: string[] = [];
  const worker = createResearchSubagent({
    dispatchAgent: (async (_args: Args, opts: typeof seenOpts) => {
      seenOpts = opts;
      await opts.dispatchTool!('DocsSearch', { query: 'q' });
      return { output: 'done', agent: 'general-purpose', cid: 'c', taskId: 't' };
    }) as unknown as ResearchSubagentDeps['dispatchAgent'],
    buildOmniSearchTool: (() => ({ name: 'OmniSearch', description: 'x', parameters: {} })) as unknown as ResearchSubagentDeps['buildOmniSearchTool'],
    dispatchResearchOmniSearch: (async () => ({ output: 'ok' })) as unknown as ResearchSubagentDeps['dispatchResearchOmniSearch'],
    buildReadOnlySearchCatalog: () => ({
      specs: ['Glob', 'Grep', 'Read', 'ListDir', 'DirectiveSearch', 'DocsSearch'].map((name) => ({ name, description: name, parameters: {} })),
      dispatch: async (name: string) => { localCalls.push(name); return 'local'; },
    }),
  });
  await worker({ id: 'a1', label: 'Angle', instruction: 'look' } as never, 'question', new AbortController().signal);
  expect(seenOpts.hostTools!.map((t) => t.name)).toEqual(['OmniSearch', 'Glob', 'Grep', 'Read', 'ListDir', 'DirectiveSearch', 'DocsSearch', 'BrowserRead', 'desktop_browser_steps', 'desktop_browser_open', 'desktop_browser_state', 'desktop_browser_snapshot']);
  const def = seenOpts.resolveAgentDef!();
  expect(def.tools).toEqual(['OmniSearch', 'Glob', 'Grep', 'Read', 'ListDir', 'DirectiveSearch', 'DocsSearch', 'BrowserRead', 'desktop_browser_steps', 'desktop_browser_open', 'desktop_browser_state', 'desktop_browser_snapshot']);
  expect(def.permissionMode).toBe('read-only');
  expect(localCalls).toEqual(['DocsSearch']);
  await expect(seenOpts.dispatchTool!('Bash', {})).rejects.toThrow('research agent tool is not permitted: Bash');
});

test('createResearchSubagent registers successful BrowserRead and browser door URLs in searchSources, ignores failures, and passes fanout verification', async () => {
  const fetchUrl = 'https://browser-only.example.test/article';
  const failedFetchUrl = 'https://browser-only.example.test/missing';
  const doorUrl = 'https://browser-only.example.test/snapshot';
  const failedDoorUrl = 'https://browser-only.example.test/door-error';
  const navigationOnlyUrl = 'https://browser-only.example.test/not-read';
  const listReadUrl = 'https://browser-only.example.test/read-in-a-list';
  _resetWebFetchCache();
  setBrowserRuntimeDeps({
    getClient: async () => null,
    fetchImpl: (async (url: string) => {
      if (url === failedFetchUrl) return new Response('Not found', { status: 404 });
      return new Response('<title>Fetched Title</title><p>Body text</p>', { headers: { 'content-type': 'text/html' } });
    }) as typeof fetch,
  });
  try {
    const makeDeps = (citeFailed: boolean): ResearchSubagentDeps => ({
      buildReadOnlySearchCatalog: () => ({ specs: [], dispatch: async () => '' }),
      buildOmniSearchTool: (() => ({ name: 'OmniSearch', description: 'x', parameters: {} })) as unknown as ResearchSubagentDeps['buildOmniSearchTool'],
      dispatchResearchOmniSearch: (async () => { throw new Error('OmniSearch should not be required'); }) as unknown as ResearchSubagentDeps['dispatchResearchOmniSearch'],
      browserDoor: {
        facts: () => ({
          hosts: [{ host: 'browser-test-host', roles: [], tags: ['role:browser'], health: 'healthy', registryHealth: 'ready', hq: false, paid: false, paidApproved: false, priority: 0, ncpu: null, note: null, source: 'ledger' }],
          warmPoolQuotas: {},
          accounts: [],
          accountNames: {},
          review: { primary: 'codex', fallback: null, fallbackAfterFailures: 1, fallbackMaxUsedPercent: 100, forbidden: [], also: [], fallbackWhenPrimaryUnavailable: false },
          llm: { routes: {}, uses: {}, alarmTo: 'OP' },
          caps: { accountCap: 0.85, fuelLow: 0.7, grokWeeklyExhaustedPercent: 95, claudeSwitchPercent: 80, codexDefaultCapPercent: 85 },
          expiries: {},
          retryHosts: [],
          creditAccounts: {},
          resolvedAt: '2026-01-01T00:00:00.000Z',
          sources: ['ledger'],
          warnings: [],
        }),
        remote: async (_host, verb, input) => {
          if (verb === 'open' && input?.url === failedDoorUrl) return { ok: false, url: failedDoorUrl, code: 'door-error' };
          // The list read one page and then moved on to another one, where it stopped.
          if (verb === 'steps') return { ok: false, code: 'steps-stopped', stoppedAt: 2, state: { url: navigationOnlyUrl }, results: [
            { index: 0, verb: 'read', result: { ok: true, url: listReadUrl, title: 'Read in a list', values: { fact: 'one' } } },
            { index: 1, verb: 'open', result: { ok: true, url: navigationOnlyUrl } },
            { index: 2, verb: 'read', result: { ok: false, code: 'not-found', url: navigationOnlyUrl } }] };
          if (verb === 'open' || verb === 'state') return { ok: true, url: navigationOnlyUrl, title: 'Not read' };
          return { ok: true, url: doorUrl, title: 'Door Page', snapshot: 'Door snapshot' };
        },
      },
      dispatchAgent: (async (_args: Args, opts: { dispatchTool?: (n: string, a: Args) => Promise<unknown> }) => {
        await opts.dispatchTool!('BrowserRead', { url: fetchUrl });
        await opts.dispatchTool!('BrowserRead', { url: failedFetchUrl });
        await opts.dispatchTool!('desktop_browser_open', { url: failedDoorUrl });
        await opts.dispatchTool!('desktop_browser_open', { url: navigationOnlyUrl });
        await opts.dispatchTool!('desktop_browser_state', {});
        await opts.dispatchTool!('desktop_browser_snapshot', {});
        await opts.dispatchTool!('desktop_browser_steps', { steps: [{ verb: 'read', args: { selectors: { fact: '#fact' } } }, { verb: 'open', args: { url: navigationOnlyUrl } }, { verb: 'read', args: { selectors: { fact: '#fact' } } }] });
        const output = citeFailed
          ? `Claim from [Failed](${failedFetchUrl}).`
          : `Claim 1 from [Fetched](${fetchUrl}).\nClaim 2 from [Door](${doorUrl}).`;
        return { output, agent: 'general-purpose', cid: 'c', taskId: 't' };
      }) as unknown as ResearchSubagentDeps['dispatchAgent'],
    });

    const workerRes = await createResearchSubagent(makeDeps(false))(
      { id: 'primary-data', label: 'Primary', instruction: 'check' },
      'question',
      new AbortController().signal,
    );
    expect(workerRes.verified).toBe(true);
    expect(workerRes.sources?.map((s) => s.url)).toEqual([fetchUrl, doorUrl, listReadUrl]);

    const fanout = await runResearchFanout('question', createResearchSubagent(makeDeps(false)));
    expect(fanout.angles.filter((a) => a.status === 'complete')).toHaveLength(3);
    expect(fanout.angles.reduce((n, a) => n + a.sources.length, 0)).toBe(9);

    const badRes = await createResearchSubagent(makeDeps(true))(
      { id: 'primary-data', label: 'Primary', instruction: 'check' },
      'question',
      new AbortController().signal,
    );
    expect(badRes.verified).toBe(false);
    expect(badRes.sources?.map((s) => s.url)).toEqual([fetchUrl, doorUrl, listReadUrl]);
  } finally {
    _resetWebFetchCache();
    _resetBrowserRuntimeDepsForTest();
  }
});
