// Synthetic site/device inputs enter the shipped CLI, BrowserPane, vault and fleet graph.
// This proves the rehearsal path, not that a physical signed installation was tested.
import { Command } from 'commander';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { JSDOM } from 'jsdom';
import facts from '../../worlds/browser-fleet-facts.yaml';
import limits from '../../../../graphs/policies/browser-real-device.yaml';
import { version } from '../../../../package.json';
import type { BridgeAction } from '../../../../apps/desktop/src/browser-bridge.js';
import { FakeWc, rig } from '../../../../apps/desktop/src/browser-pane-test-fixture.js';
import { parseBindings, secretRef } from '../../../../apps/desktop/src/browser-vault-handles.js';
import { registerDesktopVerbs } from '../../../cli/browser-door.js';
import { registerDeviceLane } from '../../../cli/browser-device-lane.js';
import { getElanousConfigDirOverride, getElanousConfigDirOverrideSource, resetElanousConfigDir, setElanousConfigDir } from '../../../elanous-config-dir.js';
import { currentBackendId, getSecretAsync, setSecretAsync, useBackend } from '../../../nexus/config/secrets/index.js';
import { setDesktopBrowserDeps } from '../../../tool-runtime/desktop-browser-runtimes.js';
import { parseBrowserFleetPolicy, runBrowserFleet } from '../../../nexus/worker-registry/browser-fleet.js';
import { createRemoteBrowserRunner } from '../../../nexus/worker-registry/browser-fleet-remote.js';
import { createBrowserLedger } from '../../../nexus/worker-registry/browser-providers.js';
import { WorkerRegistryStore } from '../../../nexus/worker-registry/store.js';
import type { SimWorldScenario } from '../types.js';

const world = facts as { browser_hosts: string[]; document_origin: string };
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64');
const check = (ok: unknown, message: string) => { if (!ok) throw Error(message); };

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'BROWSER-SCENE-A-SIM-GREEN',
  title: 'Login, issue a key and save its handle with recoverable rehearsal evidence',
  async run(ctx) {
    const home = join(ctx.universeRoot, 'scene-a');
    mkdirSync(home, { recursive: true });
    const previous = getElanousConfigDirOverride(), source = getElanousConfigDirOverrideSource(), backend = currentBackendId();
    const store = new WorkerRegistryStore(join(home, 'workers.sqlite'));
    const { pane, views, logs } = rig({ home });
    const url = new URL('/login', world.document_origin).href;
    const host = new URL(url).hostname;
    const passwordName = `site:${host}:password`, keyName = `site:${host}:API_KEY`;
    const password = `synthetic-password-${ctx.seed}`, token = `synthetic-issued-key-${ctx.seed}`;
    const dom = new JSDOM('<input id="login" type="password"><button id="issue">Issue key</button><code id="key"></code>', { url, runScripts: 'outside-only' });
    const field = dom.window.document.querySelector('input')!;
    const key = dom.window.document.querySelector('code')!;
    let signedIn = false;
    field.oninput = () => { signedIn = field.value === password; };
    dom.window.document.querySelector('button')!.onclick = () => { if (signedIn) key.textContent = token; };
    const output: unknown[] = [], audit: unknown[] = [], commands: string[] = [];
    let launch = '00000000-0000-4000-8000-000000000001';
    const metadata = () => ({ packaged: true, version, platform: 'darwin', device: 'a'.repeat(64), launch });
    async function cli(args: string[]) {
      const program = new Command();
      let result: Record<string, any> = {}, code = 0;
      const log = (s: string) => { result = JSON.parse(s); output.push(result); };
      const exit = (n: number) => { code = n; };
      registerDesktopVerbs(program, log, exit, {});
      registerDeviceLane(program, log, exit);
      await program.parseAsync(args, { from: 'user' });
      return { result, code };
    }
    async function verb(name: string, args: Record<string, unknown>) {
      commands.push(name);
      return cli([name, '--json', '--args', JSON.stringify(args)]);
    }
    const metrics = join(home, 'metrics.json'), ledger = join(home, 'receipts.jsonl');
    const recording = join(home, 'masked-recording.png');
    const capture = () => verb('capture_secret', { ...secretRef(keyName), selector: '#key' });
    const rows = () => readFileSync(ledger, 'utf8').trim().split('\n').map(l => JSON.parse(l));
    const record = (file: string, backup?: string) => cli(['device-lane', 'record', file, '--scene', 'A', '--metrics', metrics,
      '--signature-verified', ...(backup ? ['--recording', backup] : [])]);
    try {
      setElanousConfigDir(home);
      useBackend('file');
      await setSecretAsync(passwordName, password);
      const policy = pane['policy'];
      Object.assign(pane, { policy: { ...policy, credentials: { ...policy.credentials, handles: parseBindings([
        { url, operation: 'fill', name: passwordName, selector: '#login' },
        { url, operation: 'capture', name: keyName, selector: '#key' },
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
        audit: event => { audit.push(event); },
        fetchImpl: async (path, init) => {
          const action = new URL(String(path)).pathname.split('/').at(-1)!;
          const args = JSON.parse(String(init.body));
          if (action === 'state' && args.rehearsal) return Response.json({ ok: true, ...metadata() });
          try { return Response.json({ ok: true, ...await pane.bridgeStep(action as BridgeAction, args) }); }
          catch { return Response.json({ ok: false, code: 'scene-step-refused' }); }
        },
      });
      ctx.recorder.step('Start Scene A; recover an unavailable world-fact host');
      const attempted: string[] = [];
      const remoteRunner = createRemoteBrowserRunner({ store, connect(candidate) {
        attempted.push(candidate);
        if (candidate === world.browser_hosts[0]) throw Error('Synthetic host unavailable');
        async function* events() {
          const started = performance.now();
          check((await verb('open', { url })).code === 0, 'Browser did not open');
          views[1]!.wall.passwordFields = 1;
          check((await verb('fill_credential', { ...secretRef(passwordName), selector: '#login' })).code === 0 && signedIn,
            'Authorized fill did not log in to the synthetic site');
          // A synthetic site click issues a key only after the real fill event authenticated it.
          dom.window.document.querySelector('button')!.click();
          check(key.textContent === token, 'Key issuance before capture failed');
          check((await capture()).code === 0 && key.hidden && await getSecretAsync(keyName) === token,
            'Capture did not hide the key and store the exact value in the vault');
          const seconds = Math.ceil((performance.now() - started) / 1000);
          const vaultAudit = readFileSync(join(home, '.elanous/desktop/browser-vault.jsonl'), 'utf8');
          check(![password, token].some(secret => JSON.stringify({ output, logs, audit, vaultAudit }).includes(secret)),
            'A canary escaped into observable output');
          check(JSON.parse(vaultAudit.trim().split('\n').at(-1)!).operation === 'capture', 'Capture audit is missing');
          writeFileSync(metrics, JSON.stringify({ completed: true, canaries: 0, seconds, taps: 0, handleVerified: true }));
          // Masked synthetic recorder output; physical recording validity remains a device rehearsal responsibility.
          writeFileSync(recording, PNG);
          check((await record(ledger, recording)).code === 0 && rows().length === 1, 'Expected exactly one Scene A receipt');
          check(rows()[0].recording && rows()[0].seconds <= limits.A.seconds, 'Missing backup or Scene A exceeded its budget');
          yield { type: 'result', result: { ok: true, summary: 'Saved and verified; handle only', artifacts: [{ path: recording }] } } as const;
        }
        return { events: events(), inbox() {} };
      } });
      const fleet = await runBrowserFleet({ store, remoteRunner, ledger: createBrowserLedger(join(home, 'fleet')),
        drivers: {}, visits: [{ url }], hosts: world.browser_hosts, runId: `scene-a-${ctx.seed}`,
        localMemoryMb: () => parseBrowserFleetPolicy().localMemoryBudgetMb });
      check(fleet.ok && attempted.length === 2 && attempted[1] === world.browser_hosts[1] && fleet.autopsies.length === 1,
        `The failed host was not replaced by the next world-fact host: ${fleet.autopsies.at(-1)?.reason ?? 'missing attempt'}`);
      check(commands.join(',') === 'open,fill_credential,capture_secret', 'Unexpected Scene A command sequence');
      ctx.recorder.event('browser.scene-a.receipt', { count: rows().length, handleOnly: true, recoveredHosts: fleet.autopsies.length });

      ctx.recorder.step('Restart with a lost site session; capture and receipt must be RED');
      launch = '00000000-0000-4000-8000-000000000002';
      signedIn = false;
      field.value = '';
      key.textContent = '';
      key.hidden = false;
      dom.window.document.querySelector('button')!.click();
      const lost = await capture();
      check(lost.code !== 0 && await getSecretAsync(keyName) === token, 'Lost session overwrote a verified vault key');
      writeFileSync(metrics, JSON.stringify({ completed: lost.code === 0, canaries: 0, seconds: 1, taps: 0, handleVerified: false }));
      check((await record(ledger)).code !== 0 && rows().at(-1).completed === false, 'Lost session produced a GREEN receipt');
      const lostGate = await cli(['device-lane', 'gate', ledger]);
      check(lostGate.result.matrix.some((r: any) => r.scene === 'A' && r.platform === 'darwin' && r.reason === 'Scene incomplete'),
        'Restart failure did not reset the rehearsal streak');

      ctx.recorder.step('Recording failure cannot become a backed-up rehearsal');
      writeFileSync(metrics, JSON.stringify({ completed: true, canaries: 0, seconds: 1, taps: 0, handleVerified: true }));
      const before = rows().length;
      check((await record(ledger, join(home, 'missing-recording'))).code !== 0 && rows().length === before,
        'Missing recording was accepted as backed-up evidence');
      // Feed the CLI enough synthetic successful attempts to isolate the missing-backup gate.
      const noBackup = join(home, 'no-backup.jsonl');
      for (let i = 0; i < limits.consecutive; i++) {
        launch = `00000000-0000-4000-8000-${String(i).padStart(12, '0')}`;
        check((await record(noBackup)).code === 0, 'Synthetic no-backup attempt was not recorded');
      }
      const backupGate = await cli(['device-lane', 'gate', noBackup]);
      check(backupGate.result.matrix.some((r: any) => r.scene === 'A' && r.platform === 'darwin' && r.reason === 'Back up a recording'),
        'A complete streak without backup did not stay RED');
      ctx.recorder.event('browser.scene-a.edges', { lostSession: 'red', missingRecording: 'red', noBackup: 'red' });
      return { ok: true };
    } catch (error) {
      // Do not echo device errors, page contents or secrets into the scene receipt.
      return { ok: false, diff: error instanceof Error ? error.message : 'Scene A failed' };
    } finally {
      setDesktopBrowserDeps(null);
      FakeWc.hook = null;
      dom.window.close();
      store.close();
      useBackend(backend);
      if (previous) setElanousConfigDir(previous, source); else resetElanousConfigDir();
    }
  },
}];
