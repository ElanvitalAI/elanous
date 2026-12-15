// ATELIER-CODE-ENTRY-BUNDLE-PARTIAL-SAVE — real Atelier shell + first-run session + code-benefits + client.redeemCode
// against an in-memory real relay (GrantStore + makeLlmRelay + makeGrantRelay + createClassCode via Bun.serve).
// Proves: mid-redeem seat file corruption fails atomically (0 seats kept, 2 released, code window reopens on restart),
// retry recovers the exact same seats via the pending redeemKey with 0 LLM seats taken and skipped_llm displayed,
// re-entering the code via menu makes 0 relay calls, and another Elanous desktop install without want gets the LLM seat
// while Atelier's device seat file stays byte-identical (0 already-redeemed).
import { EventEmitter, once } from 'node:events';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { JSDOM } from 'jsdom';
import product from '../../../../graphs/policies/atelier-product.yaml';
import { startAtelierApp, type AtelierShellDeps } from '../../../../apps/desktop/src/atelier-app/app-shell.js';
import { renderClassCode } from '../../../../apps/desktop/src/atelier-app/first-run-renderer.js';
import { CODES_LIST_CHANNEL, redeemWithBenefits } from '../../../../apps/desktop/src/credit-redeem/code-benefits.js';
import { grantSeatsFile } from '../../../../apps/desktop/src/credit-redeem/grant-screen.js';
import type { GrantBridge } from '../../../../apps/desktop/src/credit-redeem/renderer.js';
import { ClassBundles, classCreditSpecs } from '../../../kit/compute-grant/class-bundle.js';
import { createClassCode } from '../../../kit/compute-grant/cli.js';
import { deviceSeatsFile, readSeats } from '../../../kit/compute-grant/client.js';
import { codexConfigPath, codexEnvPath } from '../../../kit/compute-grant/codex-setup.js';
import type { LlmKeysClient, ProviderKeyInfo } from '../../../kit/compute-grant/llm-keys.js';
import { makeLlmRelay } from '../../../kit/compute-grant/llm-relay.js';
import { loadGrantPolicy } from '../../../kit/compute-grant/policy.js';
import { makeGrantRelay, type GrantAuditRow } from '../../../kit/compute-grant/relay.js';
import { GrantStore } from '../../../kit/compute-grant/store.js';
import type { SimWorldScenario } from '../types.js';

type Check = (name: string, actual: unknown, expected: unknown) => void;

async function exercise(check: Check, seed: number) {
  const root = mkdtempSync(join(tmpdir(), 'atelier-bundle-partial-'));
  const home = join(root, 'home');
  const userData = join(root, 'userdata');
  const env = { CODEX_HOME: join(root, 'codex') };
  const config = codexConfigPath(home, env);
  const dotenv = codexEnvPath(home, env);
  mkdirSync(env.CODEX_HOME, { recursive: true });
  writeFileSync(config, '\uFEFFmodel = "existing"\r\n');
  writeFileSync(dotenv, '# existing settings\r\n');
  const codexSnapshot = [readFileSync(config), readFileSync(dotenv)];
  const atelierSeatsPath = deviceSeatsFile(home);

  const shipped = loadGrantPolicy();
  const expiresAt = new Date(Date.UTC(2099, seed, 1, 12, 0, 0)).toISOString();
  const now = () => new Date(Date.UTC(2099, seed, 1, 0, 0, 0));
  const store = new GrantStore(':memory:', now);
  const keys = new Map<string, ProviderKeyInfo>();
  const keysClient: LlmKeysClient = {
    async create(key) {
      const hash = `synthetic-${keys.size}`;
      keys.set(hash, { ...key, hash, disabled: false, usageUsd: 0 });
      return { hash, key: hash };
    },
    async list() { return [...keys.values()]; },
    async get(hash) { return keys.get(hash) ?? null; },
    async disable(hash) { keys.get(hash)!.disabled = true; },
    async enable(hash) { keys.get(hash)!.disabled = false; },
  };
  const audits: GrantAuditRow[] = [];
  const llmRelay = makeLlmRelay({
    store,
    policy: () => shipped,
    llmKeysFor: async () => keysClient,
    record() {},
    now: () => now().getTime(),
  });
  const relay = makeGrantRelay({
    store,
    policy: () => shipped,
    adapters: {},
    keyFor: async () => null,
    peer: () => 'test-student',
    record(row) { audits.push(row); },
    llmKeysFor: async () => keysClient,
    llm: llmRelay,
    now: () => now().getTime(),
  });
  const llmProvider = 'openrouter-relay';
  const spec = shipped.llmKeys[llmProvider]!;
  // 출처: 내부 문서 `COMPUTE-GRANT` §9j sim fixture — 3 seats (Atelier + Desktop + spare) · LLM 1 + credits 2
  const made = createClassCode(store, shipped, spec, {
    label: 'Nurion Class',
    provider: llmProvider,
    secretRef: spec.managementSecret,
    budgetMicros: spec.maxPerSeatMicros * 3,
    perSeatMicros: spec.maxPerSeatMicros,
    expiresAt,
    validFrom: null,
    keyPrefix: spec.keyNamePrefix,
    workspace: spec.workspace,
  }, 3, classCreditSpecs('meshy,runpod', shipped));
  if (!made.ok || !made.code) throw new Error('class did not issue a code');
  const code = made.code;
  const members = new ClassBundles(store).members(code);
  const grantIds = [made.grant.id, ...members.map(m => m.grant_id)];
  const liveSeatCounts = () => grantIds.map(g => store.seats(g).filter(s => !s.released_at).length);

  let redeems = 0;
  let lastWant: unknown;
  let corruptNextRedeem = true;
  let savedSeatBytes: Buffer | undefined;
  let firstIssuedSeats: string[] = [];

  const server = Bun.serve({
    hostname: '127.0.0.1',
    port: 0,
    async fetch(request) {
      const url = new URL(request.url);
      if (url.pathname === '/v1/grant/redeem' && request.method === 'POST') {
        const raw = await request.text();
        const body = JSON.parse(raw) as { want?: string[] };
        redeems++;
        lastWant = body.want;
        const response = await relay.handle(new Request(request.url, { method: 'POST', headers: request.headers, body: raw }));
        if (corruptNextRedeem && response.ok) {
          corruptNextRedeem = false;
          const payload = await response.clone().json() as { seats?: Array<{ seat: string }> };
          firstIssuedSeats = (payload.seats ?? []).map(s => s.seat);
          savedSeatBytes = readFileSync(atelierSeatsPath);
          writeFileSync(atelierSeatsPath, '{corrupt');
        }
        return response;
      }
      return relay.handle(request);
    },
  });

  const appPath = join(import.meta.dir, '../../../../apps/desktop');
  const codePage = join(appPath, 'src/atelier-app/first-run.html');
  const studioPage = join(appPath, 'src/booth-studio/booth-studio.html');
  const loaded: string[] = [];
  const windows: WindowDouble[] = [];
  class WindowDouble extends EventEmitter {
    readonly webContents = Object.assign(new EventEmitter(), {
      session: new EventEmitter(), setWindowOpenHandler: () => undefined, isLoadingMainFrame: () => false,
    });
    destroyed = false;
    async loadFile(path: string) {
      readFileSync(path);
      loaded.push(path);
      windows.push(this);
      this.webContents.emit('did-finish-load');
    }
    isDestroyed() { return this.destroyed; }
    close() {
      this.emit('close');
      this.destroyed = true;
      this.emit('closed');
    }
  }

  let menu: Parameters<AtelierShellDeps['setMenu']>[0] = [];
  type Handler = (event: { sender: WindowDouble['webContents'] }, ...args: unknown[]) => unknown;
  let handlers: Map<string, Handler>;
  const boot = () => {
    handlers = new Map();
    return startAtelierApp({
      app: {
        requestSingleInstanceLock: () => true, whenReady: async () => undefined,
        on: () => undefined, setName: () => undefined, setAboutPanelOptions: () => undefined,
        quit: () => undefined, getAppPath: () => appPath, getLocale: () => 'en',
        getPath: (name: string) => name === 'userData' ? userData : root,
      },
      BrowserWindow: WindowDouble,
      dialog: { showMessageBox: async () => undefined },
      ipcMain: { handle: (channel: string, handler: Handler) => handlers.set(channel, handler) },
      Menu: { buildFromTemplate: (items: typeof menu) => items, setApplicationMenu: (items: typeof menu) => { menu = items; } },
    } as unknown as Parameters<typeof startAtelierApp>[0], {
      platform: 'win32', args: [], isolatedUserData: home,
      benefitContext: { codex: { home, env, platform: process.platform } },
    });
  };
  const invoke = <T>(win: WindowDouble, channel: string, ...args: unknown[]) =>
    handlers.get(channel)!({ sender: win.webContents }, ...args) as T;
  const submitOnce = async (win: WindowDouble, input: string) => {
    const { window } = new JSDOM(readFileSync(codePage, 'utf8'), { url: 'https://fixture.test/?mode=start&locale=en' });
    const bridge: GrantBridge = {
      preview: c => invoke<ReturnType<GrantBridge['preview']>>(win, 'elanous:grant:preview', c, server.url.origin),
      accept: c => invoke<ReturnType<GrantBridge['accept']>>(win, 'elanous:grant:accept', c, server.url.origin),
      onGrantLink() {},
    };
    renderClassCode(bridge, window.document);
    const form = window.document.querySelector<HTMLFormElement>('#entry')!;
    const button = window.document.querySelector<HTMLButtonElement>('#apply')!;
    const originalSubmit = form.onsubmit!;
    let submit: unknown;
    form.onsubmit = event => { submit = originalSubmit.call(form, event); };
    window.document.querySelector<HTMLInputElement>('#code')!.value = input;
    try {
      button.click();
      await submit;
      const el = window.document.querySelector<HTMLElement>('#message')!;
      return { text: el.textContent ?? '', error: el.dataset.error === 'true' };
    } finally { window.close(); }
  };

  try {
    // 1. First launch → code window
    await boot();
    check('first launch opens code window', loaded, [codePage]);
    let codeWindow = windows.at(-1)!;

    // 2. Apply while relay handler snapshots & corrupts the seat file → atomic save fails, 0 seats kept, 0 live on relay
    const failed = await submitOnce(codeWindow, code);
    check('failed save shows error line', [failed.error, failed.text.length > 0], [true, true]);
    check('Atelier requested want credits only', lastWant, ['credits']);
    check('failed save leaves zero seats locally', readSeats(atelierSeatsPath), []);
    check('failed save hands all seats back on relay', liveSeatCounts(), [0, 0, 0]);
    check('code window stays open after failed save', codeWindow.isDestroyed(), false);

    // 3. Restore pending bytes (with redeemKey) & restart → code window opens again
    writeFileSync(atelierSeatsPath, savedSeatBytes!);
    await boot();
    check('restart after failed save reopens code window', loaded, [codePage, codePage]);
    codeWindow = windows.at(-1)!;

    // 4. Retry Apply → 1 redeem, 2 credit seats with same seat ids, 0 LLM seats on relay, skipped_llm shown
    const beforeRetry = redeems;
    const retry = await submitOnce(codeWindow, code);
    check('retry redeems once and shows skipped LLM line',
      [redeems - beforeRetry, retry.error, retry.text.includes(product.code_entry.words.en.skipped_llm)],
      [1, false, true]);
    const stored = readSeats(atelierSeatsPath);
    check('retry persists both credit seats with same seat ids',
      [stored.map(s => s.benefit?.kind), stored.map(s => s.seat)],
      [['credits', 'credits'], firstIssuedSeats]);
    check('relay holds zero LLM seats and two credit seats', liveSeatCounts(), [0, 1, 1]);
    check('Atelier Codex files untouched', [config, dotenv].every((p, i) => readFileSync(p).equals(codexSnapshot[i]!)), true);
    check('code window lists both applied credits', (invoke<Array<{ grant: string }>>(codeWindow, CODES_LIST_CHANNEL)).length, 2);
    await once(codeWindow, 'closed', { signal: AbortSignal.timeout(product.code_entry.result_ms * 2) });
    check('successful apply opens studio and closes code window', [loaded.at(-1), codeWindow.isDestroyed()], [studioPage, true]);

    // 5. Restart → studio opens directly
    await boot();
    check('restart after success loads studio directly', loaded.at(-1), studioPage);

    // 6. Menu → Enter class code with same code → 0 new redeem requests
    const beforeMenu = redeems;
    menu.flatMap(item => item.submenu ?? []).find(item => item.label === product.code_entry.words.en.enter)?.click?.();
    const reopened = windows.at(-1)!;
    const repeated = await invoke<Promise<{ ok: boolean }>>(reopened, 'elanous:grant:accept', code, server.url.origin);
    check('re-entering held bundle via menu makes zero redeem calls', [repeated.ok, redeems - beforeMenu], [true, 0]);
    reopened.close();

    // 7. OP condition (E3): another install (Elanous desktop, own userData seat file, no want) applies the same code
    const atelierBytesBeforeDesktop = readFileSync(atelierSeatsPath);
    const desktopUserData = join(root, 'desktop-userdata');
    const desktopCodexHome = join(root, 'desktop-codex');
    mkdirSync(desktopUserData, { recursive: true });
    mkdirSync(desktopCodexHome, { recursive: true });
    const desktopCodex = { home: join(root, 'desktop-home'), platform: 'win32' as const, env: { CODEX_HOME: desktopCodexHome }, protect: () => undefined };
    const desktopResult = await redeemWithBenefits(code, {
      userDataDir: desktopUserData,
      install: 'desktop-other-install-0001',
      relay: server.url.origin,
      locale: 'en',
      ctx: { codex: desktopCodex },
    });
    const desktopSeats = readSeats(grantSeatsFile(desktopUserData));
    const desktopLlm = desktopSeats.find(s => s.benefit?.kind === 'provider-credential');
    check('desktop install without want gets LLM relay seat and credit seats',
      [desktopResult.ok, desktopLlm?.llm?.provider, desktopSeats.length],
      [true, llmProvider, 3]);
    check('relay now holds one LLM seat and two seats per credit grant', liveSeatCounts(), [1, 2, 2]);
    check('Atelier device seat file is byte-unchanged after desktop redeem',
      readFileSync(atelierSeatsPath).equals(atelierBytesBeforeDesktop), true);
    check('zero already-redeemed refusals recorded',
      audits.filter(row => row.code === 'already-redeemed').length, 0);
  } finally {
    server.stop(true);
    store.close();
    rmSync(root, { force: true, recursive: true });
  }
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'ATELIER-CODE-ENTRY-BUNDLE-PARTIAL-SAVE',
  title: 'Atelier bundle redeem is all-or-nothing, reopens after failed save, and lets desktop take LLM seat',
  async run(ctx) {
    const failures: string[] = [];
    await exercise((name, actual, expected) => {
      ctx.recorder.event('desktop.check', { name, actual, expected });
      if (JSON.stringify(actual) !== JSON.stringify(expected)) {
        failures.push(`${name}: expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`);
      }
    }, ctx.seed);
    return failures.length ? { ok: false, diff: failures.join('\n') } : { ok: true };
  },
}];
