// ASIDE-DOES-WHAT-OURS-CANNOT-YET-REST-C2 — Without the person's yes, or without Aside, the chat says what is missing and nothing is started.
import assert from 'node:assert/strict';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { BrowserContract, parseContractPolicy } from '../../../browser-contract/contract.js';
import { fileProfileStore, parseProfilesPolicy, ProfileBook } from '../../../browser-contract/profiles.js';
import { browserChatApproval } from '../../../browser-shared/browser-chat-approval.js';
import type { LLMProvider } from '../../../llm.js';
import { createAsideDriver } from '../../../nexus/worker-registry/browser-drivers.js';
import { runTurn } from '../../../session/chat.js';
import { createSession } from '../../../session/index.js';
import { askLiveAsideConsent, BROWSER_CONTRACT_RUNTIMES, setBrowserContract } from '../../../tool-runtime/browser-contract-runtimes.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'ASIDE-DOES-WHAT-OURS-CANNOT-YET-REST-C2',
  title: 'Without the person’s yes, or without Aside, the chat says what is missing and nothing is started',
  async run(ctx) {
    const dir = join(ctx.universeRoot, `aside-c2-${ctx.seed}`);
    mkdirSync(dir, { recursive: true });
    const pp = parseProfilesPolicy();
    const book = new ProfileBook(pp, fileProfileStore(dir, pp));
    const ensured = book.ensure({ name: 'work', owner: 'agent', asideProfile: 'chosen-aside', asideAccount: 'account-a' });
    if (!ensured.ok) return simWorldFailure('failed to create test profile', ensured.detail);

    let asideAvailable = true;
    const invocations: Array<{ command: string; args: readonly string[] }> = [];
    const contract = new BrowserContract(parseContractPolicy(), {
      runTool: async () => ({ ok: false, code: 'unexpected', output: 'unexpected desktop operation' }),
      present: () => false,
      visitDriver: async (provider, box) => {
        if (provider !== 'aside') return null;
        const driver = createAsideDriver({
          provider: 'aside',
          command: 'aside',
          profile: box?.profile ?? null,
          account: box?.account ?? null,
          which: () => (asideAvailable ? '/fake/aside' : null),
          exec: async (command, args) => {
            invocations.push({ command, args });
            return {
              exitCode: 0,
              timedOut: false,
              stderr: '',
              stdout: 'ELANOUS_BROWSER_RESULT {"ok":true,"url":"https://example.test/page","title":"Account","text":"Balance: 42 credits","shotB64":"aQ==","passwordFields":0}\n',
            };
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
      profiles: () => book,
      askAsideConsent: (profile, owner) => askLiveAsideConsent(profile, owner),
      shotPath: () => join(dir, 'shot.png'),
      configDir: () => dir,
      now: () => 1_760_000_000_000,
    });

    setBrowserContract(contract);
    const oldRoot = process.env.ELANOUS_SESSION_ROOT;
    // Only the scripted brain of this scene answers, also in a run that puts the fake brain everywhere (--test).
    const oldMode = process.env.ELANOUS_LLM_MODE;
    process.env.ELANOUS_LLM_MODE = 'real';
    process.env.ELANOUS_SESSION_ROOT = join(dir, 'sessions');
    const browserTool = BROWSER_CONTRACT_RUNTIMES.find((r) => r.id === 'browser_act')!;

    const askChat = async (decision: 'allow-once' | 'deny-once') => {
      let stage = 0;
      let toolOut: Record<string, unknown> = {};
      const provider: LLMProvider = {
        name: 'aside-c2-sim',
        defaultModel: 'aside-c2-sim',
        available: () => true,
        async *chat() { yield 'unused'; },
        async *streamChat() {
          stage++;
          if (stage === 1) {
            yield { type: 'tool_call', id: 'visit', name: 'browser_act', args: { action: 'visit', profile: 'work', url: 'https://example.test/page' } };
          } else {
            yield { type: 'text', delta: String(toolOut.output ?? '') };
          }
        },
      };
      const meta = createSession({ source: 'cli', provider: provider.name, model: provider.defaultModel });
      const turn = await browserChatApproval.run(
        { interactive: true, signal: new AbortController().signal, stopped: () => false, request: async () => decision },
        () => runTurn({
          userConfig: { chat: {}, llm: { provider: provider.name, model: provider.defaultModel, memoryJudge: { enabled: false, crossRecall: false } } } as never,
          sessionId: meta.id,
          userText: 'Read https://example.test/page using my work profile.',
          systemPrompt: 'Use the available browser tools.',
          skipMemoryInjection: true,
          tools: [browserTool.spec],
          provider,
          dispatchTool: async (_name, args) => {
            toolOut = await browserTool.run(args, { surface: 'tui' }) as Record<string, unknown>;
            return toolOut;
          },
        }),
      );
      return { turn, toolOut };
    };

    try {
      // 1. Without the person's yes (Aside available): nothing starts, chat says consent is missing.
      asideAvailable = true;
      const denied = await askChat('deny-once');
      assert.equal(invocations.length, 0, 'no Aside action may start without consent');
      assert.equal(book.asideAllowed('work'), false);
      assert.equal(denied.toolOut.code, 'consent-required');
      assert.match(denied.turn.text, /until the person agrees/i);

      // 2. Without Aside (person agrees, Aside unavailable): nothing starts, chat says Aside is missing.
      asideAvailable = false;
      const missingAside = await askChat('allow-once');
      assert.equal(invocations.length, 0, 'no Aside action may start when Aside is unavailable');
      assert.equal(book.asideAllowed('work'), false);
      assert.equal(missingAside.toolOut.code, 'no-body');
      assert.match(missingAside.turn.text, /aside:/i);
      assert.match(missingAside.turn.text, /not installed|unavailable|start Aside/i);

      // 3. With both the person's yes and Aside available: action starts and completes once.
      asideAvailable = true;
      const allowed = await askChat('allow-once');
      assert.equal(invocations.length, 1, 'Aside starts once both prerequisites are met');
      assert.equal(book.asideAllowed('work'), true);
      assert.equal(allowed.toolOut.ok, true);
      assert.match(allowed.turn.text, /Balance: 42 credits/);

      // 4. E1 pinned: once allowed for this box, a follow-up turn continues in Aside without re-asking.
      const followUp = await askChat('deny-once');
      assert.equal(invocations.length, 2);
      assert.equal(followUp.toolOut.ok, true);
      assert.match(followUp.turn.text, /Balance: 42 credits/);

      ctx.recorder.event('aside.c2-gate', { seed: ctx.seed, invocations: invocations.length });
      return { ok: true };
    } finally {
      setBrowserContract(null);
      if (oldRoot === undefined) delete process.env.ELANOUS_SESSION_ROOT;
      else process.env.ELANOUS_SESSION_ROOT = oldRoot;
      if (oldMode === undefined) delete process.env.ELANOUS_LLM_MODE;
      else process.env.ELANOUS_LLM_MODE = oldMode;
    }
  },
}];
