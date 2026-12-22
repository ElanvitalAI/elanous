// Real CLI → tool runtime → BrowserPane → isolated-world JS and vault.
// JSDOM models DOM surfaces, not Chromium pixels/OCR or physical recordings.
import { Command } from 'commander';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { JSDOM } from 'jsdom';
import facts from '../../worlds/browser-fleet-facts.yaml';
import { FakeWc, rig } from '../../../../apps/desktop/src/browser-pane-test-fixture.js';
import { parseBindings } from '../../../../apps/desktop/src/browser-vault-handles.js';
import type { BridgeAction } from '../../../../apps/desktop/src/browser-bridge.js';
import { registerDesktopVerbs } from '../../../cli/browser-door.js';
import { setDesktopBrowserDeps } from '../../../tool-runtime/desktop-browser-runtimes.js';
import { getElanousConfigDirOverride, getElanousConfigDirOverrideSource, resetElanousConfigDir, setElanousConfigDir } from '../../../elanous-config-dir.js';
import { currentBackendId, getSecretAsync, setSecretAsync, useBackend } from '../../../nexus/config/secrets/index.js';
import type { SimWorldScenario } from '../types.js';

const check = (ok: unknown, message: string) => { if (!ok) throw Error(message); };
const cases = ['surfaces', 'repaint', 'origin'] as const;
export const simWorldScenarios: readonly SimWorldScenario[] = cases.map(scene => ({
  id: `BROWSER-CAPTURE-SECRET-MASK-${scene}`,
  title: `Capture masking: ${scene}`,
  async run(ctx) {
    const previous = getElanousConfigDirOverride(), source = getElanousConfigDirOverrideSource(), backend = currentBackendId();
    const oldHook = FakeWc.hook;
    const url = new URL('/login', facts.document_origin).href, host = new URL(url).hostname;
    const name = `site:${host}:API_KEY`, passwordName = `site:${host}:password`;
    const token = `synthetic-issued-canary-${ctx.seed}`, password = `synthetic-password-${ctx.seed}`;
    const dom = new JSDOM('<style>[hidden] { display:block !important }</style><input id="login" type="password"><button>Issue</button><code id="key"></code><span id="copy"></span><input id="echo">', { url, runScripts: 'outside-only' });
    const parent = new JSDOM('', { url });
    const document = dom.window.document;
    const key = document.querySelector<HTMLElement>('#key')!;
    const login = document.querySelector<HTMLInputElement>('#login')!;
    const echo = document.querySelector<HTMLInputElement>('#echo')!;
    let signedIn = false;
    login.oninput = () => { signedIn = login.value === password; };
    document.querySelector('button')!.onclick = () => {
      if (!signedIn) return;
      key.replaceChildren(...[token.slice(0, 10), token.slice(10)].map(text => {
        const span = document.createElement('span'); span.textContent = text; return span;
      }));
      document.querySelector('#copy')!.textContent = token;
      echo.value = token;
      echo.setAttribute('value', token);
      key.title = token;
    };
    const { pane, views, logs } = rig({ home: ctx.universeRoot });
    const outputs: unknown[] = [], audit: unknown[] = [];
    async function cli(verb: string, args: Record<string, unknown>) {
      let code = 0;
      const program = new Command();
      registerDesktopVerbs(program, text => outputs.push(JSON.parse(text)), n => { code = n; }, {});
      await program.parseAsync([verb, '--json', '--args', JSON.stringify(args)], { from: 'user' });
      return code;
    }
    const capture = () => cli('capture_secret', { secretRef: name, selector: '#key' });
    try {
      setElanousConfigDir(ctx.universeRoot);
      useBackend('file');
      await setSecretAsync(passwordName, password);
      const policy = pane['policy'];
      Object.assign(pane, { policy: { ...policy, credentials: { ...policy.credentials, handles: parseBindings([
        { url, name: passwordName, selector: '#login', operation: 'fill' },
        { url, name, selector: '#key', operation: 'capture' },
      ]) } } });
      FakeWc.hook = (method, params) => {
        if (method === 'Page.getFrameTree') return { frameTree: { frame: { id: 'main' } } };
        if (method === 'Page.createIsolatedWorld') return { executionContextId: 1 };
        if (method === 'Runtime.callFunctionOn') {
          const fn = dom.window.eval('(' + params!.functionDeclaration + ')');
          if (typeof fn !== 'function') throw Error('Invalid CDP function');
          return { result: { value: fn(...(params!.arguments as { value: unknown }[]).map(a => a.value)) } };
        }
      };
      setDesktopBrowserDeps({
        readDir: () => ['browser-bridge.json'], readText: () => JSON.stringify({ port: 4321, token: 'synthetic-bridge' }),
        audit: row => { audit.push(row); },
        fetchImpl: async (path, init) => {
          try {
            const action = new URL(String(path)).pathname.split('/').at(-1)!;
            return Response.json({ ok: true, ...await pane.bridgeStep(action as BridgeAction, JSON.parse(String(init.body))) });
          } catch { return Response.json({ ok: false, code: 'refused' }); }
        },
      });
      ctx.recorder.step('Synthetic login and issuance through the product door');
      check(await cli('open', { url }) === 0, 'Open failed');
      views[1]!.wall.passwordFields = 1;
      check(await cli('fill_credential', { secretRef: passwordName, selector: '#login' }) === 0 && signedIn, 'Fill failed');
      document.querySelector('button')!.click();
      check(key.textContent === token, 'Issuance did not occur');
      if (scene === 'origin') {
        for (const next of [new URL('/outside-grant', url).href, new URL(url).href.replace(host, new URL(url).hostname + '.invalid')]) {
          dom.reconfigure({ url: next });
          check(await capture() !== 0, 'Redirect was accepted');
        }
        dom.reconfigure({ url, windowTop: parent.window });
        check(await capture() !== 0, 'Iframe was accepted');
        check(!await getSecretAsync(name), 'Denied capture wrote a vault value');
        dom.reconfigure({ windowTop: dom.window });
      }
      check(await capture() === 0 && await getSecretAsync(name) === token, 'Capture failed to preserve exact vault value');
      if (scene === 'repaint') {
        // A site rerender must not restore the key before the next paint.
        key.hidden = false;
        key.textContent = token;
        const copy = document.createElement('span');
        copy.textContent = token;
        document.body.append(copy);
        await new Promise(resolve => setTimeout(resolve, 0));
      } else {
        // After a successful capture, the pending value is dropped so an empty element is refused.
        check(await capture() !== 0, 'Empty element after successful capture was not refused');
      }
      const surfaces = [document.documentElement.outerHTML, document.body.textContent, echo.value, echo.defaultValue];
      check(!surfaces.some(text => text?.includes(token)), 'Captured canary remains in DOM/visible surface');
      for (const verb of ['snapshot', 'screenshot']) check(await cli(verb, {}) !== 0, 'Protected capture surface was released');
      const vaultAudit = readFileSync(join(ctx.universeRoot, '.elanous/desktop/browser-vault.jsonl'), 'utf8');
      check(![token, password].some(value => JSON.stringify({ outputs, logs, audit, vaultAudit }).includes(value)), 'Canary leaked to output or audit');
      ctx.recorder.event('browser.capture-mask', { scene, domCanaries: 0, outputCanaries: 0, vaultVerified: true, rasterMeasured: false });
      return { ok: true };
    } catch (error) {
      return { ok: false, diff: error instanceof Error ? error.message : 'Capture scene failed' };
    } finally {
      setDesktopBrowserDeps(null);
      FakeWc.hook = oldHook;
      dom.window.close();
      parent.window.close();
      useBackend(backend);
      if (previous) setElanousConfigDir(previous, source); else resetElanousConfigDir();
    }
  },
}));
