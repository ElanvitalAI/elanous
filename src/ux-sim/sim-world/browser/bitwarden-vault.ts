import { join } from 'node:path';
import policyFile from '../../../../graphs/policies/browser-external-vault.yaml';
import facts from './bitwarden-vault.facts.yaml';
import { CompanionHub } from '../../../browser-companion/hub.js';
import { liveSiteVault } from '../../../browser-companion/site-vault.js';
import { parseCompanionPolicy } from '../../../browser-companion/protocol.js';
import { createCompanion, ExtSocket, fakeChrome, POLICY, waitFor } from '../../../browser-companion/companion-scene-fixture.js';
import type { SimWorldScenario } from '../types.js';

const defaults = policyFile.bw;
const cases = ['PROOF', 'LOCKED', 'WRONG-SITE', 'DENIED', 'OVERSIZED', 'REDIRECT'] as const;
export const simWorldScenarios: readonly SimWorldScenario[] = cases.map((mode) => ({
  id: `GOAL-BROWSER-EXTERNAL-VAULT-BITWARDEN-${mode}`,
  title: `Bitwarden fill boundary: ${mode}`,
  async run(ctx) {
    let reads = 0;
    let consent = false;
    let prematureRead = false;
    const host = new URL(facts.page).hostname;
    const server = Bun.serve({
      hostname: defaults.loopback_hosts[0], port: 0,
      fetch(request) {
        reads++;
        if (!consent) prematureRead = true;
        if (new URL(request.url).pathname !== `/object/item/${facts.item}`) return new Response(null, { status: 404 });
        if (mode === 'LOCKED') return Response.json({ success: false, message: facts.password }, { status: 400 });
        if (mode === 'REDIRECT') return Response.redirect(facts.other_page);
        return Response.json({ success: true, data: { id: facts.item, type: 1,
          notes: mode === 'OVERSIZED' ? 'x'.repeat(defaults.max_response_bytes) : '', login: {
          username: facts.username, password: facts.password,
          uris: [{ uri: mode === 'WRONG-SITE' ? facts.other_page : facts.page }],
        } } });
      },
    });
    const logs: string[] = [];
    const vault = liveSiteVault(parseCompanionPolicy().credentials, {
      ...policyFile, provider: 'bw', bw: { ...defaults, endpoint: server.url.origin, items: { [host]: facts.item.toUpperCase() } },
    });
    const hub = new CompanionHub({ home: join(ctx.universeRoot, 'home'), port: 0, vault, log: (line) => logs.push(line) });
    const form = { username: '', password: '', submitted: false };
    const tabs = [{ id: 1, url: facts.page, title: 'Synthetic login', groupId: -1, windowId: 1, active: true }];
    let ext: ReturnType<typeof createCompanion> | undefined;
    let unsubscribe: (() => void) | undefined;
    try {
      const { port, code } = hub.start();
      ext = createCompanion({ chrome: fakeChrome(tabs, { 1: form }).chrome, WebSocketImpl: ExtSocket, policy: { ...POLICY, port } });
      let lastPrompt = '';
      unsubscribe = ext.subscribe((state) => {
        if (!state.consent || state.consent.requestId === lastPrompt) return;
        lastPrompt = state.consent.requestId;
        consent = mode !== 'DENIED';
        queueMicrotask(() => void ext!.answerConsent(lastPrompt, consent ? 'once' : 'deny'));
      });
      await ext.connect(code);
      await waitFor(() => ext!.status().paired);
      if (!(await ext.share(1)).ok) throw new Error('Synthetic tab was not shared');
      let result: unknown;
      let failure = '';
      try { result = await hub.action('fill', { tabId: 1 }); }
      catch (error) { failure = (error as Error).message; }
      const snapshot = await hub.action('snapshot', { tabId: 1 });
      const surfaces = JSON.stringify({ result, failure, logs, snapshot });
      if (surfaces.includes(facts.password) || surfaces.includes(facts.username) || prematureRead) throw new Error('Value or consent boundary failed');
      if (mode === 'PROOF') {
        if (failure || reads !== 1 || form.password !== facts.password || form.username !== facts.username) throw new Error('Expected one Bitwarden fill');
      } else {
        if (!failure || form.password || form.username || reads !== (mode === 'DENIED' ? 0 : 1)) throw new Error('Expected safe refusal');
        if (mode !== 'DENIED' && !failure.includes('Bitwarden sign-in unavailable')) throw new Error('Missing provider recovery guidance');
      }
      ctx.recorder.event('bitwarden.fill', { mode, fills: mode === 'PROOF' ? 1 : 0, exposedValues: 0, reads });
      return { ok: true };
    } finally {
      unsubscribe?.();
      await ext?.stop();
      hub.stop();
      await server.stop(true);
    }
  },
}));
