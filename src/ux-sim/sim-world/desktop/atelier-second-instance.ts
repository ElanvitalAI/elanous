import { randomUUID } from 'node:crypto';
import { EventEmitter, once } from 'node:events';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { pathToFileURL } from 'node:url';
import { JSDOM } from 'jsdom';
import product from '../../../../graphs/policies/atelier-product.yaml';
import { startAtelierApp } from '../../../../apps/desktop/src/atelier-app/app-shell.js';
import { renderClassCode } from '../../../../apps/desktop/src/atelier-app/first-run-renderer.js';
import { CODES_LIST_CHANNEL, CODES_REMOVE_CHANNEL } from '../../../../apps/desktop/src/credit-redeem/code-benefits.js';
import { GRANT_LINK_CHANNEL } from '../../../../apps/desktop/src/credit-redeem/grant-screen-window.js';
import type { GrantBridge } from '../../../../apps/desktop/src/credit-redeem/renderer.js';
import {
  appPolicy, commandFlag, readStudioJson, studioRequestDir, studioResultPath, writeStudioJson,
} from '../../../kit/studio-mcp/app-bridge.js';
import { openInAtelier } from '../../../kit/studio-mcp/commands/open-in-atelier.js';
import type { SimWorldScenario } from '../types.js';

type Check = (name: string, actual: unknown, expected: unknown) => void;
type GrantLinkPayload = { code: string; relay: string | null };

const badCode = 'ELN-WXYZ-JKMN';
const okCode = 'ELN-ABCD-EFGH';
const linkAfterFail = 'ELN-BCDE-FGHJ';
const linkAfterOk = 'ELN-CDEF-GHJK';
const linkA = 'ELN-DEFG-HJKN';
const linkB = 'ELN-EFGH-JKNP';
const linkC = 'ELN-FGHJ-KNPQ';
const previewableCodes = new Set([badCode, okCode, linkAfterFail, linkAfterOk, linkA, linkB, linkC]);

interface DeferredGate {
  entered: Promise<void>;
  markEntered(): void;
  gate: Promise<void>;
  release(): void;
}

function createGate(): DeferredGate {
  let markEntered!: () => void;
  let release!: () => void;
  const entered = new Promise<void>(resolve => { markEntered = resolve; });
  const gate = new Promise<void>(resolve => { release = resolve; });
  return { entered, markEntered, gate, release };
}

async function flushMicrotasks(): Promise<void> {
  for (let i = 0; i < 6; i++) await Promise.resolve();
}

async function waitUntil(predicate: () => boolean, limitMs: number): Promise<boolean> {
  const deadline = performance.now() + Math.min(limitMs, appPolicy.timeout_ms);
  while (performance.now() < deadline) {
    if (predicate()) return true;
    await delay(Math.min(appPolicy.poll_ms, Math.max(1, deadline - performance.now())));
  }
  return predicate();
}

async function exercise(check: Check, seed: number) {
  const root = mkdtempSync(join(tmpdir(), 'atelier-second-instance-'));
  const home = join(root, 'home');
  const downloads = join(root, 'downloads');
  const reqDir = studioRequestDir(home);
  mkdirSync(reqDir, { recursive: true, mode: 0o700 });
  mkdirSync(downloads, { recursive: true });

  const appPath = join(import.meta.dir, '../../../../apps/desktop');
  const codePage = join(appPath, 'src/atelier-app/first-run.html');
  const codeHtml = readFileSync(codePage, 'utf8');
  const fixturePath = join(appPath, 'src/booth-studio/fixtures/golden-v1/01-reception-counter.jpg');
  const fixtureName = basename(fixturePath);
  const until = new Date(Date.UTC(2099, seed, 1)).toISOString();
  const offer = { from: 'Nurion Workshop', jobs: ['image-to-3d'], left: '$2.00', perSeat: '$2.00', until };
  let redeemGate: DeferredGate | null = null;

  const server = Bun.serve({
    hostname: '127.0.0.1',
    port: 0,
    async fetch(request) {
      const path = new URL(request.url).pathname;
      if (path === '/v1/grant/preview') {
        const body = await request.json() as { code: string };
        return previewableCodes.has(body.code)
          ? Response.json({ offer })
          : Response.json({ error: { code: 'code-revoked', message: 'Code withdrawn.' } }, { status: 403 });
      }
      if (path === '/v1/grant/redeem') {
        const body = await request.json() as { code: string };
        const activeGate = redeemGate;
        if (activeGate) {
          activeGate.markEntered();
          await activeGate.gate;
        }
        if (body.code !== okCode) {
          return Response.json({ error: { code: 'code-revoked', message: 'Code withdrawn.' } }, { status: 403 });
        }
        return Response.json({
          badge: offer,
          seats: [{
            grant: `g-${seed}`,
            seat: `s-${seed}`,
            token: `fixture-${seed}`,
            badge: offer,
            benefit: { kind: 'credits', name: offer.from, until },
          }],
        });
      }
      return Response.json({}, { status: 404 });
    },
  });

  const linkUrl = (code: string) => `elanous://grant/${code}?relay=${encodeURIComponent(server.url.origin)}`;

  type Handler = (event: { sender: unknown; senderFrame: unknown }, ...args: unknown[]) => unknown;
  type StudioPayload = { kind: string; opened?: string; file?: { name: string } };

  const openDoms = new Set<JSDOM>();

  // `deviceHome` = the device the class-code session reads its seats from (~/.elanous · CLASS-SEAT-ONE-PER-DEVICE #46615: one device,
  // one seat file for every app). The studio request folder stays `home` for every instance.
  function createInstance(userData: string, deviceHome: string = home) {
    mkdirSync(userData, { recursive: true });
    const appEvents = new EventEmitter();
    const ipcEvents = new EventEmitter();
    const handlers = new Map<string, Handler>();
    const zOrder: WindowDouble[] = [];
    const codeWindows: WindowDouble[] = [];
    const studioWindows: WindowDouble[] = [];
    const studioRuns: Array<{ id: string; kind: string; name?: string }> = [];

    const invoke = <T>(win: WindowDouble, channel: string, ...args: unknown[]) =>
      handlers.get(channel)!({ sender: win.webContents, senderFrame: win.webContents.mainFrame }, ...args) as T;

    class WindowDouble extends EventEmitter {
      kind: 'code' | 'studio' | 'unknown' = 'unknown';
      mode: string | undefined;
      destroyed = false;
      minimized = false;
      loading = true;
      dom: JSDOM | undefined;
      readonly sent: Array<{ channel: string; args: unknown[] }> = [];
      readonly deliveries: GrantLinkPayload[] = [];
      readonly previewCount = { value: 0 };
      private submitPromise: Promise<void> | undefined;
      readonly webContents: EventEmitter & {
        readonly mainFrame: object;
        readonly session: EventEmitter;
        setWindowOpenHandler: () => undefined;
        isLoadingMainFrame: () => boolean;
        send?: (channel: string, ...args: unknown[]) => void;
      };

      constructor() {
        super();
        const mainFrame = {};
        this.webContents = Object.assign(new EventEmitter(), {
          mainFrame,
          session: new EventEmitter(),
          setWindowOpenHandler: () => undefined,
          isLoadingMainFrame: () => this.loading,
        });
        zOrder.push(this);
      }

      async loadFile(path: string, opts?: { query?: Record<string, string> }) {
        readFileSync(path);
        this.loading = false;
        this.webContents.send = (channel: string, ...args: unknown[]) => {
          this.sent.push({ channel, args });
          this.webContents.emit(channel, ...args);
        };
        if (path === codePage) {
          this.kind = 'code';
          this.mode = opts?.query?.mode;
          codeWindows.push(this);
          const query = new URLSearchParams(opts?.query ?? {}).toString();
          const dom = new JSDOM(codeHtml, { url: `https://fixture.test/?${query}` });
          this.dom = dom;
          openDoms.add(dom);
          const bridge: GrantBridge = {
            preview: async (input, relay) => {
              const result = await invoke<ReturnType<GrantBridge['preview']>>(this, 'elanous:grant:preview', input, relay ?? server.url.origin);
              this.previewCount.value++;
              return result;
            },
            accept: (input, relay) => invoke<ReturnType<GrantBridge['accept']>>(this, 'elanous:grant:accept', input, relay ?? server.url.origin),
            listCodes: () => invoke<ReturnType<NonNullable<GrantBridge['listCodes']>>>(this, CODES_LIST_CHANNEL),
            removeCode: id => invoke<ReturnType<NonNullable<GrantBridge['removeCode']>>>(this, CODES_REMOVE_CHANNEL, id),
            onGrantLink: cb => {
              this.webContents.on(GRANT_LINK_CHANNEL, (payload: GrantLinkPayload) => {
                this.deliveries.push(payload);
                cb(payload);
              });
            },
          };
          renderClassCode(bridge, dom.window.document);
          const form = dom.window.document.querySelector<HTMLFormElement>('#entry')!;
          const originalSubmit = form.onsubmit!;
          form.onsubmit = event => {
            this.submitPromise = Promise.resolve(originalSubmit.call(form, event)).then(() => undefined);
          };
        } else {
          this.kind = 'studio';
          studioWindows.push(this);
          this.webContents.on('elanous:studio-command:run', (id: string, request: StudioPayload) => {
            studioRuns.push({ id, kind: request.kind, name: request.file?.name });
            ipcEvents.emit('elanous:studio-command:reply', { sender: this.webContents }, id, {
              opened: request.opened ?? 'picture',
              id: `nurion-${seed}`,
              name: request.file?.name ?? fixtureName,
            });
          });
        }
        this.webContents.emit('did-finish-load');
      }

      codeValue(): string {
        return this.dom?.window.document.querySelector<HTMLInputElement>('#code')?.value ?? '';
      }

      confirmedHidden(): boolean {
        const hidden = this.dom?.window.document.querySelector<HTMLElement>('#confirmed')?.hidden;
        return hidden === undefined ? true : hidden !== false;
      }

      deliveriesFor(code: string): number {
        return this.deliveries.filter(entry => entry.code === code).length;
      }

      clickApply(code: string): Promise<void> {
        const doc = this.dom!.window.document;
        const input = doc.querySelector<HTMLInputElement>('#code')!;
        input.value = code;
        input.dispatchEvent(new this.dom!.window.Event('input', { bubbles: true }));
        doc.querySelector<HTMLButtonElement>('#apply')!.click();
        return this.submitPromise!;
      }

      isDestroyed() { return this.destroyed; }
      isMinimized() { return this.minimized; }
      restore() { this.minimized = false; }
      focus() {
        if (this.destroyed) return;
        const idx = zOrder.indexOf(this);
        if (idx >= 0) zOrder.splice(idx, 1);
        zOrder.push(this);
      }

      close() {
        if (this.destroyed) return;
        const idx = zOrder.indexOf(this);
        if (idx >= 0) zOrder.splice(idx, 1);
        this.emit('close');
        this.destroyed = true;
        if (this.dom) {
          this.dom.window.close();
          openDoms.delete(this.dom);
        }
        this.emit('closed');
      }
    }

    const app = Object.assign(appEvents, {
      requestSingleInstanceLock: () => true,
      whenReady: async () => undefined,
      setName: () => undefined,
      setAboutPanelOptions: () => undefined,
      quit: () => undefined,
      getAppPath: () => appPath,
      getLocale: () => 'en',
      getPath: (name: string) => name === 'userData' ? userData : downloads,
      isPackaged: false,
      getVersion: () => '0.0.0',
    });
    const ipcMain = Object.assign(ipcEvents, {
      handle: (channel: string, handler: Handler) => handlers.set(channel, handler),
    });

    const boot = () => startAtelierApp({
      app,
      BrowserWindow: WindowDouble,
      dialog: { showMessageBox: async () => undefined },
      ipcMain,
      Menu: { buildFromTemplate: (items: unknown) => items, setApplicationMenu: () => undefined },
    } as unknown as Parameters<typeof startAtelierApp>[0], {
      platform: 'win32',
      args: [],
      isolatedUserData: deviceHome,
      studioHome: home,
    } as Parameters<typeof startAtelierApp>[1]);

    return {
      boot,
      appEvents,
      codeWindows,
      studioWindows,
      studioRuns,
      activeCodeWindow: () => [...codeWindows].reverse().find(win => !win.isDestroyed()),
      frontKind: () => zOrder.at(-1)?.kind ?? null,
      closeAll: () => { for (const win of [...zOrder]) win.close(); },
    };
  }

  async function writeRequest(): Promise<string> {
    const reqPath = join(reqDir, `${randomUUID()}.json`);
    await writeStudioJson(reqPath, {
      id: openInAtelier.id,
      locale: 'en',
      args: { path: fixturePath },
    });
    return reqPath;
  }

  async function waitForResult(reqPath: string) {
    const resultPath = studioResultPath(reqPath);
    const ready = await waitUntil(() => existsSync(resultPath), product.code_entry.result_ms);
    if (!ready) return { ready: false, result: null as Record<string, unknown> | null, resultFiles: 0 };
    const result = await readStudioJson(resultPath) as Record<string, unknown>;
    const stem = basename(reqPath).replace(/\.json$/u, '');
    const entries = await readdir(reqDir);
    const resultFiles = entries.filter(name => name.startsWith(stem) && name.endsWith('.result.json')).length;
    return { ready: true, result, resultFiles };
  }

  async function cleanRequest(reqPath: string) {
    await Promise.allSettled([rm(reqPath, { force: true }), rm(studioResultPath(reqPath), { force: true })]);
  }

  const mainInstance = createInstance(join(root, 'userdata-main'));
  // the skip path is a first run on a device with no class credit yet — its own device home. On the main instance's device the credit
  // redeemed above is already in the device seat file, so a first run there rightly opens no class-code window (#46615 · one PC one seat).
  const skipInstance = createInstance(join(root, 'userdata-skip'), join(root, 'home-skip-device'));
  try {
    // Phase 1: first-run open + pending commands + links during Apply (failure and success).
    await mainInstance.boot();
    const firstCodeWin = mainInstance.activeCodeWindow()!;
    check('first launch opens code window before studio',
      [firstCodeWin?.mode, mainInstance.studioWindows.length], ['start', 0]);

    // ⓔ Commands arriving during first-run wait until studio opens; caller-removed requests never run.
    const reqLive = await writeRequest();
    const reqRemoved = await writeRequest();
    mainInstance.appEvents.emit('second-instance', {}, ['atelier', commandFlag, reqLive]);
    mainInstance.appEvents.emit('second-instance', {}, ['atelier', commandFlag, reqRemoved]);
    await rm(reqRemoved, { force: true });
    await flushMicrotasks();
    await delay(appPolicy.poll_ms);
    check('commands wait while first-run code window is open',
      [mainInstance.studioRuns.length, existsSync(studioResultPath(reqLive)), existsSync(studioResultPath(reqRemoved))],
      [0, false, false]);

    // ⓓ-1 Link arriving while Apply waits on relay → Apply fails → same code window gets new link.
    redeemGate = createGate();
    const failedSubmit = firstCodeWin.clickApply(badCode);
    await redeemGate.entered;
    mainInstance.appEvents.emit('second-instance', {}, ['atelier', linkUrl(linkAfterFail)]);
    await flushMicrotasks();
    redeemGate.release();
    redeemGate = null;
    await failedSubmit;
    await waitUntil(() => firstCodeWin.codeValue() === linkAfterFail && !firstCodeWin.confirmedHidden(), product.code_entry.result_ms);
    check('link during failed Apply fills the same code window',
      [!firstCodeWin.isDestroyed(), firstCodeWin.codeValue(), firstCodeWin.deliveriesFor(linkAfterFail), mainInstance.frontKind()],
      [true, linkAfterFail, 1, 'code']);

    // ⓓ-2 Link arriving while Apply waits on relay → Apply succeeds → studio opens, then enter window reopens with that link.
    redeemGate = createGate();
    const okSubmit = firstCodeWin.clickApply(okCode);
    await redeemGate.entered;
    mainInstance.appEvents.emit('open-url', { preventDefault() {} }, linkUrl(linkAfterOk));
    await flushMicrotasks();
    redeemGate.release();
    redeemGate = null;
    await okSubmit;
    await once(firstCodeWin, 'closed', { signal: AbortSignal.timeout(product.code_entry.result_ms * 2) });

    const liveResult = await waitForResult(reqLive);
    const reopened = mainInstance.activeCodeWindow();
    if (reopened) {
      await waitUntil(() => reopened.codeValue() === linkAfterOk && !reopened.confirmedHidden(), product.code_entry.result_ms);
    }
    check('first-run pending command runs once after Apply and removed request never runs',
      [liveResult.ready, liveResult.resultFiles, liveResult.result?.name, mainInstance.studioRuns.length, existsSync(studioResultPath(reqRemoved))],
      [true, 1, fixtureName, 1, false]);
    check('link during successful Apply reopens enter window after studio',
      [
        Boolean(reopened && reopened !== firstCodeWin),
        reopened?.mode ?? null,
        reopened?.codeValue() ?? null,
        reopened?.deliveriesFor(linkAfterOk) ?? 0,
        mainInstance.frontKind(),
      ],
      [true, 'enter', linkAfterOk, 1, 'code']);
    await cleanRequest(reqLive);
    reopened?.close();

    // Phase 2: running standalone Atelier (first-run finished) — ⓐ link → command, ⓑ command → link, ⓒ both in one argv.
    // ⓐ Link → Command
    const runsBeforeA = mainInstance.studioRuns.length;
    mainInstance.appEvents.emit('second-instance', {}, ['atelier', linkUrl(linkA)]);
    await waitUntil(() => (mainInstance.activeCodeWindow()?.codeValue() ?? '') === linkA, product.code_entry.result_ms);
    const reqA = await writeRequest();
    mainInstance.appEvents.emit('second-instance', {}, ['atelier', commandFlag, reqA]);
    const resA = await waitForResult(reqA);
    const codeWinA = mainInstance.activeCodeWindow();
    check('link then command runs once, fills link once, and keeps code window in front',
      [
        resA.ready,
        resA.resultFiles,
        mainInstance.studioRuns.length - runsBeforeA,
        codeWinA?.codeValue() ?? null,
        codeWinA?.deliveriesFor(linkA) ?? 0,
        mainInstance.frontKind(),
      ],
      [true, 1, 1, linkA, 1, 'code']);
    await cleanRequest(reqA);
    codeWinA?.close();

    // ⓑ Command → Link
    const runsBeforeB = mainInstance.studioRuns.length;
    const reqB = await writeRequest();
    mainInstance.appEvents.emit('second-instance', {}, ['atelier', commandFlag, reqB]);
    mainInstance.appEvents.emit('second-instance', {}, ['atelier', linkUrl(linkB)]);
    const resB = await waitForResult(reqB);
    await waitUntil(() => (mainInstance.activeCodeWindow()?.codeValue() ?? '') === linkB, product.code_entry.result_ms);
    const codeWinB = mainInstance.activeCodeWindow();
    check('command then link runs once, fills link once, and keeps code window in front',
      [
        resB.ready,
        resB.resultFiles,
        mainInstance.studioRuns.length - runsBeforeB,
        codeWinB?.codeValue() ?? null,
        codeWinB?.deliveriesFor(linkB) ?? 0,
        mainInstance.frontKind(),
      ],
      [true, 1, 1, linkB, 1, 'code']);
    await cleanRequest(reqB);
    codeWinB?.close();

    // ⓒ Both in one argv
    const runsBeforeC = mainInstance.studioRuns.length;
    const reqC = await writeRequest();
    mainInstance.appEvents.emit('second-instance', {}, ['atelier', commandFlag, reqC, linkUrl(linkC)]);
    const resC = await waitForResult(reqC);
    await waitUntil(() => (mainInstance.activeCodeWindow()?.codeValue() ?? '') === linkC, product.code_entry.result_ms);
    const codeWinC = mainInstance.activeCodeWindow();
    check('both in one argv runs once, fills link once, and keeps code window in front',
      [
        resC.ready,
        resC.resultFiles,
        mainInstance.studioRuns.length - runsBeforeC,
        codeWinC?.codeValue() ?? null,
        codeWinC?.deliveriesFor(linkC) ?? 0,
        mainInstance.frontKind(),
      ],
      [true, 1, 1, linkC, 1, 'code']);
    await cleanRequest(reqC);
    codeWinC?.close();

    // Phase 3: ⓔ Skip path — command waits during first-run and runs once after skip; removed request never runs.
    await skipInstance.boot();
    const skipCodeWin = skipInstance.activeCodeWindow()!;
    const reqSkip = await writeRequest();
    const reqSkipRemoved = await writeRequest();
    skipInstance.appEvents.emit('second-instance', {}, ['atelier', commandFlag, reqSkip]);
    skipInstance.appEvents.emit('second-instance', {}, ['atelier', commandFlag, reqSkipRemoved]);
    await rm(reqSkipRemoved, { force: true });
    await flushMicrotasks();
    const skipUrl = pathToFileURL(codePage);
    skipUrl.searchParams.set('mode', 'skip');
    skipCodeWin.webContents.emit('will-navigate', { preventDefault() {} }, skipUrl.href);
    const resSkip = await waitForResult(reqSkip);
    check('first-run pending command runs once after skip and removed request never runs',
      [resSkip.ready, resSkip.resultFiles, resSkip.result?.name, skipInstance.studioRuns.length, existsSync(studioResultPath(reqSkipRemoved))],
      [true, 1, fixtureName, 1, false]);
    await cleanRequest(reqSkip);
  } finally {
    redeemGate?.release();
    mainInstance.closeAll();
    skipInstance.closeAll();
    for (const dom of openDoms) dom.window.close();
    server.stop(true);
    rmSync(root, { force: true, recursive: true });
  }
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'ATELIER-CODE-ENTRY-SECOND-INSTANCE',
  title: 'Handle class-code links and studio commands in any order without loss or focus theft',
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
