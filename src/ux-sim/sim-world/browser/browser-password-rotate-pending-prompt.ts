// Drive the real hub and extension protocol, with a persistent in-memory vault and synthetic pages.
import { join } from 'node:path';
import { CompanionHub } from '../../../browser-companion/hub.js';
import { createCompanion, ExtSocket, fakeChrome, POLICY, waitFor } from '../../../browser-companion/companion-scene-fixture.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'BROWSER-PASSWORD-ROTATE-PENDING-PROMPT',
  title: 'Pending password rotation prompts survive restart and failed sign-in',
  async run(ctx) {
    const host = 'rotation-pending.invalid', old = 'synthetic-old-password-729', next = 'synthetic-new-password-913';
    const logs: string[] = [], prompts: unknown[] = [], results: unknown[] = [];
    const state = { pending: true, saved: old, previous: old, next, settled: 0 };
    const vault = {
      async listPendingRotations() { return state.pending ? [{ site: host, since: '' }] : []; },
      async has(site: string) { return { username: false, password: site === host, ...(site === host && state.pending ? { pendingRotation: true as const } : {}) }; },
      async read() { return { password: state.saved }; },
      async settleRotation(_site: string, accepted: boolean) {
        state.settled++; state.saved = accepted ? state.next : state.previous; state.pending = false;
        return { revision: 'synthetic-revision', outcome: accepted ? 'accepted' as const : 'rejected' as const };
      },
    };
    let hub: CompanionHub | undefined, ext: ReturnType<typeof createCompanion> | undefined;
    let unsubscribe: (() => void) | undefined;
    const shutdown = async () => { unsubscribe?.(); unsubscribe = undefined; await ext?.stop(); ext = undefined; hub?.stop(); hub = undefined; };
    const start = async (url: string) => {
      const tabs = [{ id: 1, url, title: 'Synthetic sign-in', groupId: -1, windowId: 1, active: true }];
      hub = new CompanionHub({ home: join(ctx.universeRoot, 'home'), port: 0, vault, log: line => logs.push(line) });
      const { port, code } = hub.start();
      ext = createCompanion({ chrome: fakeChrome(tabs).chrome, WebSocketImpl: ExtSocket, policy: { ...POLICY, port } });
      unsubscribe = ext.subscribe(status => { if (status.consent && !prompts.some((p: any) => p.requestId === status.consent!.requestId)) prompts.push({ ...status.consent }); });
      await ext.connect(code); await waitFor(() => !!ext?.status().paired);
      if (!(await ext.share(1)).ok) throw new Error('Failed to share synthetic tab');
    };
    const question = async (offset: number, phase: string) => {
      try { await waitFor(() => prompts.length > offset); }
      catch { throw new Error(`Missing pending-rotation question: ${phase}`); }
      const text = JSON.stringify(prompts[offset]);
      if (!text.includes(host) || !/password/i.test(text) || !/accept/i.test(text))
        throw new Error(`Wrong question for ${phase}`);
    };
    const intact = () => {
      if (!state.pending || state.saved !== old || state.previous !== old || state.next !== next || state.settled !== 0)
        throw new Error('Unanswered prompt changed or lost a saved password');
    };
    try {
      // A pending vault outlives a hub restart. Closing the panel is not an answer.
      await start(`https://${host}/login`);
      await question(0, 'initial start'); intact();
      await shutdown(); intact();
      await start(`https://${host}/login`);
      await question(1, 'restart'); intact();
      const restartPrompt = prompts[1] as { message: string; detail: string };
      if (!JSON.stringify(restartPrompt).includes(host)) throw new Error('Restart prompt omitted the affected site');
      await shutdown(); intact();

      // Startup asks even when the affected site has no open tab.
      await start('https://unrelated.invalid/');
      await question(2, 'startup without target tab'); intact();
      await shutdown();
      await start(`https://${host}/visited`);
      await question(3, 'visit'); intact();
      await shutdown(); intact();

      // Pending appears only after sharing: a failed sign-in must surface the question as well.
      state.pending = false;
      await start(`https://${host}/login`);
      await new Promise(resolve => setTimeout(resolve, 150));
      state.pending = true;
      const off = ext!.subscribe(status => {
        if (status.consent && !JSON.stringify(status.consent).includes('accept the new password'))
          queueMicrotask(() => void ext?.answerConsent(status.consent!.requestId, 'once'));
      });
      let failed = false;
      try { results.push(await hub!.action('fill', { tabId: 1 })); }
      catch (e) { failed = true; results.push({ failure: e instanceof Error ? e.message : String(e) }); }
      finally { off(); }
      if (!failed) throw new Error('Synthetic sign-in did not fail');
      await question(4, 'failed fill'); intact();
      if (!JSON.stringify(prompts[4]).includes(host)) throw new Error('Failed-fill question omitted the site');
      const surfaces = JSON.stringify({ logs, prompts, results });
      if (surfaces.includes(old) || surfaces.includes(next)) throw new Error('A password escaped into a prompt, result or log');
      ctx.recorder.event('pending-rotation', { restartPrompts: 2, visitPrompts: 1, failedFillPrompts: 1, preserved: true, exposedValues: 0 });
      return { ok: true };
    } catch (error) { return { ok: false, diff: error instanceof Error ? error.message : String(error) }; }
    finally { await shutdown(); }
  },
}];
