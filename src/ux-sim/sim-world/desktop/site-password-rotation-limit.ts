// Exercise the extension's real credential tool against a synthetic password-change form.
import { JSDOM } from 'jsdom';
import { CompanionHub } from '../../../browser-companion/hub.js';
import { createCompanion, ExtSocket, fakeChrome, POLICY, waitFor } from '../../../browser-companion/companion-scene-fixture.js';
import { COMPANION_BROWSER_RUNTIMES, setCompanionToolDeps } from '../../../tool-runtime/companion-browser-runtimes.js';
import { currentBackendId, useBackend, setSecretAsync, getSecretAsync } from '../../../nexus/config/secrets/index.js';
import { getElanousConfigDirOverride, getElanousConfigDirOverrideSource, setElanousConfigDir, resetElanousConfigDir } from '../../../elanous-config-dir.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'SITE-PASSWORD-ROTATION-LIMIT',
  title: 'Shared rotation respects site limits without changing extension behavior',
  async run(ctx) {
    const host = 'rotation-limit.invalid', url = `https://${host}/password`;
    const id = `site:${host}:password`, previous = 'synthetic-previous-credential';
    const prior = getElanousConfigDirOverride(), source = getElanousConfigDirOverrideSource(), backend = currentBackendId();
    const logs: string[] = [], results: unknown[] = [];
    // source: graphs/policies/browser-new-password.yaml
    const dom = new JSDOM('<form><input type="password" autocomplete="current-password"><input type="password" autocomplete="new-password" maxlength="16"><button>Change</button></form>', { url, runScripts: 'outside-only' });
    const inputs = [...dom.window.document.querySelectorAll('input')];
    let accepted = '', changes = 0;
    dom.window.document.querySelector('form')!.addEventListener('submit', event => {
      event.preventDefault();
      if (inputs[0]!.value === previous && inputs[1]!.value.length <= inputs[1]!.maxLength) { accepted = inputs[1]!.value; changes++; }
    });
    const tabs = [{ id: 1, url, title: 'Change', groupId: -1, windowId: 1, active: true }];
    const original = fakeChrome(tabs).chrome, fallback = original.debugger.sendCommand;
    const objects = new Map<string, unknown>();
    const sendCommand = async (tab: { tabId: number }, method: string, params: Record<string, unknown>): Promise<Record<string, unknown>> => {
      if (method === 'Runtime.evaluate' && params.contextId) {
        const value = dom.window.eval(String(params.expression));
        if (value instanceof dom.window.Element) { objects.set('field', value); return { result: { objectId: 'field' } }; }
        return { result: { value } };
      }
      if (method === 'Runtime.callFunctionOn') {
        const fn = dom.window.eval(`(${params.functionDeclaration})`) as (...args: unknown[]) => unknown;
        return { result: { value: fn.apply(objects.get(String(params.objectId)), (params.arguments as { value: unknown }[]).map(a => a.value)) } };
      }
      return fallback(tab, method, params);
    };
    const chrome = { ...original, debugger: { ...original.debugger, sendCommand } };
    const hub = new CompanionHub({ home: ctx.universeRoot, port: 0, log: line => logs.push(line) });
    let ext: ReturnType<typeof createCompanion> | undefined;
    try {
      setElanousConfigDir(ctx.universeRoot); useBackend('file');
      await setSecretAsync(id, previous);
      const { port, code } = hub.start();
      ext = createCompanion({ chrome, WebSocketImpl: ExtSocket, policy: { ...POLICY, port }, browserName: 'SimKit', version: 'test' });
      ext.subscribe(({ consent }) => { if (consent) void ext!.answerConsent(consent.requestId, 'once'); });
      await ext.connect(code); await waitFor(() => ext!.status().paired); await ext.share(1);
      setCompanionToolDeps({ home: () => ctx.universeRoot });
      const fill = COMPANION_BROWSER_RUNTIMES.find(r => r.id === 'companion_browser_fill_credential')!;
      const rotate = async () => { const result = await fill.run({ tabId: 1, rotate: true, submit: true }, { surface: 'mcp' }) as Record<string, unknown>; results.push(result); return result; };
      const first = await rotate();
      const candidateLength = inputs[1]!.value.length;
      if (await getSecretAsync(id) !== previous) return simWorldFailure('Expected the old sign-in before confirmation; observed a changed sign-in.');
      const marker = await getSecretAsync(`${id}:pending`);
      const row = marker && await getSecretAsync(marker);
      const recovery = row && JSON.parse(row) as { previous?: string; next?: string };
      if (!recovery || recovery.previous !== previous || recovery.next !== inputs[1]!.value) return simWorldFailure('Expected both submitted values in recovery; observed a missing or mismatched recovery record.');
      if (JSON.stringify({ results, logs }).includes(previous) || (inputs[1]!.value && JSON.stringify({ results, logs }).includes(inputs[1]!.value))) return simWorldFailure('Expected no credentials in tool output or logs; observed a credential.');
      // source: graphs/policies/browser-new-password.yaml
      if (candidateLength > 16) return simWorldFailure(`Expected a candidate within 16 characters; observed length ${candidateLength}.`, 'candidate exceeds site limit');
      if (!first.ok || !first.submitted || changes !== 1 || !accepted) return simWorldFailure(`Expected one successful submission; observed ${changes} accepted submissions.`);
      const settled = await rotate();
      if (!settled.ok || settled.rotation !== 'accepted' || await getSecretAsync(id) !== accepted) return simWorldFailure('Expected confirmed candidate to become the saved sign-in; observed a different outcome.');
      ctx.recorder.event('rotation-limit', { candidateWithinLimit: true, submitted: true, confirmed: true });
      return { ok: true };
    } catch {
      return simWorldFailure('Expected rotation through the extension tool; observed an unexpected failure.');
    } finally {
      await ext?.stop(); hub.stop(); setCompanionToolDeps(null); dom.window.close(); useBackend(backend);
      if (prior) setElanousConfigDir(prior, source); else resetElanousConfigDir();
    }
  },
}];
