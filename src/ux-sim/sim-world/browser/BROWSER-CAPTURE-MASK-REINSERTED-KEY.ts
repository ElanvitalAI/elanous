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
import { setSecretFileSyncHooksForTest } from '../../../nexus/config/secrets/file-backend.js';
import type { SimWorldScenario } from '../types.js';

// The vault's own write path fails at its disk sync, on every host alike (a folder's mode stops neither root nor a write in place).
const diskFull = (on: boolean) => setSecretFileSyncHooksForTest(on ? { sync: () => { throw Object.assign(new Error('ENOSPC'), { code: 'ENOSPC' }); } } : null);
const check = (ok: unknown, message: string) => { if (!ok) throw Error(message); };
const wait = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));

const cases = [
  'core',
  'edge-prefix',
  'edge-nav',
  'edge-replace-text',
  'edge-after-success',
  'edge-expiry',
  'edge-pushstate',
  'edge-pushstate-return',
  'edge-retry-expiry',
  'edge-words-around',
  'edge-clean-failed',
  'edge-clean-then-write-failed',
] as const;
type Case = typeof cases[number];

function setupHarness(home: string, url: string, host: string, passwordName: string, name: string, token: string, password: string) {
  const dom = new JSDOM(
    '<style>[hidden] { display:block !important }</style>' +
    '<input id="login" type="password"><button>Issue</button>' +
    '<div id="holder"><code id="key"></code></div>' +
    '<p id="prefix-only"></p><input id="echo">',
    { url, runScripts: 'outside-only' },
  );
  const document = dom.window.document;
  const login = document.querySelector<HTMLInputElement>('#login')!;
  const echo = document.querySelector<HTMLInputElement>('#echo')!;
  let signedIn = false;
  login.oninput = () => { signedIn = login.value === password; };
  document.querySelector('button')!.onclick = () => {
    if (!signedIn) return;
    const key = document.querySelector<HTMLElement>('#key')!;
    key.replaceChildren(...[token.slice(0, 10), token.slice(10)].map(text => {
      const span = document.createElement('span'); span.textContent = text; return span;
    }));
  };
  const { pane, views, logs } = rig({ home });
  const outputs: unknown[] = [], audit: unknown[] = [];
  const policy = pane['policy'];
  Object.assign(pane, { policy: { ...policy, credentials: { ...policy.credentials, handles: parseBindings([
    { url, name: passwordName, selector: '#login', operation: 'fill' },
    { url, name, selector: '#key', operation: 'capture' },
  ]) } } });
  // The page and the capture script live in two worlds of one document: each has its own `history` object, both hear the browser's
  // «currententrychange» when the page changes its address.
  const page = dom.window as unknown as { history: History; navigation: EventTarget; Event: typeof Event; EventTarget: typeof EventTarget; eval(code: string): unknown };
  page.navigation = new page.EventTarget();
  const pagePush = page.history.pushState.bind(page.history);
  page.history.pushState = (...args) => { pagePush(...args); page.navigation.dispatchEvent(new page.Event('currententrychange')); };
  const isolatedHistory = { pushState: (...args: Parameters<History['pushState']>) => page.history.pushState(...args) };
  const fault = { clean: false };
  FakeWc.hook = (method, params) => {
    if (method === 'Page.getFrameTree') return { frameTree: { frame: { id: 'main' } } };
    if (method === 'Page.createIsolatedWorld') return { executionContextId: 1 };
    if (method === 'Runtime.callFunctionOn') {
      if (fault.clean && String(params!.functionDeclaration).includes('pending.delete(operation +')) return { result: {}, exceptionDetails: { text: 'synthetic' } };
      const fn = (page.eval('(function (history) { return (' + params!.functionDeclaration + ') })') as (h: unknown) => unknown)(isolatedHistory);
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
  async function cli(verb: string, args: Record<string, unknown>) {
    let code = 0;
    const program = new Command();
    registerDesktopVerbs(program, text => outputs.push(JSON.parse(text)), n => { code = n; }, {});
    await program.parseAsync([verb, '--json', '--args', JSON.stringify(args)], { from: 'user' });
    return code;
  }
  const capture = () => cli('capture_secret', { secretRef: name, selector: '#key' });
  return { dom, document, echo, views, logs, outputs, audit, cli, capture, fault, isSignedIn: () => signedIn };
}

export const simWorldScenarios: readonly SimWorldScenario[] = cases.map((scene: Case) => ({
  id: scene === 'core' ? 'BROWSER-CAPTURE-MASK-REINSERTED-KEY' : `BROWSER-CAPTURE-MASK-REINSERTED-KEY-${scene}`,
  title: `Capture mask reinserted key: ${scene}`,
  async run(ctx) {
    const previous = getElanousConfigDirOverride(), source = getElanousConfigDirOverrideSource(), backend = currentBackendId();
    const oldHook = FakeWc.hook;
    const url = new URL('/login', facts.document_origin).href, host = new URL(url).hostname;
    const name = `site:${host}:API_KEY`, passwordName = `site:${host}:password`;
    const token = `synthetic-issued-canary-${ctx.seed}`, password = `synthetic-password-${ctx.seed}`;
    let h: ReturnType<typeof setupHarness> | undefined;
    try {
      setElanousConfigDir(ctx.universeRoot);
      useBackend('file');
      await setSecretAsync(passwordName, password);
      h = setupHarness(ctx.universeRoot, url, host, passwordName, name, token, password);
      const { dom, document, echo, views, logs, outputs, audit, cli, capture, fault, isSignedIn } = h;

      ctx.recorder.step('Synthetic login and issuance through the product door');
      check(await cli('open', { url }) === 0, 'Open failed');
      views[1]!.wall.passwordFields = 1;
      check(await cli('fill_credential', { secretRef: passwordName, selector: '#login' }) === 0 && isSignedIn(), 'Fill failed');

      if (scene === 'core') {
        // C3: vault write fails, page replaces #key, retry stores exact original key.
        document.querySelector('button')!.click();
        check(document.querySelector('#key')!.textContent === token, 'Issuance did not occur');
        diskFull(true);
        try {
          check(await capture() !== 0, 'Vault fault should have failed first capture');
        } finally {
          diskFull(false);
        }
        check(!await getSecretAsync(name), 'Failed capture wrote a vault value');
        const oldKey = document.querySelector('#key')!;
        const replacement = document.createElement('code');
        replacement.id = 'key';
        oldKey.replaceWith(replacement);
        check(await capture() === 0 && await getSecretAsync(name) === token, 'C3: Retry after element replacement failed to store original key');

        // C1: page replaces #key with a new element whose key is split across several spans.
        const splitContainer = document.createElement('div');
        splitContainer.id = 'key';
        for (const chunk of [token.slice(0, 8), token.slice(8, 17), token.slice(17)]) {
          const span = document.createElement('span');
          span.textContent = chunk;
          splitContainer.append(span);
        }
        document.querySelector('#key')!.replaceWith(splitContainer);
        await wait(20);
        check(!document.body.textContent?.includes(token) && !document.documentElement.outerHTML.includes(token), 'C1: Replaced split-span element still shows plain key');

        // C2: page sets an existing input's .value by property assignment.
        echo.value = token;
        await wait(150);
        check(!echo.value.includes(token), 'C2: Input .value set by property still shows plain key');
      } else if (scene === 'edge-prefix') {
        // E1: page text that only shares a prefix with the key is left alone.
        const prefix = token.slice(0, -2);
        const prefixEl = document.querySelector<HTMLElement>('#prefix-only')!;
        prefixEl.textContent = prefix;
        document.querySelector('button')!.click();
        check(await capture() === 0 && await getSecretAsync(name) === token, 'Capture failed');
        prefixEl.textContent = token.slice(0, -1);
        await wait(80);
        check(prefixEl.textContent === token.slice(0, -1), 'E1: Prefix-only page text was altered');
        check(!document.body.textContent?.includes(token), 'Captured key remained in DOM');
      } else if (scene === 'edge-nav') {
        // E2: after navigation nothing keeps watching and the kept value is gone.
        document.querySelector('button')!.click();
        diskFull(true);
        try {
          check(await capture() !== 0, 'Vault fault should have failed first capture');
        } finally {
          diskFull(false);
        }
        const nextUrl = new URL('/after-nav', facts.document_origin).href;
        dom.reconfigure({ url: nextUrl });
        dom.window.dispatchEvent(new dom.window.Event('pagehide'));
        await wait(80);
        echo.value = token;
        const copy = document.createElement('span');
        copy.textContent = token;
        document.body.append(copy);
        await wait(120);
        check(echo.value === token && copy.textContent === token, 'E2: Watcher kept scrubbing after navigation');
        dom.reconfigure({ url });
        const emptyKey = document.createElement('code');
        emptyKey.id = 'key';
        document.querySelector('#key')!.replaceWith(emptyKey);
        check(await capture() !== 0 && !await getSecretAsync(name), 'E2: Kept retry value survived navigation');
      } else if (scene === 'edge-replace-text') {
        // Vault write fails, page replaces #key with placeholder text, retry must store original key.
        document.querySelector('button')!.click();
        diskFull(true);
        try {
          check(await capture() !== 0, 'Vault fault should have failed first capture');
        } finally {
          diskFull(false);
        }
        const replacement = document.createElement('code');
        replacement.id = 'key';
        replacement.textContent = 'Loading…';
        document.querySelector('#key')!.replaceWith(replacement);
        check(await capture() === 0 && await getSecretAsync(name) === token, 'Retry after text replacement stored placeholder instead of original key');
      } else if (scene === 'edge-after-success') {
        // After a successful capture, capturing an empty element must be refused.
        document.querySelector('button')!.click();
        check(await capture() === 0 && await getSecretAsync(name) === token, 'First capture failed');
        const emptyKey = document.createElement('code');
        emptyKey.id = 'key';
        document.querySelector('#key')!.replaceWith(emptyKey);
        check(await capture() !== 0, 'Empty element capture after success was not refused');
      } else if (scene === 'edge-expiry') {
        // After 30s expiry, values, pending, and observers are all cleared.
        let offsetMs = 0;
        const realNow = dom.window.Date.now;
        dom.window.Date.now = () => realNow() + offsetMs;
        document.querySelector('button')!.click();
        diskFull(true);
        try {
          check(await capture() !== 0, 'Vault fault should have failed first capture');
        } finally {
          diskFull(false);
        }
        const states = (dom.window as unknown as { __elanousCaptureState?: WeakMap<Document, { values: Map<string, number>; pending: Map<string, unknown>; observers: Map<string, MutationObserver>; stopped: boolean; timer: unknown }> }).__elanousCaptureState;
        const stateBefore = states?.get(document);
        check(stateBefore && stateBefore.values.size === 1 && stateBefore.pending.size === 1 && stateBefore.observers.size === 1, 'Expected active state before expiry');
        offsetMs = 31_000;
        await wait(80);
        check(!states?.get(document) && stateBefore!.stopped && stateBefore!.values.size === 0 && stateBefore!.pending.size === 0 && stateBefore!.observers.size === 0 && stateBefore!.timer === null, 'Expiry did not clear values, pending, and observers');
        echo.value = token;
        const copy = document.createElement('span');
        copy.textContent = token;
        document.body.append(copy);
        await wait(80);
        check(echo.value === token && copy.textContent === token, 'Watcher kept scrubbing after 30s expiry');
        const emptyKey = document.createElement('code');
        emptyKey.id = 'key';
        document.querySelector('#key')!.replaceWith(emptyKey);
        check(await capture() !== 0 && !await getSecretAsync(name), 'Pending value survived 30s expiry');
      } else if (scene === 'edge-pushstate') {
        // history.pushState inside the same document cleans up at the URL change itself.
        document.querySelector('button')!.click();
        diskFull(true);
        try {
          check(await capture() !== 0, 'Vault fault should have failed first capture');
        } finally {
          diskFull(false);
        }
        const states = (dom.window as unknown as { __elanousCaptureState?: WeakMap<Document, { values: Map<string, number>; pending: Map<string, unknown>; observers: Map<string, MutationObserver>; stopped: boolean }> }).__elanousCaptureState;
        const stateBefore = states?.get(document);
        check(stateBefore && stateBefore.pending.size === 1 && stateBefore.observers.size === 1, 'Expected active state before pushState');
        dom.window.history.pushState({}, '', '/after-push');
        check(!states?.get(document) && stateBefore!.stopped && stateBefore!.values.size === 0 && stateBefore!.pending.size === 0 && stateBefore!.observers.size === 0, 'pushState did not immediately clear watch and pending');
        echo.value = token;
        const copy = document.createElement('span');
        copy.textContent = token;
        document.body.append(copy);
        await wait(80);
        check(echo.value === token && copy.textContent === token, 'Watcher kept scrubbing after pushState');
      } else if (scene === 'edge-retry-expiry') {
        // A second failed try does not make the page keep the key longer: everything of it ends 30 s after the first try.
        type Kept = { pending: Map<string, unknown>; values: Map<string, number>; observers: Map<string, unknown>; stopped: boolean };
        const page = dom.window as unknown as { __elanousCaptureState?: WeakMap<Document, Kept> };
        let first: Kept | undefined, offsetMs = 0;
        const realNow = dom.window.Date.now;
        dom.window.Date.now = () => realNow() + offsetMs;
        document.querySelector('button')!.click();
        diskFull(true);
        try {
          check(await capture() !== 0, 'Vault fault should have failed first capture');
          first = page.__elanousCaptureState?.get(document);
          check(first && first.values.size === 1, 'The failed capture kept nothing for the retry');
          offsetMs = 20_000;
          check(await capture() !== 0, 'Vault fault should have failed the retry');
        } finally { diskFull(false); }
        offsetMs = 31_000;
        await wait(120);
        const kept = page.__elanousCaptureState?.get(document);
        check(!kept && first!.stopped && first!.pending.size + first!.values.size + first!.observers.size === 0, 'The kept key outlived its 30 s because of the retry');
      } else if (scene === 'edge-words-around') {
        // The page puts the key back inside a sentence: the words stay readable, the key does not.
        document.querySelector('button')!.click();
        diskFull(true);
        try { check(await capture() !== 0, 'Vault fault should have failed first capture'); } finally { diskFull(false); }
        const sentence = document.createElement('code');
        sentence.id = 'key';
        sentence.textContent = `Your key: ${token} (shown once)`;
        document.querySelector('#key')!.replaceWith(sentence);
        check(await capture() === 0 && await getSecretAsync(name) === token, 'Retry inside a sentence did not store the original key');
        check(!sentence.hasAttribute('hidden') && sentence.textContent === 'Your key:  (shown once)', 'The words around the key were hidden');
      } else if (scene === 'edge-clean-failed' || scene === 'edge-clean-then-write-failed') {
        // The key is in the vault but the page clean-up failed: the next capture stores what the page shows now, not the old key. When
        // writing that new key fails too, its retry still stores it, although the page no longer shows it.
        document.querySelector('button')!.click();
        fault.clean = true;
        check(await capture() === 0 && await getSecretAsync(name) === token, 'First capture failed');
        fault.clean = false;
        const second = `second-key-${ctx.seed}`, fresh = document.createElement('code');
        fresh.id = 'key';
        fresh.textContent = second;
        document.querySelector('#key')!.replaceWith(fresh);
        if (scene === 'edge-clean-then-write-failed') {
          diskFull(true);
          try { check(await capture() !== 0 && await capture() !== 0, 'Vault fault should have failed the second key twice'); } finally { diskFull(false); }
          check(!document.documentElement.outerHTML.includes(second), 'The second key stayed on the page');
        }
        check(await capture() === 0 && await getSecretAsync(name) === second, 'The next capture did not store the new key');
      } else {
        // history.pushState to another URL and immediate return still cleans up watch and pending.
        document.querySelector('button')!.click();
        diskFull(true);
        try {
          check(await capture() !== 0, 'Vault fault should have failed first capture');
        } finally {
          diskFull(false);
        }
        const states = (dom.window as unknown as { __elanousCaptureState?: WeakMap<Document, { values: Map<string, number>; pending: Map<string, unknown>; observers: Map<string, MutationObserver>; stopped: boolean }> }).__elanousCaptureState;
        const stateBefore = states?.get(document);
        dom.window.history.pushState({}, '', '/after-push');
        dom.window.history.pushState({}, '', url);
        check(!states?.get(document) && stateBefore!.stopped && stateBefore!.values.size === 0 && stateBefore!.pending.size === 0 && stateBefore!.observers.size === 0, 'pushState + immediate return skipped cleanup');
        const emptyKey = document.createElement('code');
        emptyKey.id = 'key';
        document.querySelector('#key')!.replaceWith(emptyKey);
        check(await capture() !== 0 && !await getSecretAsync(name), 'Pending value survived pushState + immediate return');
        echo.value = token;
        const copy = document.createElement('span');
        copy.textContent = token;
        document.body.append(copy);
        await wait(80);
        check(echo.value === token && copy.textContent === token, 'Watcher kept scrubbing after pushState + immediate return');
      }

      const vaultAudit = readFileSync(join(ctx.universeRoot, '.elanous/desktop/browser-vault.jsonl'), 'utf8');
      check(![token, password].some(v => JSON.stringify({ outputs, logs, audit, vaultAudit }).includes(v)), 'Canary leaked to output or audit');
      ctx.recorder.event('browser.capture-mask-reinserted', { scene, domCanaries: 0, outputCanaries: 0 });
      return { ok: true };
    } catch (error) {
      return { ok: false, diff: error instanceof Error ? error.message : 'Capture reinserted key scene failed' };
    } finally {
      diskFull(false);
      setDesktopBrowserDeps(null);
      FakeWc.hook = oldHook;
      h?.dom.window.close();
      useBackend(backend);
      if (previous) setElanousConfigDir(previous, source); else resetElanousConfigDir();
    }
  },
}));
