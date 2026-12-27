// Real chat turn, desktop import tool, browser contract and Aside driver; only the brain and outside devices are fake.
import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { DESKTOP_BROWSER_RUNTIMES, setDesktopBrowserDeps } from '../../../tool-runtime/desktop-browser-runtimes.js';
import { BROWSER_CONTRACT_RUNTIMES, setBrowserContract } from '../../../tool-runtime/browser-contract-runtimes.js';
import { BrowserContract, parseContractPolicy } from '../../../browser-contract/contract.js';
import { fileProfileStore, parseProfilesPolicy, ProfileBook } from '../../../browser-contract/profiles.js';
import { createAsideDriver } from '../../../nexus/worker-registry/browser-drivers.js';
import { createSession, loadSession } from '../../../session/index.js';
import { runTurn } from '../../../session/chat.js';
import type { LLMProvider } from '../../../llm.js';
import { withFakeModelScene, type FakeModelScene } from '../../fake-llm.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'ASIDE-DOES-WHAT-OURS-CANNOT-YET-REST-U1',
  title: 'A missing sign-in points a chat to its chosen Aside profile',
  async run(ctx) {
    const dir = join(ctx.universeRoot, 'aside-import');
    mkdirSync(join(dir, '.elanous', 'desktop'), { recursive: true });
    writeFileSync(join(dir, '.elanous', 'desktop', 'browser-bridge.json'), JSON.stringify({ port: 45123, token: 'synthetic', pid: process.pid }));
    let response: Record<string, unknown> = { ok: true, host: 'example.test', label: 'Chrome', profile: 'Work', imported: 0 };
    let bridgeCalls = 0;
    setDesktopBrowserDeps({ home: () => dir, fetchImpl: async () => { bridgeCalls++; return Response.json(response); } });
    const pp = parseProfilesPolicy();
    const book = new ProfileBook(pp, fileProfileStore(dir, pp));
    assert.equal(book.ensure({ name: 'work', owner: 'agent', asideProfile: 'chosen-aside', asideAccount: 'account-a' }).ok, true);
    const invocations: { command: string; args: readonly string[] }[] = [];
    const contract = new BrowserContract(parseContractPolicy(), {
      runTool: async () => ({ ok: false, code: 'unexpected', output: 'unexpected desktop operation' }),
      present: () => false,
      visitDriver: async (provider, box) => {
        if (provider !== 'aside') return null;
        const driver = createAsideDriver({
        provider: 'aside', command: 'aside', profile: box?.profile ?? null, account: box?.account ?? null,
        which: () => '/fake/aside', exec: async (command, args) => {
          invocations.push({ command, args });
          return { exitCode: 0, timedOut: false, stderr: '', stdout: 'ELANOUS_BROWSER_RESULT {"ok":true,"url":"https://example.test/page","title":"Account","text":"Balance: 42 credits","shotB64":"aQ==","passwordFields":0}\n' };
        },
        });
        return {
          probe: () => driver.probe(),
          visit: async (req) => {
            const res = await driver.visit(req);
            return { ...res, session: { ...res.session } };
          },
        };
      },
      profiles: () => book, shotPath: () => join(dir, 'shot.png'), configDir: () => dir, now: () => 1760000000000,
      askAsideConsent: async () => true, // the person said yes in the chat; without this stub the visit is refused before the Aside driver runs
    });
    setBrowserContract(contract);
    const oldRoot = process.env.ELANOUS_SESSION_ROOT;
    process.env.ELANOUS_SESSION_ROOT = join(dir, 'sessions');
    try {
      const importTool = DESKTOP_BROWSER_RUNTIMES.find(r => r.id === 'desktop_browser_import_session')!;
      const browserTool = BROWSER_CONTRACT_RUNTIMES.find(r => r.id === 'browser_act')!;
      let asideOutput = '';
      const provider: LLMProvider = {
        name: 'aside-sim', defaultModel: 'aside-sim', available: () => true,
        async *chat() { yield 'unused'; },
        async *streamChat() { yield { type: 'text', delta: 'unused' }; },
      };
      const meta = createSession({ source: 'cli', provider: provider.name, model: provider.defaultModel });
      // The sim universe fences scene-owned providers (testFakeLlmFencesInjectedProvider sees ELANOUS_UX_SIM_RUN_ID),
      // so the scene's scripted brain replays through the fake provider's designed scene seam — the same path in
      // every universe. The recorded requests below carry the turn-shape assertions the staged provider used to make.
      const brain: FakeModelScene = { ordinaryTool: 'desktop_browser_import_session', steps: [
        { type: 'tool_call', id: 'import', name: 'desktop_browser_import_session', args: { site: 'example.test' } },
        { type: 'tool_call', id: 'visit', name: 'browser_act', args: { action: 'visit', profile: 'work', url: 'https://example.test/page' } },
        { type: 'text', delta: asideOutput },
      ], requests: [] };
      const result = await withFakeModelScene(brain, () => runTurn({
        userConfig: { chat: {}, llm: { provider: provider.name, model: provider.defaultModel, memoryJudge: { enabled: false, crossRecall: false } } } as never,
        sessionId: meta.id, userText: 'Read https://example.test/page using my work profile.', systemPrompt: 'Use the available browser tools.', skipMemoryInjection: true,
        tools: [importTool.spec, browserTool.spec], provider,
        dispatchTool: async (name, args) => {
          const tool = name === importTool.id ? importTool : browserTool;
          const out = await tool.run(args, { surface: 'tui' }) as Record<string, unknown>;
          if (name === browserTool.id) {
            asideOutput = String(out.output);
            (brain.steps[2] as { delta: string }).delta = asideOutput; // the step object snapshots delta at build time
          }
          return out;
        },
      }));
      const scripted = brain.requests.filter(request => request.tools.includes('desktop_browser_import_session'));
      assert.equal(scripted.length, 3);
      assert.ok(JSON.stringify(scripted[1]!.messages).includes('continue with browser_act (action: visit, profile: that name, url: the original page)'));
      assert.ok(JSON.stringify(scripted[2]!.messages).includes('Balance: 42 credits'));
      assert.equal(result.text, '[Aside · work] opened https://example.test/page «Account» · screenshot ' + join(dir, 'shot.png') + '\nBalance: 42 credits');
      assert.equal(result.meta.id, meta.id);
      assert.ok(JSON.stringify(loadSession(meta.id)).includes('Balance: 42 credits'));
      assert.equal(invocations.length, 1);
      assert.deepEqual(invocations[0]!.args.slice(0, 5), ['repl', '--account', 'account-a', '--profile', 'chosen-aside']);
      assert.equal(invocations[0]!.command, 'aside');
      assert.ok(invocations[0]!.args[5]!.includes('"url":"https://example.test/page"'));
      response = { ok: true, host: 'example.test', label: 'Chrome', profile: 'Work', imported: 1, domains: ['example.test'] };
      const imported = await importTool.run({ site: 'example.test' }, { surface: 'tui' }) as Record<string, unknown>;
      assert.equal(imported.output, 'brought the example.test sign-in over from Chrome «Work»: 1 cookies (example.test) — take a new snapshot');
      assert.equal(bridgeCalls, 2);
      ctx.recorder.event('aside.chat-route', { seed: ctx.seed, calls: invocations.length });
      return { ok: true };
    } finally {
      setDesktopBrowserDeps(null); setBrowserContract(null);
      if (oldRoot === undefined) delete process.env.ELANOUS_SESSION_ROOT; else process.env.ELANOUS_SESSION_ROOT = oldRoot;
    }
  },
}];