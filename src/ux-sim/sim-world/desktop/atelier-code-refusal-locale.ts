import { EventEmitter } from 'node:events';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { JSDOM } from 'jsdom';
import product from '../../../../graphs/policies/atelier-product.yaml';
import { CLIENT_CODE_REFUSAL_CODES } from '../../../kit/compute-grant/client.js';
import { RELAY_CODE_REFUSAL_CODES } from '../../../kit/compute-grant/relay.js';
import { startAtelierApp, type AtelierShellDeps } from '../../../../apps/desktop/src/atelier-app/app-shell.js';
import { FIRST_RUN_REFUSAL_CODES } from '../../../../apps/desktop/src/atelier-app/first-run.js';
import { renderClassCode } from '../../../../apps/desktop/src/atelier-app/first-run-renderer.js';
import type { GrantBridge } from '../../../../apps/desktop/src/credit-redeem/renderer.js';
import type { SimWorldScenario } from '../types.js';

type Check = (name: string, actual: unknown, expected: unknown) => void;
type RefusalCase = { code: string; status: number; message: string; stage: 'preview' | 'accept'; body?: Record<string, unknown> };

const REPO_ROOT = join(import.meta.dir, '../../../..');

/** Collect every refusal code exported by relay.ts, client.ts, and first-run.ts — no source regex scan. */
export function collectRefusalCodes(
  sources: readonly (readonly string[])[] = [
    RELAY_CODE_REFUSAL_CODES,
    CLIENT_CODE_REFUSAL_CODES,
    FIRST_RUN_REFUSAL_CODES,
  ],
): string[] {
  return [...new Set(sources.flat())].sort();
}

const SEED_SUFFIXES = ['EFGH', 'JKMN', 'PQRS'] as const;

async function exercise(check: Check, seed: number) {
  const root = mkdtempSync(join(tmpdir(), 'atelier-refusal-locale-'));
  const home = join(root, 'home');
  const userData = join(root, 'userdata');
  const suffix = SEED_SUFFIXES[Math.abs(seed) % SEED_SUFFIXES.length]!;
  const validCode = `ELN-ABCD-${suffix}`;
  const offer = { from: 'Nurion Workshop', jobs: ['image-to-3d'], left: '$2.00', perSeat: '$2.00', until: '2099-01-01T00:00:00Z' };
  let activeCase: RefusalCase = { code: 'seats-full', status: 409, message: 'Relay sentinel.', stage: 'preview' };

  const server = Bun.serve({
    hostname: '127.0.0.1',
    port: 0,
    async fetch(request) {
      const path = new URL(request.url).pathname;
      if (path === '/v1/grant/preview') {
        if (activeCase.stage === 'preview') {
          return Response.json(activeCase.body ?? { error: { code: activeCase.code, message: activeCase.message } }, { status: activeCase.status });
        }
        return Response.json({ offer });
      }
      if (path === '/v1/grant/redeem') {
        return Response.json(activeCase.body ?? { error: { code: activeCase.code, message: activeCase.message } }, { status: activeCase.status });
      }
      if (path === '/v1/grant/release') {
        return Response.json({ released: true });
      }
      return Response.json({}, { status: 404 });
    },
  });

  // Closed port on loopback to prove real unreachable/network failure through the first-run handler.
  const closedServer = Bun.serve({ hostname: '127.0.0.1', port: 0, fetch: () => new Response('ok') });
  const closedOrigin = closedServer.url.origin;
  closedServer.stop(true);

  const appPath = join(REPO_ROOT, 'apps/desktop');
  const codePage = join(appPath, 'src/atelier-app/first-run.html');
  const html = readFileSync(codePage, 'utf8');

  class WindowDouble extends EventEmitter {
    readonly webContents = Object.assign(new EventEmitter(), {
      session: new EventEmitter(), setWindowOpenHandler: () => undefined, isLoadingMainFrame: () => false,
    });
    destroyed = false;
    async loadFile(path: string) {
      readFileSync(path);
      this.webContents.emit('did-finish-load');
    }
    isDestroyed() { return this.destroyed; }
    close() {
      this.emit('close');
      this.destroyed = true;
      this.emit('closed');
    }
  }

  type Handler = (event: { sender: WindowDouble['webContents'] }, ...args: unknown[]) => unknown;
  const bootLocale = async (locale: 'ko' | 'en') => {
    const handlers = new Map<string, Handler>();
    const windows: WindowDouble[] = [];
    class LocaleWindow extends WindowDouble {
      override async loadFile(path: string) {
        windows.push(this);
        await super.loadFile(path);
      }
    }
    await startAtelierApp({
      app: {
        requestSingleInstanceLock: () => true, whenReady: async () => undefined,
        on: () => undefined, setName: () => undefined, setAboutPanelOptions: () => undefined,
        quit: () => undefined, getAppPath: () => appPath, getLocale: () => locale,
        getPath: (name: string) => name === 'userData' ? join(userData, locale) : join(home, locale),
      },
      BrowserWindow: LocaleWindow,
      dialog: { showMessageBox: async () => undefined },
      ipcMain: { handle: (channel: string, handler: Handler) => handlers.set(channel, handler) },
      Menu: { buildFromTemplate: (items: Parameters<AtelierShellDeps['setMenu']>[0]) => items, setApplicationMenu: () => undefined },
    } as unknown as Parameters<typeof startAtelierApp>[0], {
      platform: 'win32', args: [], isolatedUserData: join(home, locale),
      benefitContext: { codex: { home: join(home, locale), platform: process.platform } },
    });
    const codeWindow = windows.at(-1)!;
    const invoke = <T>(channel: string, ...args: unknown[]) =>
      handlers.get(channel)!({ sender: codeWindow.webContents }, ...args) as T;
    const submit = async (input: string, relayOrigin = server.url.origin) => {
      const { window } = new JSDOM(html, { url: `https://fixture.test/?mode=start&locale=${locale}` });
      const bridge: GrantBridge = {
        preview: code => invoke<ReturnType<GrantBridge['preview']>>('elanous:grant:preview', code, relayOrigin),
        accept: code => invoke<ReturnType<GrantBridge['accept']>>('elanous:grant:accept', code, relayOrigin),
        onGrantLink() {},
      };
      renderClassCode(bridge, window.document);
      const form = window.document.querySelector<HTMLFormElement>('#entry')!;
      const button = window.document.querySelector<HTMLButtonElement>('#apply')!;
      const originalSubmit = form.onsubmit!;
      let pending: unknown;
      form.onsubmit = event => { pending = originalSubmit.call(form, event); };
      window.document.querySelector<HTMLInputElement>('#code')!.value = input;
      try {
        button.click();
        await pending;
        const msg = window.document.querySelector<HTMLElement>('#message')!;
        return { text: msg.textContent ?? '', error: msg.dataset.error === 'true' };
      } finally {
        window.close();
      }
    };
    return { codeWindow, submit };
  };

  try {
    const refusals = (product.code_entry as unknown as { refusals?: Record<'en' | 'ko', Record<string, string>> }).refusals;
    check('policy defines ko and en refusal tables', Boolean(refusals?.ko && refusals?.en), true);

    const discoveredCodes = collectRefusalCodes();
    const koTable = refusals?.ko ?? {};
    const enTable = refusals?.en ?? {};
    const koKeys = Object.keys(koTable).sort();
    const enKeys = Object.keys(enTable).sort();
    check('policy ko refusal keys match discovered client/relay codes exactly', koKeys, discoveredCodes);
    check('policy en refusal keys match discovered client/relay codes exactly', enKeys, discoveredCodes);

    const ko = await bootLocale('ko');
    const koFallback = product.code_entry.words.ko.failed;

    // Local client parse failure (invalid-code) in ko
    const invalid = await ko.submit('not-a-valid-code');
    check('ko local invalid-code renders localized Korean line without English',
      [invalid.error, invalid.text, /[A-Za-z]/.test(invalid.text)],
      [true, koTable['invalid-code'], false]);

    // Real unreachable network failure in ko
    const unreachable = await ko.submit(validCode, closedOrigin);
    check('ko unreachable relay renders localized Korean line without English',
      [unreachable.error, unreachable.text, /[A-Za-z]/.test(unreachable.text)],
      [true, koTable['unreachable'], false]);

    // Every discovered client/relay refusal code rendered in ko through real first-run handler + fake relay
    const cases: RefusalCase[] = [
      { code: 'seats-full', status: 409, message: 'Relay English sentinel seats-full preview.', stage: 'preview' },
      ...discoveredCodes.map((code, index): RefusalCase => ({
        code,
        status: 409,
        message: `Relay English sentinel for ${code}.`,
        stage: index % 2 === 0 ? 'accept' : 'preview',
      })),
    ];
    for (const item of cases) {
      activeCase = item;
      const rendered = await ko.submit(validCode);
      check(`ko ${item.stage} ${item.code} renders Korean policy text without raw English`,
        [rendered.error, rendered.text, rendered.text.includes(item.message), /[A-Za-z]/.test(rendered.text)],
        [true, koTable[item.code], false, false]);
    }

    // Real HTTP 200 credits + unexpected llm payload -> client.ts returns unsupported-benefit (never guessed as seat-file)
    activeCase = {
      code: 'unsupported-benefit',
      status: 200,
      message: '',
      stage: 'accept',
      body: {
        seat: 's-unsup', grant: 'g-unsup', token: 'tok-unsup',
        badge: { from: 'Nurion Workshop', jobs: ['image-to-3d'], left: '$2.00', until: '2099-01-01T00:00:00Z' },
        benefit: { kind: 'credits', name: 'Nurion Workshop', until: '2099-01-01T00:00:00Z' },
        llm: { provider: 'openrouter', apiBase: 'https://fixture.test', providerId: 'p', profile: 'p', envKey: 'K', model: 'm', wireApi: 'responses', key: 'sk-fixture', expiresAt: '2099-01-01T00:00:00Z' },
      },
    };
    const koUnsupported = await ko.submit(validCode);
    check('ko HTTP 200 credits+llm renders unsupported-benefit from actual failure code',
      [koUnsupported.error, koUnsupported.text, /[A-Za-z]/.test(koUnsupported.text)],
      [true, koTable['unsupported-benefit'], false]);

    // Unknown refusal code -> localized generic line (no English)
    activeCase = { code: 'unknown-future-code', status: 418, message: 'Unexpected English refusal sentinel.', stage: 'accept' };
    const koUnknown = await ko.submit(validCode);
    check('ko unknown refusal code renders localized generic line without English',
      [koUnknown.error, koUnknown.text, koUnknown.text.includes(activeCase.message), /[A-Za-z]/.test(koUnknown.text)],
      [true, koFallback, false, false]);

    // en locale keeps server message verbatim (even when different from policy en text); empty falls back to policy en text
    const en = await bootLocale('en');
    const enInvalid = await en.submit('not-a-valid-code');
    check('en local invalid-code stays unchanged', [enInvalid.error, enInvalid.text], [true, 'Invalid code.']);

    const customPreviewEnglish = 'Custom relay preview notice: workshop room 3 is full.';
    check('custom en preview sentinel differs from policy text', customPreviewEnglish !== enTable['seats-full'], true);
    activeCase = { code: 'seats-full', status: 409, message: customPreviewEnglish, stage: 'preview' };
    const enCustomPreview = await en.submit(validCode);
    const koCustomPreview = await ko.submit(validCode);
    check('en preview preserves relay English message verbatim', [enCustomPreview.error, enCustomPreview.text], [true, customPreviewEnglish]);
    check('ko preview still renders Korean policy text for same relay response', [koCustomPreview.error, koCustomPreview.text], [true, koTable['seats-full']]);

    const customAcceptEnglish = 'Custom relay accept notice: all 40 seats were claimed.';
    check('custom en accept sentinel differs from policy text', customAcceptEnglish !== enTable['seats-full'], true);
    activeCase = { code: 'seats-full', status: 409, message: customAcceptEnglish, stage: 'accept' };
    const enCustomAccept = await en.submit(validCode);
    const koCustomAccept = await ko.submit(validCode);
    check('en accept preserves relay English message verbatim', [enCustomAccept.error, enCustomAccept.text], [true, customAcceptEnglish]);
    check('ko accept still renders Korean policy text for same relay response', [koCustomAccept.error, koCustomAccept.text], [true, koTable['seats-full']]);

    activeCase = { code: 'seats-full', status: 409, message: '', stage: 'accept' };
    const enEmptyFallback = await en.submit(validCode);
    check('en empty server message falls back to policy en copy', [enEmptyFallback.error, enEmptyFallback.text], [true, enTable['seats-full']]);
  } finally {
    server.stop(true);
    rmSync(root, { force: true, recursive: true });
  }
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'ATELIER-CODE-REFUSAL-LOCALE',
  title: 'First-run code entry renders localized refusal copy in ko and keeps en unchanged',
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
