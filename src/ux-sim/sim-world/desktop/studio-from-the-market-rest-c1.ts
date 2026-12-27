// STUDIO-FROM-THE-MARKET-REST-C1 — a studio is found, taken with its signature checked, opened, updated and removed from the market, screens included.
// Drives the real market screen (apps/pwa studio market view) through the real nexus client against the real
// plugin-market handlers and a signed fixture market. Only the network, the clock and the window are fake.
import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseHTML } from 'linkedom';
import { generateIndexKeyPair, signIndex } from '../../../market/signed-index.js';
import { packDirDeterministic } from '../../../market/tgz.js';
import { handlePluginsGet, handlePluginsIndexGet, handlePluginsInstall, handlePluginsRemove, handleStudiosGet } from '../../../nexus/api/plugins-market.js';
import { listInstalledPlugins } from '../../../plugins/install/plugin-install.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const requirePwa = createRequire(new URL('../../../../apps/pwa/package.json', import.meta.url));
const { act, createElement } = requirePwa('react') as {
  act(callback: () => Promise<void> | void): Promise<void>;
  createElement(component: (props: Record<string, unknown>) => unknown, props: Record<string, unknown>): unknown;
};
const { createRoot } = requirePwa('react-dom/client') as {
  createRoot(host: HTMLElement): { render(element: unknown): void; unmount(): void };
};
const pwaFile = (path: string) => fileURLToPath(new URL(`../../../../apps/pwa/src/${path}`, import.meta.url));
const { createNexusClient } = requirePwa(pwaFile('nexus/client.ts')) as {
  createNexusClient(opts: { baseUrl: string; token: string; fetchImpl: typeof fetch; timeoutMs: number }): StudioMarketClient;
};
const { StudioMarketView, readInstallLine, isNewerEdition } = requirePwa(pwaFile('app/space/market/studio-market-view.tsx')) as {
  StudioMarketView(props: { client: StudioMarketClient; openWindow: (page: EventTarget, feature: string) => Promise<{ ok: boolean }> }): unknown;
  readInstallLine(line: string): { event: string; reason?: string };
  isNewerEdition(installed: string, offered: string): boolean;
};

interface StudioMarketClient {
  getPluginsIndex(): Promise<{ markets: Array<{ name: string; signature: string; plugins: Array<{ name: string; version: string; capabilities: string[] }> }> }>;
  getInstalledPlugins(): Promise<Array<{ name: string; version: string; market: string }>>;
  installMarketPlugin(spec: string, acceptedCapabilities: string[], onLine: (line: string) => void): Promise<void>;
  removeMarketPlugin(name: string): Promise<{ removed: number }>;
}

const AUTH = { bearerToken: 'c1-owner', noAuth: false as const };
const TOKEN = 'c1-owner';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'STUDIO-FROM-THE-MARKET-REST-C1',
  title: 'A studio is found, taken with its signature checked, opened, updated and removed from the market, screens included',
  async run(ctx) {
    const failures: string[] = [];
    const check = (name: string, actual: unknown, expected: unknown) => {
      ctx.recorder.event('studio.market.screen.check', { name, actual, expected });
      if (JSON.stringify(actual) !== JSON.stringify(expected)) failures.push(`${name}: expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`);
    };
    // The installer refuses a parent that is a symlink. The kit's universe root can be one (a symlinked cache),
    // so the scene follows it to the real directory and installs there — still the universe it was given.
    const root = realpathSync(ctx.universeRoot);
    const base = join(root, 'studio-c1');
    const market = join(base, 'markets', 'fixture');
    mkdirSync(market, { recursive: true });
    const configPath = join(base, 'config.json');

    const atelier = JSON.parse(readFileSync(join(import.meta.dir, '../../../../plugins/atelier-studio/plugin.json'), 'utf8')) as { version: string; studio: Record<string, unknown> };
    const edition = (version: string, opens: string[]) => {
      const source = join(base, 'source', version);
      mkdirSync(source, { recursive: true });
      writeFileSync(join(source, 'plugin.json'), JSON.stringify({
        ...atelier, id: 'c1-studio', version,
        studio: { ...atelier.studio, id: 'c1-studio', name: { en: 'C1 Studio', ko: 'C1 스튜디오' }, home: opens[0],
          menu: opens.map(open => ({ id: open, label: { en: open[0]!.toUpperCase() + open.slice(1) }, open })) },
      }));
      const bytes = packDirDeterministic(source);
      writeFileSync(join(market, `c1-${version}.tgz`), bytes);
      return { name: 'c1-studio', version, source: { source: 'local', path: 'source' },
        artifact: { key: `c1-${version}.tgz`, bytes: bytes.length, sha256: createHash('sha256').update(bytes).digest('hex') },
        'ai.elanous': { capabilities: [], connectors: [], pricing: { model: 'free' } } };
    };
    const keys = generateIndexKeyPair();
    writeFileSync(configPath, JSON.stringify({ market: { trustedKeys: [{ keyId: keys.keyId, publicKey: keys.publicKey }] } }));
    const publish = (sequence: number, row: ReturnType<typeof edition>, extra: Record<string, unknown> | null) => {
      const index = Buffer.from(JSON.stringify({ name: 'fixture', interface: { displayName: 'Fixture' }, sequence, plugins: extra ? [row, extra] : [row] }));
      writeFileSync(join(market, 'marketplace.json'), index);
      writeFileSync(join(market, 'index.sig'), signIndex(index, keys.privateKeyPem, keys.keyId));
    };
    const unsigned = { name: 'unsigned-studio', version: '9.9.9', source: { source: 'local', path: 'source' },
      artifact: { key: 'none.tgz', bytes: 1, sha256: 'ab'.repeat(32) },
      'ai.elanous': { capabilities: [], connectors: [], pricing: { model: 'free' } } };
    publish(1, edition('0.9.0', ['canvas']), null);
    // A second market whose signature is missing must never be offered.
    const open = join(base, 'markets', 'open');
    mkdirSync(open, { recursive: true });
    writeFileSync(join(open, 'marketplace.json'), JSON.stringify({ name: 'open', interface: { displayName: 'Open' }, sequence: 1, plugins: [unsigned] }));

    const owner = (path: string, init: RequestInit = {}) => new Request(`http://market.invalid${path}`, {
      ...init, headers: { authorization: `Bearer ${TOKEN}`, 'sec-fetch-site': 'cross-site', ...(init.headers ?? {}) },
    });
    const fetchImpl = (async (input: string | URL | Request, init?: RequestInit) => {
      const url = new URL(typeof input === 'string' ? input : input instanceof URL ? input.href : input.url);
      const method = (init?.method ?? (input instanceof Request ? input.method : 'GET')).toUpperCase();
      const body = init?.body ?? (input instanceof Request ? await input.text() : undefined);
      const request = owner(url.pathname, { method, ...(body === undefined ? {} : { body: typeof body === 'string' ? body : String(body) }) });
      if (method === 'GET' && url.pathname === '/v1/plugins/index') return handlePluginsIndexGet(request, AUTH, base, configPath);
      if (method === 'GET' && url.pathname === '/v1/plugins') return handlePluginsGet(request, AUTH, base);
      if (method === 'GET' && url.pathname === '/v1/studios') return handleStudiosGet(request, AUTH, base, []);
      if (method === 'POST' && url.pathname === '/v1/plugins/install') return handlePluginsInstall(request, AUTH, base, configPath);
      const removed = method === 'DELETE' ? /^\/v1\/plugins\/([^/]+)$/.exec(url.pathname) : null;
      if (removed) return handlePluginsRemove(request, decodeURIComponent(removed[1]!), AUTH, base);
      return new Response(JSON.stringify({ error: 'not_found' }), { status: 404, headers: { 'content-type': 'application/json' } });
    }) as typeof fetch;
    const client = createNexusClient({ baseUrl: 'http://market.invalid', token: TOKEN, fetchImpl, timeoutMs: 0 });

    const { window } = parseHTML('<html><body><div id="root"></div></body></html>');
    const document = window.document;
    const host = document.querySelector('#root')! as HTMLElement;
    const globals = { window, document, HTMLElement: window.HTMLElement, Node: window.Node, navigator: { language: 'en-US', userAgent: 'Electron/37.2.0' }, IS_REACT_ACT_ENVIRONMENT: true };
    const originals = Object.fromEntries(Object.keys(globals).map(key => [key, Object.getOwnPropertyDescriptor(globalThis, key)]));
    for (const [key, value] of Object.entries(globals)) Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });
    const rootView = createRoot(host);
    const opened: string[] = [];
    const openWindow = async (_page: EventTarget, feature: string) => {
      const response = await handleStudiosGet(owner('/v1/studios'), AUTH, base, []);
      const body = await response.json() as { studios?: Array<{ id: string; home: string; menu: Array<{ open: string }> }> };
      const studio = body.studios?.find(row => row.id === feature);
      if (!studio) return { ok: false };
      opened.push(...studio.menu.map(row => row.open));
      return { ok: studio.home === studio.menu[0]?.open };
    };
    const shown = async () => {
      await act(async () => { rootView.render(createElement(StudioMarketView as never, { client, openWindow })); });
      for (let attempt = 0; attempt < 20 && !host.querySelector('[data-studio]') && !host.textContent?.includes('No signed studio'); attempt += 1) {
        await new Promise(resolve => setTimeout(resolve, 10)); // wait-reason: the screen's one market read settles before the scene looks
      }
    };
    const button = (label: string) => [...host.querySelectorAll('button')].find(node => node.textContent === label) as HTMLButtonElement | undefined;
    const press = async (label: string) => {
      const target = button(label);
      if (!target) return false;
      await act(async () => { target.click(); });
      return true;
    };
    const status = () => host.querySelector('[role="status"]')?.textContent ?? '';
    const row = () => host.querySelector('[data-studio="c1-studio"]');

    try {
    // FOUND — the signed market lists the studio; the unsigned market is not on the screen.
    await shown();
    check('screen found the signed studio', row()?.getAttribute('data-version'), '0.9.0');
    check('screen shows the checked signature', row()?.getAttribute('data-signature'), 'ok');
    check('unsigned market is not on the screen', host.textContent?.includes('unsigned-studio') ?? false, false);
    check('screen offers Take', button('Take')?.textContent ?? null, 'Take');

    // TAKEN — the screen installs through the real door, and the signature was checked before the files landed.
    check('Take pressed', await press('Take'), true);
    check('screen says the signature was checked', status(), 'Took c1-studio 0.9.0. Its signature was checked.');
    check('taken edition is installed', listInstalledPlugins(base).map(plugin => [plugin.name, plugin.version, plugin.market]), [['c1-studio', '0.9.0', 'fixture']]);
    check('screen now offers Open', button('Open')?.textContent ?? null, 'Open');

    // OPENED — the screen opens the studio's own screens, read from the installed declaration.
    check('Open pressed', await press('Open'), true);
    check('opened the studio screens', opened, ['canvas']);
    check('screen says it opened', status(), 'Opened c1-studio.');

    // The same edition again is not an update: the screen has no Update while this is the newest.
    check('no update while this is the newest', button('Update to 0.9.0') ?? null, null);

    // UPDATED — the market publishes a newer edition with one more screen; the screen takes it.
    publish(2, edition('1.0.0', ['canvas', 'storyboard']), null);
    check('Refresh pressed', await press('Refresh'), true);
    check('screen found the newer edition', row()?.getAttribute('data-version'), '1.0.0');
    check('Update pressed', await press('Update to 1.0.0'), true);
    check('screen says the new edition was taken', status(), 'Took c1-studio 1.0.0. Its signature was checked.');
    const editions = listInstalledPlugins(base).filter(plugin => plugin.name === 'c1-studio').map(plugin => plugin.version).sort();
    check('both editions are installed and the new one is current', editions, ['0.9.0', '1.0.0']);
    opened.length = 0;
    check('Open after update pressed', await press('Open'), true);
    check('opened the updated screens', opened, ['canvas', 'storyboard']);

    // REMOVED — the screen removes every installed edition; the studio leaves the installed list.
    check('Remove pressed', await press('Remove'), true);
    check('screen says it was removed', status(), 'Removed c1-studio from this device.');
    check('nothing of it remains installed', listInstalledPlugins(base).filter(plugin => plugin.name === 'c1-studio').length, 0);
    check('screen offers Take again', button('Take')?.textContent ?? null, 'Take');

    // A failure is not a success: a broken line, an empty event and a tampered archive never become «taken».
    check('a broken line is not taken', readInstallLine('not json'), { event: 'failed', reason: 'broken-line' });
    check('an empty event is not taken', readInstallLine('{"event":""}'), { event: 'failed', reason: 'broken-line' });
    check('unknown is not taken', readInstallLine('{"event":"unknown"}').event, 'unknown');
    check('an older shelf is not an update', [isNewerEdition('1.0.0', '0.9.0'), isNewerEdition('1.0.0', '1.0.0'), isNewerEdition('1.0.0', 'nope')], [false, false, false]);
    check('a newer shelf is an update', isNewerEdition('0.9.0', '1.0.0'), true);
    writeFileSync(join(market, 'c1-1.0.0.tgz'), Buffer.from('tampered'));
    check('Take of a tampered archive pressed', await press('Take'), true);
    check('a tampered archive is not taken', [status().startsWith('Took'), listInstalledPlugins(base).some(plugin => plugin.name === 'c1-studio')], [false, false]);

    // E1 — the piece already delivered stays: a plugin without a studio, installed beside it, is still there
    // after the market studio is removed. (Installed before the removal above would be removed with it only by name,
    // so it is installed now and checked to be untouched by a second removal of the market studio.)
    const legacy = join(base, 'legacy');
    mkdirSync(legacy, { recursive: true });
    writeFileSync(join(legacy, 'plugin.json'), JSON.stringify({ id: 'c1-legacy', name: 'Legacy', version: '1.0.0' }));
    writeFileSync(join(legacy, 'plugin.ts'), 'export default { name: "Legacy" };');
    const { installPlugin } = await import('../../../plugins/install/plugin-install.js');
    await installPlugin(legacy, { root: base, configPath, yes: true });
    check('the already delivered plugin stays installed', listInstalledPlugins(base).map(plugin => plugin.name).sort(), ['c1-legacy']);
    check('removing the market studio again removes nothing', (await client.removeMarketPlugin('c1-studio')).removed, 0);

    return failures.length ? simWorldFailure(failures.join('\n')) : { ok: true };
    } finally {
      await act(async () => { rootView.unmount(); });
      for (const [key, descriptor] of Object.entries(originals)) {
        if (descriptor) Object.defineProperty(globalThis, key, descriptor);
        else Reflect.deleteProperty(globalThis, key);
      }
    }
  },
}];
