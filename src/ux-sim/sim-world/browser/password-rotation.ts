// Done-when: a real companion tool changes the fake site's password, the saved sign-in follows only after the person confirms it,
// neither password is ever lost, and zero values are exposed.
import { JSDOM } from 'jsdom';
import { CompanionHub } from '../../../browser-companion/hub.js';
import { createCompanion, ExtSocket, fakeChrome, POLICY, waitFor } from '../../../browser-companion/companion-scene-fixture.js';
import { COMPANION_BROWSER_RUNTIMES, setCompanionToolDeps } from '../../../tool-runtime/companion-browser-runtimes.js';
import { currentBackendId, useBackend, setSecretAsync, getSecretAsync, listSecretIdsAsync } from '../../../nexus/config/secrets/index.js';
import { getElanousConfigDirOverride, getElanousConfigDirOverrideSource, setElanousConfigDir, resetElanousConfigDir } from '../../../elanous-config-dir.js';
import { MASK_PASSWORD_VALUES } from '../../../browser-shared/site-credentials.js';
import { type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = ['change', 'deny', 'navigation', 'stale', 'rejected', 'unsubmitted', 'no-response', 'app-exit'].map(edge => ({
  id: `BROWSER-AUTOFILL-NEW-PASSWORD-ROTATE-${edge.toUpperCase()}`,
  title: `Password rotation through the companion tool: ${edge}`,
  async run(ctx) {
    const host = `rotate-${ctx.seed}.invalid`, url = `https://${host}/password`;
    const id = `site:${host}:password`, previous = `private-old-${ctx.seed}`;
    const prior = getElanousConfigDirOverride(), source = getElanousConfigDirOverrideSource(), backend = currentBackendId();
    const logs: string[] = [], results: unknown[] = [];
    const dom = new JSDOM('<form><input type="password" autocomplete="current-password"><input type="password" autocomplete="new-password"><input type="password" autocomplete="new-password"><button>Change password</button></form>', { url, runScripts: 'outside-only' });
    const inputs = [...dom.window.document.querySelectorAll('input')];
    let sitePassword = previous, changes = 0, prompts = 0;
    // The person's answers to «did the site accept it?», in order. The side panel sends the button ids once / always / deny.
    const settle: Array<'once' | 'always' | 'deny'> = edge === 'rejected' || edge === 'unsubmitted' ? ['deny'] : edge === 'no-response' ? ['always', 'once'] : ['once'];
    const settlePrompts: string[] = [];
    dom.window.document.querySelector('form')!.addEventListener('submit', event => {
      event.preventDefault();
      if (edge !== 'rejected' && inputs[0]!.value === sitePassword && inputs[1]!.value && inputs[1]!.value === inputs[2]!.value) {
        sitePassword = inputs[1]!.value;
        changes++;
      }
    });
    const tabs = [{ id: 1, url, title: 'Change password', groupId: -1, windowId: 1, active: true }];
    const original = fakeChrome(tabs).chrome;
    const fallback = original.debugger.sendCommand;
    const objects = new Map<string, unknown>();
    const sendCommand = async (tab: { tabId: number }, method: string, params: Record<string, unknown>): Promise<Record<string, unknown>> => {
      if (method === 'Runtime.evaluate' && params.contextId) {
        const value = dom.window.eval(String(params.expression));
        if (value instanceof dom.window.Element) { objects.set('field', value); return { result: { objectId: 'field' } }; }
        return { result: { value } };
      }
      if (method === 'Runtime.callFunctionOn') {
        if (edge === 'stale' && String(params.functionDeclaration).includes('requestSubmit')) await setSecretAsync(id, 'concurrent-' + ctx.seed);
        const fn = dom.window.eval('(' + params.functionDeclaration + ')');
        if (typeof fn !== 'function') throw new Error('Invalid page function');
        if (edge === 'app-exit' && String(params.functionDeclaration).includes('requestSubmit')) {
          fn.apply(objects.get(String(params.objectId)), []);
          hub.stop(); // The site took the password, and the app is gone before it hears back.
        }
        return { result: { value: fn.apply(objects.get(String(params.objectId)), (params.arguments as { value: unknown }[]).map(a => a.value)) } };
      }
      return fallback(tab, method, params);
    };
    const chrome = { ...original, debugger: { ...original.debugger, sendCommand } };
    let hub = new CompanionHub({ home: ctx.universeRoot, port: 0, log: line => logs.push(line) });
    let ext: ReturnType<typeof createCompanion> | undefined;
    const connect = async () => {
      const { port, code } = hub.start();
      ext = createCompanion({ chrome, WebSocketImpl: ExtSocket, policy: { ...POLICY, port }, browserName: 'SimKit', version: 'test' });
      ext.subscribe(({ consent }) => {
        if (!consent) return;
        if (consent.message.includes('accept the new password')) {
          settlePrompts.push(consent.message);
          void ext!.answerConsent(consent.requestId, settle.shift() ?? 'always');
          return;
        }
        prompts++;
        if (!consent.message.includes('Generate and save')) throw new Error('Wrong consent question');
        if (edge === 'navigation') tabs[0]!.url = new URL('/moved', url).href;
        void ext!.answerConsent(consent.requestId, edge === 'deny' ? 'deny' : 'once');
      });
      await ext.connect(code); await waitFor(() => ext!.status().paired); await ext.share(1);
    };
    try {
      setElanousConfigDir(ctx.universeRoot); useBackend('file');
      await setSecretAsync(id, previous);
      await connect();
      setCompanionToolDeps({ home: () => ctx.universeRoot });
      const fill = COMPANION_BROWSER_RUNTIMES.find(r => r.id === 'companion_browser_fill_credential')!;
      const rotate = async () => {
        const row = await fill.run({ tabId: 1, rotate: true, submit: edge !== 'unsubmitted' }, { surface: 'mcp' }) as Record<string, unknown>;
        results.push(row);
        return row;
      };
      const pending = async () => await getSecretAsync(`${id}:pending`) !== undefined;
      const revisionIds = async () => (await listSecretIdsAsync()).filter(key => key.startsWith(`${id}:revision:`));
      const result = await rotate();
      const refused = edge === 'deny' || edge === 'navigation';
      if (!refused) {
        const before = edge === 'stale' ? 'concurrent-' + ctx.seed : previous;
        if (await getSecretAsync(id) !== before || !await pending()) throw new Error('The saved sign-in changed before the person confirmed it');
      }
      if (edge === 'app-exit') {
        if (result.ok) throw new Error('A stopped app reported success');
        await ext!.stop();
        ext!.disconnect();
        hub = new CompanionHub({ home: ctx.universeRoot, port: 0, log: line => logs.push(line) });
        await connect();
      }
      if (edge === 'no-response') {
        const unknown = await rotate();
        if (!unknown.ok || unknown.rotation !== 'pending' || await getSecretAsync(id) !== previous || !await pending()) throw new Error('An unknown result changed the saved sign-in');
      }
      // Reconnection already prompts for pending rotations. Wait for that real path rather
      // than asking the tool to rotate again after the first change has been accepted.
      if (edge === 'app-exit') await waitFor(() => logs.includes('[companion] password rotation confirmation outcome=accepted'));
      const settled = refused || edge === 'app-exit' ? null : await rotate();
      if (!refused && ((edge !== 'app-exit' && !settled!.ok) || await pending() || settlePrompts.length !== (edge === 'no-response' ? 2 : 1))) throw new Error('The person was not asked, or the change stayed pending');
      const current = await getSecretAsync(id);
      const revisions = await revisionIds();
      if (prompts !== 1) throw new Error('Rotation did not require fresh consent');
      if (edge === 'change') {
        if (!result.ok || !result.submitted || changes !== 1 || sitePassword === previous || current !== sitePassword || revisions.length !== 1) throw new Error('Site and vault did not rotate together');
        const recovery = JSON.parse((await getSecretAsync(revisions[0]!))!);
        if (recovery.previous !== previous || recovery.next !== current || result.revision !== revisions[0] || settled!.rotation !== 'accepted') throw new Error('Vault revision cannot recover both versions');
        if (inputs.some(input => !input.hasAttribute('data-elanous-credential'))) throw new Error('Filled field is not masked');
      } else if (edge === 'stale') {
        if (settled!.rotation !== 'kept-other' || changes !== 1 || current !== 'concurrent-' + ctx.seed || revisions.length !== 1) throw new Error('Concurrent vault writer was overwritten or recovery lost');
        const recovery = JSON.parse((await getSecretAsync(revisions[0]!))!);
        if (recovery.previous !== previous || recovery.next !== sitePassword) throw new Error('Incomplete rotation lost recovery');
      } else if (edge === 'rejected' || edge === 'unsubmitted') {
        if (settled!.rotation !== 'rejected' || Boolean(result.submitted) !== (edge === 'rejected') || changes !== 0 || current !== previous || revisions.length !== 1) throw new Error('A refused change replaced the saved sign-in');
        const recovery = JSON.parse((await getSecretAsync(revisions[0]!))!);
        if (recovery.previous !== previous || recovery.next !== inputs[1]!.value) throw new Error('The refused password was lost');
      } else if (edge === 'no-response' || edge === 'app-exit') {
        if ((edge === 'no-response' && settled!.rotation !== 'accepted') || changes !== 1 || current !== sitePassword || current === previous || revisions.length !== 1) throw new Error('A later confirmation did not reach the saved sign-in');
        const recovery = JSON.parse((await getSecretAsync(revisions[0]!))!);
        if (recovery.previous !== previous || recovery.next !== current) throw new Error('Interrupted rotation lost recovery');
      } else if (result.ok || changes !== 0 || current !== previous || revisions.length !== 0 || inputs.some(input => input.value)) {
        throw new Error('Refusal mutated the site or vault');
      }
      if (JSON.stringify({ results, logs }).includes(previous) || (inputs[1]!.value && JSON.stringify({ results, logs }).includes(inputs[1]!.value))) throw new Error('A password escaped into observations');
      dom.window.eval(MASK_PASSWORD_VALUES);
      if (inputs.some(input => input.value !== '')) throw new Error('Agent evaluation exposed a password');
      ctx.recorder.event('password-rotation', { edge, changes, revisions: revisions.length, secretValues: 0 });
      return { ok: true };
    } catch (error) { return { ok: false, diff: String(error) }; }
    finally {
      await ext?.stop(); hub.stop(); setCompanionToolDeps(null); dom.window.close(); useBackend(backend);
      if (prior) setElanousConfigDir(prior, source); else resetElanousConfigDir();
    }
  },
}));
