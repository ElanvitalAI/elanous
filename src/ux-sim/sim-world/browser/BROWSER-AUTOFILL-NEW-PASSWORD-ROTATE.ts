// Done-when: synthetic events at the real companion_browser_fill_credential entry point rotate a fake site's password once
// with vault-generated, stored, and handle-filled credentials, an updated vault version, and zero exposed values;
// cross-origin changes and non-allowlisted URLs reject injection; canary secrets in logs, snapshots, or recordings fail RED.
import { spawnSync } from 'node:child_process';
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { SIM_WORLD_RECORD_FILES } from '../recorder.js';
import { runSimWorlds } from '../kernel.js';
import { JSDOM } from 'jsdom';
import { CompanionHub } from '../../../browser-companion/hub.js';
import { createCompanion, ExtSocket, fakeChrome, POLICY, waitFor } from '../../../browser-companion/companion-scene-fixture.js';
import { COMPANION_BROWSER_RUNTIMES, setCompanionToolDeps } from '../../../tool-runtime/companion-browser-runtimes.js';
import { currentBackendId, useBackend, setSecretAsync, getSecretAsync, listSecretIdsAsync } from '../../../nexus/config/secrets/index.js';
import { getElanousConfigDirOverride, getElanousConfigDirOverrideSource, setElanousConfigDir, resetElanousConfigDir } from '../../../elanous-config-dir.js';
import { MASK_PASSWORD_VALUES } from '../../../browser-shared/site-credentials.js';
import { type SimWorldScenario } from '../types.js';

export function assertNoCanaryExposure(surfaces: { logs: readonly string[]; results: readonly unknown[]; snapshot: unknown; recorded: readonly unknown[] }, canaries: readonly string[]): void {
  const serialized = JSON.stringify(surfaces);
  for (const secret of canaries) {
    if (secret && serialized.includes(secret)) {
      throw new Error('Canary secret exposed in logs, snapshots, results, or recordings');
    }
  }
}

const innerId = 'PASSWORD-ROTATION-RECORDING-INNER';
const recordSecrets = new Map<number, string[]>();
const recordingFault = new Set<number>();

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'BROWSER-AUTOFILL-NEW-PASSWORD-ROTATE',
  title: 'Inspect the finalized password rotation recording',
  async run(ctx) {
    const root = join(ctx.universeRoot, 'recording-check');
    const pack = join(root, 'pack');
    try {
      // A canary in a finalized event must fail, clean up, and permit the same-process rerun below.
      if (!recordingFault.has(ctx.seed)) {
        recordingFault.add(ctx.seed);
        try {
          const failed = await simWorldScenarios[0]!.run(ctx);
          if (!failed || failed.ok !== false || !String(failed.diff).includes('Canary secret exposed')) {
            throw new Error('Finalized recording canary did not fail');
          }
        } finally { recordingFault.delete(ctx.seed); }
      }
      mkdirSync(pack, { recursive: true });
      writeFileSync(join(pack, 'sim-world-browser.yaml'), `schema: 1\nworld: browser\nscenarios:\n  - id: ${innerId}\n    module: src/ux-sim/sim-world/browser/BROWSER-AUTOFILL-NEW-PASSWORD-ROTATE.ts\n`);
      writeFileSync(join(pack, 'sim-world-expect.json'), JSON.stringify({ schema: 1, entries: { [`browser/${innerId}`]: { expect: 'green', greenSince: '2026-12-23', reason: 'Inspect finalized recording' } } }));
      const result = await runSimWorlds({ worldId: 'browser', only: innerId, engine: ctx.engine, seed: ctx.seed,
        runId: 'inner', stateRoot: root, packRoot: pack, expectBaseFile: null, isolate: 'inline' });
      const row = result.scenarios[0];
      if (result.scenarios.length !== 1 || row?.verdict !== 'pass') throw new Error(`Inner rotation failed: ${row?.diffFirstLine ?? 'missing verdict'}`);
      const canaries = recordSecrets.get(ctx.seed);
      if (!canaries || canaries.length !== 2) throw new Error('Rotation did not supply recording canaries');
      const files = SIM_WORLD_RECORD_FILES.map(file => readFileSync(join(row.dir, file), 'utf8'));
      assertNoCanaryExposure({ logs: [], results: [], snapshot: null, recorded: files }, canaries);
      // The outer kernel finalizes after run returns. Wrap its real finalizer so its own completed
      // artifact is checked too; report an unreadable or exposed artifact as a recorder failure.
      const finalize = ctx.recorder.finalize;
      ctx.recorder.finalize = verdict => {
        try {
          const written = finalize(verdict);
          if (!written.ok) return written;
          const outerFiles = SIM_WORLD_RECORD_FILES.map(file => readFileSync(join(written.dir, file), 'utf8'));
          assertNoCanaryExposure({ logs: [], results: [], snapshot: null, recorded: outerFiles }, canaries);
          return written;
        } catch {
          return { ok: false, dir: join(ctx.universeRoot, '..', '..', ctx.scenarioId), error: 'Finalized recording could not be read safely or exposed a canary' };
        } finally {
          ctx.recorder.finalize = finalize;
        }
      };
      return { ok: true };
    } catch (error) {
      return { ok: false, diff: String(error) };
    } finally {
      recordSecrets.delete(ctx.seed);
      rmSync(root, { recursive: true, force: true });
    }
  },
}, {
  id: innerId,
  title: 'Password rotation rotates fake site and vault with zero exposed values and origin/URL guards',
  async run(ctx) {
    if (process.platform === 'linux') {
      // Inside `unshare -rn` network-zero sandboxes, loopback starts DOWN; bring `lo` up inside the isolated namespace only.
      spawnSync('ip', ['link', 'set', 'lo', 'up'], { stdio: 'ignore' });
    }
    const host = `rotate-${ctx.seed}.invalid`, url = `https://${host}/password`;
    const id = `site:${host}:password`, previous = `private-old-${ctx.seed}`;
    const prior = getElanousConfigDirOverride(), source = getElanousConfigDirOverrideSource(), backend = currentBackendId();
    const logs: string[] = [], results: unknown[] = [], recorded: unknown[] = [];
    const dom = new JSDOM('<form><input type="password" autocomplete="current-password"><input type="password" autocomplete="new-password"><input type="password" autocomplete="new-password"><button>Change password</button></form>', { url, runScripts: 'outside-only' });
    const inputs = [...dom.window.document.querySelectorAll('input')];
    let sitePassword = previous, prompts = 0;
    const site = { changes: 0 };
    const settlePrompts: string[] = [];
    let navigateDuringConsent = false;
    dom.window.document.querySelector('form')!.addEventListener('submit', event => {
      event.preventDefault();
      if (inputs[0]!.value === sitePassword && inputs[1]!.value && inputs[1]!.value === inputs[2]!.value) {
        sitePassword = inputs[1]!.value;
        site.changes++;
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
        const fn = dom.window.eval('(' + params.functionDeclaration + ')');
        if (typeof fn !== 'function') throw new Error('Invalid page function');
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
      ext.subscribe(({ consent }) => {
        if (!consent) return;
        if (consent.message.includes('accept the new password')) {
          settlePrompts.push(consent.message);
          void ext!.answerConsent(consent.requestId, 'once');
          return;
        }
        prompts++;
        if (!consent.message.includes('Generate and save')) throw new Error('Wrong consent question');
        if (navigateDuringConsent) tabs[0]!.url = `https://other-${ctx.seed}.invalid/moved`;
        void ext!.answerConsent(consent.requestId, 'once');
      });
      await ext.connect(code); await waitFor(() => ext!.status().paired); await ext.share(1);
      setCompanionToolDeps({ home: () => ctx.universeRoot });
      const fill = COMPANION_BROWSER_RUNTIMES.find(r => r.id === 'companion_browser_fill_credential')!;
      const snapshotTool = COMPANION_BROWSER_RUNTIMES.find(r => r.id === 'companion_browser_snapshot')!;
      const rotate = async () => {
        const row = await fill.run({ tabId: 1, rotate: true, submit: true }, { surface: 'mcp' }) as Record<string, unknown>;
        results.push(row);
        return row;
      };

      // E1a: Origin change (redirect during consent) rejects injection.
      navigateDuringConsent = true;
      const originRedirect = await rotate();
      navigateDuringConsent = false;
      if (originRedirect.ok || site.changes !== 0 || await getSecretAsync(id) !== previous || inputs.some(i => i.value !== '')) {
        throw new Error('Cross-origin redirect during consent was not rejected');
      }
      tabs[0]!.url = url;

      // E1b: Origin mismatch (iframe/document host differs from tab host) rejects injection.
      dom.reconfigure({ url: `https://evil-${ctx.seed}.invalid/iframe` });
      const iframeMismatch = await rotate();
      if (iframeMismatch.ok || site.changes !== 0 || await getSecretAsync(id) !== previous || inputs.some(i => i.value !== '')) {
        throw new Error('Cross-origin iframe/document mismatch was not rejected');
      }
      dom.reconfigure({ url });

      // E1c: Non-allowlisted URL (plain http on non-local host and chrome://) rejects injection.
      for (const badUrl of [`http://${host}/password`, 'chrome://settings']) {
        tabs[0]!.url = badUrl;
        const badResult = await rotate();
        if (badResult.ok || site.changes !== 0 || await getSecretAsync(id) !== previous || inputs.some(i => i.value !== '')) {
          throw new Error(`Non-allowlisted URL was not rejected: ${badUrl}`);
        }
      }
      tabs[0]!.url = url;

      // C1 + U1: Happy-path rotation via companion_browser_fill_credential -> site changes once, vault updates, zero exposed values.
      const beforePrompts = prompts;
      const result = await rotate();
      if (!result.ok || !result.submitted || Number(site.changes) !== 1 || sitePassword === previous) {
        throw new Error('Fake site password rotation did not complete');
      }
      if (await getSecretAsync(id) !== previous || await getSecretAsync(`${id}:pending`) === undefined) {
        throw new Error('Saved sign-in changed before person confirmation');
      }
      const settled = await rotate();
      if (!settled.ok || settled.rotation !== 'accepted' || settlePrompts.length !== 1 || await getSecretAsync(`${id}:pending`) !== undefined) {
        throw new Error('Person confirmation did not settle the rotation');
      }
      const current = await getSecretAsync(id);
      const revisions = (await listSecretIdsAsync()).filter(key => key.startsWith(`${id}:revision:`));
      if (prompts !== beforePrompts + 1 || current !== sitePassword || current === previous || revisions.length !== 1) {
        throw new Error('Vault version or saved sign-in did not update with recovery revision');
      }
      const recovery = JSON.parse((await getSecretAsync(revisions[0]!))!) as { previous: string; next: string };
      if (recovery.previous !== previous || recovery.next !== current || result.revision !== revisions[0]) {
        throw new Error('Vault revision cannot recover both password versions');
      }
      if (inputs.some(input => !input.hasAttribute('data-elanous-credential'))) {
        throw new Error('Filled field is not masked');
      }
      const snapshot = await snapshotTool.run({ tabId: 1 }, { surface: 'mcp' });
      dom.window.eval(MASK_PASSWORD_VALUES);
      if (inputs.some(input => input.value !== '')) {
        throw new Error('Password field remained readable after masking');
      }
      const event = { changes: site.changes, revisions: revisions.length, originRejected: true, nonAllowlistedRejected: true, secretValues: 0 };
      recorded.push(event);
      assertNoCanaryExposure({ logs, results, snapshot, recorded }, [previous, sitePassword]);
      ctx.recorder.event('password-rotation', event);
      // Record the shipped entry's actual observable surfaces, then inspect the finalized files in the caller.
      ctx.recorder.event('password-rotation-surfaces', { logs, results, snapshot });
      if (recordingFault.has(ctx.seed)) ctx.recorder.event('synthetic-exposure', { value: previous });
      recordSecrets.set(ctx.seed, [previous, sitePassword]);
      return { ok: true };
    } catch (error) {
      return { ok: false, diff: String(error) };
    } finally {
      await ext?.stop(); hub.stop(); setCompanionToolDeps(null); dom.window.close(); useBackend(backend);
      if (prior) setElanousConfigDir(prior, source); else resetElanousConfigDir();
    }
  },
}];
