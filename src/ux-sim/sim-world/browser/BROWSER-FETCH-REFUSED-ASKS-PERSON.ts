import type { CdpClient } from '../../../browser-cdp/client.js';
import { _resetBrowserRuntimeDepsForTest, browserNavigateRuntime, browserReadRuntime, setBrowserRuntimeDeps } from '../../../tool-runtime/browser-runtime.js';
import type { ToolRuntimeContext } from '../../../tool-runtime/types.js';
import { _resetWebFetchCache } from '../../../skills/tools/webfetch.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'BROWSER-FETCH-REFUSED-ASKS-PERSON',
  title: 'A failed plain read needs a person before opening the address, until any unnamed caller reads that address successfully',
  async run(ctx) {
    let opens = 0;
    const opened = () => opens;
    let answer: boolean | null = null;
    let prompts = 0;
    let up = false;
    const url = (path: string) => `https://${['example', 'invalid'].join('.')}/${path}`;
    const context = (run: string | AbortSignal | undefined): ToolRuntimeContext => ({
      surface: 'chat', ...(typeof run === 'string' ? { runId: run } : run ? { signal: run } : {}),
      approver: async () => true,
      confirmChannels: [{ name: 'person', request: async () => { prompts++; return answer; }, cancel() {} }],
    });
    setBrowserRuntimeDeps({
      getClient: async () => ({ navigate: async () => { opens++; }, evaluate: async () => '' }) as unknown as CdpClient,
      fetchImpl: (async (input: string | URL | Request) => {
        const path = new URL(String(input)).pathname;
        if (path === '/offline' && !up) throw new Error('offline');
        if (path === '/refused') return new Response('', { status: 403 });
        if (path === '/picture') return new Response(new Uint8Array([137, 80, 78, 71, 0, 1, 2, 3]), { headers: { 'content-type': 'image/png' } });
        return new Response(path === '/empty' ? '<html><body> </body></html>' : 'readable', { headers: { 'content-type': 'text/html' } });
      }) as typeof fetch,
    });
    const fail = (message: string) => simWorldFailure(message, 'browser-read-approval');
    const read = (path: string, run: string | AbortSignal | undefined = 'one') => browserReadRuntime.run({ url: url(path) }, context(run));
    const open = (path: string, run: string | AbortSignal | undefined = 'one') => browserNavigateRuntime.run({ url: url(path), waitForLoad: false, approved: true } as any, context(run));
    try {
      for (const path of ['refused', 'offline', 'empty', 'picture']) {
        const result = await read(path);
        if (result.ok !== false || !result.output.includes('No browser was opened.') || !/403|offline|no readable text/i.test(result.output)) return fail(`${path}: expected failed read with reason; got ${JSON.stringify(result)}`);
        if (opened() !== 0) return fail(`${path}: expected zero browser opens; got ${opens}`);
        const denied = await open(path);
        if (!denied.output.includes('not approved') || opened() !== 0) return fail(`${path}: expected no opening without a person; got ${JSON.stringify(denied)}, opens ${opens}`);
      }
      answer = false;
      const denied = await open('refused');
      if (!denied.output.includes('not approved') || opened() !== 0) return fail(`denial opened browser: ${opens}`);
      answer = true;
      await open('refused');
      if (opened() !== 1) return fail(`approval expected one opening; got ${opens}`);
      answer = false;
      await open('offline');
      if (opened() !== 1) return fail(`approval applied to another address: ${opens}`);
      await read('refused', 'two');
      await open('refused', 'two');
      if (opened() !== 1) return fail(`approval applied to another run: ${opens}`);
      const before = prompts;
      if ((await read('worked')).ok !== true) return fail('readable response did not succeed');
      await open('worked');
      await open('unread');
      if (opened() !== 3 || prompts !== before) return fail(`ordinary openings: opens ${opens}, prompts ${prompts - before}`);

      // Two runs without a name, one after the other: the first one's failed read must not stop the second.
      const [first, second] = [new AbortController().signal, new AbortController().signal];
      const [openedBefore, askedBefore] = [opens, prompts];
      await read('refused', first);
      await open('refused', second);
      if (opened() !== openedBefore + 1 || prompts !== askedBefore) return fail(`another unnamed run was asked: opens ${opens - openedBefore}, prompts ${prompts - askedBefore}`);
      await open('refused', first);
      if (opened() !== openedBefore + 1 || prompts !== askedBefore + 1) return fail(`the unnamed run itself was not asked: opens ${opens - openedBefore}, prompts ${prompts - askedBefore}`);
      // A run that is still going keeps its memory, however many other runs fail in between.
      for (let i = 0; i < 500; i++) await read('refused', `other-${i}`);
      // Nothing tells this caller apart: it is asked rather than let through.
      const nobody = { surface: 'chat', confirmChannels: context('').confirmChannels } as ToolRuntimeContext;
      await browserReadRuntime.run({ url: url('refused') }, nobody);
      const asked = prompts;
      await open('refused');
      await browserNavigateRuntime.run({ url: url('refused'), waitForLoad: false } as any, nobody);
      if (opened() !== openedBefore + 1 || prompts !== asked + 2) return fail(`a remembered refusal was lost: opens ${opens - openedBefore}, prompts ${prompts - asked}`);
      // After a read that works, the address opens as usual again.
      up = true; _resetWebFetchCache();
      await read('offline');
      await open('offline');
      if (opened() !== openedBefore + 2 || prompts !== asked + 2) return fail(`a recovered address was still asked: opens ${opens - openedBefore}, prompts ${prompts - asked - 2}`);
      ctx.recorder.event('browser-read-approval', { opens, prompts });
      return { ok: true };
    } finally {
      _resetBrowserRuntimeDepsForTest();
      _resetWebFetchCache();
    }
  },
}];
