// Done-when: A matching side-panel answer approves or denies the current prompt.
// Done-when: A site change or Stop dismisses the prompt and a stale click cannot approve another request.
import { join } from 'node:path';
import type { SimWorldScenario } from '../types.js';

interface ConsentPanelAction {
  cmd: 'consent';
  requestId: string;
  answer: 'once' | 'always' | 'deny';
}

interface FakeDeviceCompanion {
  subscribe(listener: (status: { consent: { requestId: string } | null }) => void): () => void;
  handleRequest(request: Record<string, unknown>): Promise<{ result?: { answer?: string } }>;
  answerConsent(requestId: string, answer: ConsentPanelAction['answer']): Promise<boolean>;
  status(): { consent: unknown };
  onTabUpdated(tabId: number, info: { url?: string; status?: string }): void;
  stop(): Promise<void>;
  sharedTabs(): Promise<Array<{ url: string; navigationId: string }>>;
}

const extension = join(import.meta.dir, '../../../../apps/browser-extension');
const { createCompanion } = require(join(extension, 'core.js')) as {
  createCompanion(deps: Record<string, unknown>): FakeDeviceCompanion;
};
const { POLICY } = require(join(extension, 'policy.js')) as { POLICY: unknown };

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'ELANOUS-BROWSER-EXT-ACCOUNT-2',
  title: 'Vault consent applies only to the current shared tab and prompt',
  async run(ctx) {
    const tab = { id: 1, groupId: 2, url: 'https://login.example.test/' };
    let detachCount = 0;
    const startWorker = () => createCompanion({
      chrome: {
        tabs: {
          get: async () => ({ ...tab }),
          query: async ({ groupId }: { groupId?: number }) => groupId === tab.groupId ? [{ ...tab }] : [],
          ungroup: async () => { tab.groupId = -1; },
        },
        tabGroups: { query: async () => [{ id: 2 }] },
        debugger: {
          attach: async () => {},
          detach: async () => { detachCount++; },
          sendCommand: async () => ({}),
        },
      },
      policy: POLICY,
      WebSocketImpl: class {},
    });

    let companion = startWorker();
    async function requestForCurrentPage(id: number) {
      const [snapshot] = await companion.sharedTabs();
      if (!snapshot) throw new Error('Expected a shared tab');
      return {
        id, op: 'consent', tabId: tab.id, host: new URL(snapshot.url).hostname,
        expectedUrl: snapshot.url, navigationId: snapshot.navigationId, waitMs: 1000,
        question: { message: 'Fill your saved sign-in?', buttons: { once: 'Allow once', always: 'Always allow', deny: "Don't allow" } },
      };
    }

    async function prompt(id: number) {
      const request = await requestForCurrentPage(id);
      const shown = Promise.withResolvers<string>();
      const unsubscribe = companion.subscribe((status: { consent: { requestId: string } | null }) => {
        if (status.consent) shown.resolve(status.consent.requestId);
      });
      const reply = companion.handleRequest(request);
      try {
        const requestId = await Promise.race([shown.promise, reply.then(() => undefined)]);
        if (typeof requestId !== 'string') throw new Error('The visible prompt has no request ID');
        return { requestId, reply };
      } finally {
        unsubscribe();
      }
    }
    const click = (action: ConsentPanelAction) => companion.answerConsent(action.requestId, action.answer);
    const answered = async (reply: Promise<{ result?: { answer?: string } }>, answer: string) => {
      if ((await reply).result?.answer !== answer || companion.status().consent !== null) {
        throw new Error(`Expected a dismissed prompt with outcome ${answer}`);
      }
      ctx.recorder.event('vault-consent', { answer });
    };

    async function rejectedBeforePrompt(request: Awaited<ReturnType<typeof requestForCurrentPage>>) {
      let shown = false;
      const unsubscribe = companion.subscribe((status) => { if (status.consent) shown = true; });
      try {
        await answered(companion.handleRequest(request), 'timeout');
        if (shown) throw new Error('A stale page snapshot opened a consent prompt');
      } finally {
        unsubscribe();
      }
    }

    try {
      const approved = await prompt(1);
      await click({ cmd: 'consent', requestId: approved.requestId, answer: 'once' });
      await answered(approved.reply, 'once');

      const denied = await prompt(2);
      if (await click({ cmd: 'consent', requestId: approved.requestId, answer: 'always' })) {
        throw new Error('A stale approval answered the current request');
      }
      await click({ cmd: 'consent', requestId: denied.requestId, answer: 'deny' });
      await answered(denied.reply, 'deny');

      const oldPage = await requestForCurrentPage(3);
      tab.url = 'https://login.example.test/settings';
      await rejectedBeforePrompt(oldPage);

      tab.url = oldPage.expectedUrl;
      companion.onTabUpdated(tab.id, { url: tab.url });
      await rejectedBeforePrompt(oldPage);

      const moved = await prompt(4);
      tab.url = 'https://login.example.test/settings';
      if (await click({ cmd: 'consent', requestId: moved.requestId, answer: 'always' })) {
        throw new Error('A same-origin URL change accepted approval');
      }
      await answered(moved.reply, 'timeout');

      // Recreate the service worker while keeping the old panel's first request ID.
      companion = startWorker();
      const restarted = await prompt(1);
      if (await click({ cmd: 'consent', requestId: approved.requestId, answer: 'always' })) {
        throw new Error('A stale panel approved a request after worker restart');
      }
      await click({ cmd: 'consent', requestId: restarted.requestId, answer: 'once' });
      await answered(restarted.reply, 'once');

      // A same-URL reload renews the token: the old snapshot is refused, a fresh one (what the hub reads per action) is asked.
      const beforeReload = await requestForCurrentPage(7);
      companion.onTabUpdated(tab.id, { status: 'loading' });
      await rejectedBeforePrompt(beforeReload);
      const reloaded = await prompt(8);
      await click({ cmd: 'consent', requestId: reloaded.requestId, answer: 'once' });
      await answered(reloaded.reply, 'once');

      const navigated = await prompt(5);
      companion.onTabUpdated(tab.id, { url: tab.url });
      await answered(navigated.reply, 'timeout');

      await companion.handleRequest({ op: 'cdp', tabId: tab.id, method: 'Page.getFrameTree' });
      const stopped = await prompt(6);
      await companion.stop();
      await answered(stopped.reply, 'timeout');
      if (detachCount !== 1 || (await companion.sharedTabs()).length !== 0 ||
          await click({ cmd: 'consent', requestId: stopped.requestId, answer: 'always' })) {
        throw new Error('Stop left access to the tab or its consent request');
      }
      ctx.recorder.event('vault-stop', { detached: detachCount, shared: 0 });
      return { ok: true };
    } catch (error) {
      return { ok: false, diff: String(error) };
    } finally {
      await companion.stop();
    }
  },
}];
