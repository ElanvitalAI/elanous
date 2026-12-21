import { JSDOM } from 'jsdom';
import { renderClassCode } from '../../../../apps/desktop/src/atelier-app/first-run-renderer.js';
import type { GrantBridge } from '../../../../apps/desktop/src/credit-redeem/renderer.js';
import { EventEmitter, once } from 'node:events';
import { pathToFileURL } from 'node:url';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import product from '../../../../graphs/policies/atelier-product.yaml';
import { startAtelierApp, type AtelierShellDeps } from '../../../../apps/desktop/src/atelier-app/app-shell.js';
import { CODES_LIST_CHANNEL, CODES_REMOVE_CHANNEL } from '../../../../apps/desktop/src/credit-redeem/code-benefits.js';
import { paintStudioCredits } from '../../../../apps/desktop/src/credit-redeem/code-benefits-text.js';
import type { AtelierCreditBadge } from '../../../../apps/desktop/src/credit-redeem/grant-screen.js';
import { t } from '../../../../apps/desktop/src/booth-studio/booth-strings.js';
import { handleExportViewsEvent, initialStudioState, studioReducer } from '../../../../apps/desktop/src/booth-studio/booth-model.js';
import { deviceSeatsFile, readSeats } from '../../../kit/compute-grant/client.js';
import { codexConfigPath, codexEnvPath } from '../../../kit/compute-grant/codex-setup.js';
import type { SimWorldScenario } from '../types.js';

type Check = (name: string, actual: unknown, expected: unknown) => void;
const code = 'ELN-ABCD-EFGH';

async function exercise(check: Check, edges: boolean, seed: number) {
  const root = mkdtempSync(join(tmpdir(), 'class-code-'));
  const home = join(root, 'home');
  const userData = join(root, 'userdata');
  const env = { CODEX_HOME: join(root, 'codex') };
  const config = codexConfigPath(home, env);
  const dotenv = codexEnvPath(home, env);
  mkdirSync(env.CODEX_HOME, { recursive: true });
  writeFileSync(config, '\uFEFFmodel = "existing"\r\n');
  writeFileSync(dotenv, '# existing settings\r\n');
  const snapshot = [readFileSync(config), readFileSync(dotenv)];
  const until = new Date(Date.UTC(2099, seed, 1)).toISOString();
  const offer = { from: 'Workshop', jobs: ['meshy-image-to-3d', 'image-to-3d'], left: '$1.80', perSeat: '$2.00', until };
  const seats = offer.jobs.map((job, i) => ({
    grant: `g${i}`, seat: `s${i}`, token: `fixture-${i}`, badge: { ...offer, jobs: [job] },
    benefit: { kind: 'credits', name: `Workshop ${job}`, until },
  }));
  let want: unknown;
  let redeems = 0;
  let releases = 0;
  const balances = seats.map(({ badge }, i) => ({
    ...badge, from: `Instructor ${i + 1}`, left: `$${i + 1}.25`,
    until: new Date(Date.UTC(2099, seed, i + 2)).toISOString(),
  }));
  let withdrawn = false;
  let revoked = false;
  let relayOffline = false;
  // SimKit isolates network access. Drive the real client through its transport port.
  const grantFetch = async (url: string, init?: RequestInit) => {
    const request = new Request(url, init);
    switch (new URL(request.url).pathname) {
      case '/v1/grant/preview': {
        const body = await request.json() as { code: string };
        return body.code === code ? Response.json({ offer })
          : Response.json({ error: { code: 'code-revoked', message: 'Code withdrawn.' } }, { status: 403 });
      }
      case '/v1/grant/redeem': {
        const body = await request.json() as { code: string; want?: string[] };
        redeems++;
        want = body.want;
        if (body.code !== code) return Response.json({ error: { code: 'code-revoked', message: 'Code withdrawn.' } }, { status: 403 });
        const provider = {
          ...seats[0], seat: 'llm-seat', grant: 'llm-grant', benefit: { kind: 'provider-credential', name: 'Workshop LLM', until },
          llm: { key: 'fixture-key', provider: 'openrouter', apiBase: 'https://provider.test/v1',
            providerId: 'workshop', profile: 'workshop', envKey: 'WORKSHOP_API_KEY', model: 'fixture', wireApi: 'responses' },
        };
        const bundle = edges ? [...seats, provider] : [provider, ...seats];
        return Response.json({ ...bundle[0], missing: [], skipped: ['openrouter'], seats: bundle });
      }
      case '/v1/grant/me': {
        if (relayOffline) return Response.json({}, { status: 503 });
        const seat = seats.find(s => request.headers.get('authorization') === `Bearer ${s.token}`);
        if (withdrawn && seat === seats[0]) return Response.json({ error: { code: 'unknown-seat' } }, { status: 401 });
        return seat ? Response.json({ badge: { ...balances[seats.indexOf(seat)], revoked } }) : Response.json({}, { status: 401 });
      }
      case '/v1/grant/release': releases++; return Response.json({ ok: true });
      default: return Response.json({}, { status: 404 });
    }
  };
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
      platform: 'win32', args: [], isolatedUserData: home, grantFetch,
      benefitContext: { codex: { home, env, platform: process.platform } },
    });
  };
  const invoke = <T>(win: WindowDouble, channel: string, ...args: unknown[]) =>
    handlers.get(channel)!({ sender: win.webContents }, ...args) as T;
  type Result = { ok: boolean; message?: string; kind?: string; skipped?: string[] };
  const accept = (win: WindowDouble, input: string) =>
    invoke<Promise<Result>>(win, 'elanous:grant:accept', input, null);
  const submitOnce = async (win: WindowDouble, input: string) => {
    const { window } = new JSDOM(readFileSync(codePage, 'utf8'), { url: pathToFileURL(codePage).href + '?mode=start&locale=en' });
    const bridge: GrantBridge = {
      preview: code => invoke<ReturnType<GrantBridge['preview']>>(win, 'elanous:grant:preview', code, null),
      accept: code => invoke<ReturnType<GrantBridge['accept']>>(win, 'elanous:grant:accept', code, null),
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
      return window.document.querySelector('#message')!.textContent;
    } finally { window.close(); }
  };
  const studio = new JSDOM(readFileSync(studioPage, 'utf8'));
  const render = async (win: WindowDouble, locale: 'en' | 'ko' = 'en') => {
    const page = studio.window.document;
    paintStudioCredits(page, await invoke<Promise<AtelierCreditBadge[]>>(win, CODES_LIST_CHANNEL), locale,
      (key, vars) => t(locale, key, vars));
    return {
      lines: Array.from(page.querySelectorAll('#class-credits > div'), line => line.textContent),
      availability: page.getElementById('class-engine')!.textContent,
    };
  };

  try {
    await boot();
    check('first launch loads code before studio', loaded, [codePage]);
    let codeWindow = windows.at(-1)!;
    let studioWindow: WindowDouble;
    if (edges) {
      const denied = await accept(codeWindow, 'ELN-WXYZ-JKMN');
      check('denial reason and window retained', [!denied.ok && denied.message, codeWindow.isDestroyed(), loaded],
        ['Code withdrawn.', false, [codePage]]);
      const skip = pathToFileURL(codePage);
      skip.searchParams.set('mode', 'skip');
      codeWindow.webContents.emit('will-navigate', { preventDefault() {} }, skip.href);
      check('skip marker persists', readFileSync(join(userData, product.code_entry.skip_marker), 'utf8'), '');
      await boot();
      check('skip and restart load studio', loaded, [codePage, studioPage, studioPage]);
      studioWindow = windows.at(-1)!;
      menu.flatMap(item => item.submenu ?? []).find(item => item.label === product.code_entry.words.en.enter)?.click?.();
      check('menu reloads code entry', loaded.at(-1), codePage);
      codeWindow = windows.at(-1)!;
    }
    if (edges) {
      const before = redeems;
      check('preview denial shows reason without redeeming', [await submitOnce(codeWindow, 'ELN-WXYZ-JKMN'), redeems],
        ['Code withdrawn.', before]);
    }
    const before = redeems;
    const applied = await submitOnce(codeWindow, code);
    check('one Apply click redeems once and reports skipped LLM',
      [redeems - before, applied?.includes(product.code_entry.words.en.skipped_llm)], [1, true]);
    if (redeems === before) return;
    await once(codeWindow, 'closed', { signal: AbortSignal.timeout(product.code_entry.result_ms * 2) });
    if (!edges) {
      check('apply loads studio and closes first-run window', [loaded, codeWindow.isDestroyed()], [[codePage, studioPage], true]);
      studioWindow = windows.at(-1)!;
    }
    const sharedPath = deviceSeatsFile(home);
    const localPath = join(userData, product.code_entry.seats_file);
    const checkLocal = () => check('app file contains only the two credit seats',
      readSeats(localPath).map(s => [s.grant, s.benefit?.kind, !!s.llm]), [['g0', 'credits', false], ['g1', 'credits', false]]);
    checkLocal();
    check('bundle request', want, ['credits']);
    check('only credits persisted', readSeats(sharedPath).map(s => s.benefit?.kind), ['credits', 'credits']);
    check('Codex files byte invariant', [config, dotenv].every((path, i) => readFileSync(path).equals(snapshot[i]!)), true);
    check('filtered provider seat is not released', releases, 0);
    const date = (iso: string) => new Date(iso).toLocaleString('en', { dateStyle: 'short', timeStyle: 'short' });
    const live = await render(studioWindow!);
    check('studio renders two live badge lines', live.lines,
      balances.map(b => `${b.jobs[0]} · Credit by ${b.from} · ${b.left} left · until ${date(b.until)}`));
    check('3D credit availability in both languages',
      [live.availability, (await render(studioWindow!, 'ko')).availability],
      [`Credit available for 3D: ${offer.jobs.join(', ')}`, `3D 크레딧 사용 가능: ${offer.jobs.join(', ')}`]);
    if (!edges) {
      await boot();
      check('restart loads studio directly', loaded, [codePage, studioPage, studioPage]);
      studioWindow = windows.at(-1)!;
      menu.flatMap(item => item.submenu ?? []).find(item => item.label === product.code_entry.words.en.enter)?.click?.();
      const reopened = windows.at(-1)!;
      check('held seats are reused', (await accept(reopened, code)).ok && redeems, 1);
      reopened.close();
      checkLocal();
      mkdirSync(dirname(localPath), { recursive: true });
      const shared = readSeats(sharedPath);
      writeFileSync(localPath, JSON.stringify({ seats: [
        shared[0], { ...shared[0], grant: 'shared-grant', seat: 'shared-seat' },
      ] }));
      await boot();
      studioWindow = windows.at(-1)!;
      check('restart renders shared and local credits with one row per seat',
        (await render(studioWindow)).lines.sort(), [...live.lines, live.lines[0]!].sort());
    }
    if (edges) {
      relayOffline = true;
      const offline = await render(studioWindow!);
      check('last known amounts survive offline', offline.lines, live.lines.map(line => `${line} · offline`));
    }
    relayOffline = false;
    withdrawn = true;
    const mixed = await render(studioWindow!);
    check('a missing seat ends independently', mixed.lines.slice(0, 2),
      ['Class credit ended — your own keys still work', live.lines[1]]);
    revoked = true;
    check('revoked badges render ended', (await render(studioWindow!)).lines,
      Array.from({ length: offer.jobs.length + (edges ? 0 : 1) }, () => 'Class credit ended — your own keys still work'));
    if (edges) {
      const initial = initialStudioState();
      const changed = studioReducer(initial, { type: 'set-dims', input: { ...initial.dims, widthM: initial.dims.widthM + 1 } });
      check('studio edit still applies', changed.dims.widthM > initial.dims.widthM, true);
      const png = handleExportViewsEvent({ type: 'booth.export-views.requested', dims: changed.dims, now: new Date(until) });
      check('real export planner still yields PNGs', png.ok && png.plan.length > 0 && png.plan.every(p => p.fileName.endsWith('.png')), true);
      menu.flatMap(item => item.submenu ?? []).find(item => item.label === product.code_entry.words.en.connections)?.click?.();
      const connections = windows.at(-1)!;
      const list = () => invoke<{ grant: string }[]>(connections, CODES_LIST_CHANNEL);
      const first = list()[0];
      check('Remove releases selected seat only',
        first && (await invoke<Promise<{ released: boolean }>>(connections, CODES_REMOVE_CHANNEL, first.grant)).released, true);
      check('one credit remains after Remove', [list().length, readSeats(localPath).length, releases], [1, 1, 1]);
    }
  } finally {
    studio.window.close();
    rmSync(root, { force: true, recursive: true });
  }
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  { id: 'ATELIER-CODE-ENTRY', title: 'Apply only class credits and restart into the studio', edges: false },
  { id: 'ATELIER-CODE-ENTRY-EDGES', title: 'Keep editing after denial, skip, offline and revocation', edges: true },
].map(scene => ({
  id: scene.id,
  title: scene.title,
  async run(ctx) {
    const failures: string[] = [];
    await exercise((name, actual, expected) => {
      ctx.recorder.event('desktop.check', { name, actual, expected });
      if (JSON.stringify(actual) !== JSON.stringify(expected)) failures.push(name);
    }, scene.edges, ctx.seed);
    return failures.length ? { ok: false, diff: failures.join('\n') } : { ok: true };
  },
}));
