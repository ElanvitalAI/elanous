// STUDIO-FILES-COME-BACK — a studio is removed and taken again on the real market screen: the person's own files are named, kept
// and copied back on «Bring back». Real installer, real handlers, real client; only the network and the window are pretend.
import { createHash } from 'node:crypto';
import { chmodSync, existsSync, mkdirSync, readFileSync, readdirSync, realpathSync, statSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseHTML } from 'linkedom';
import { generateIndexKeyPair, signIndex } from '../../../market/signed-index.js';
import { packDirDeterministic } from '../../../market/tgz.js';
import { handlePluginsBringBack, handlePluginsGet, handlePluginsIndexGet, handlePluginsInstall, handlePluginsKeptGet, handlePluginsRemove } from '../../../nexus/api/plugins-market.js';
import { keptFiles, listInstalledPlugins } from '../../../plugins/install/plugin-install.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const requirePwa = createRequire(new URL('../../../../apps/pwa/package.json', import.meta.url));
const { act, createElement } = requirePwa('react') as { act(callback: () => Promise<void> | void): Promise<void>; createElement(component: unknown, props: Record<string, unknown>): unknown };
const { createRoot } = requirePwa('react-dom/client') as { createRoot(host: HTMLElement): { render(element: unknown): void; unmount(): void } };
const pwaFile = (path: string) => fileURLToPath(new URL(`../../../../apps/pwa/src/${path}`, import.meta.url));
const { createNexusClient } = requirePwa(pwaFile('nexus/client.ts')) as { createNexusClient(opts: { baseUrl: string; token: string; fetchImpl: typeof fetch; timeoutMs: number }): unknown };
const { StudioMarketView } = requirePwa(pwaFile('app/space/market/studio-market-view.tsx')) as { StudioMarketView: unknown };

const TOKEN = 'studio-owner', AUTH = { bearerToken: TOKEN, noAuth: false as const }, STUDIO = 'work-studio';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'STUDIO-FILES-COME-BACK',
  title: 'After a studio is removed the person reads where their files are, and brings them back after taking it again',
  async run(ctx) {
    const failures: string[] = [];
    const check = (name: string, actual: unknown, expected: unknown) => {
      ctx.recorder.event('studio.files.check', { name, actual, expected });
      if (JSON.stringify(actual) !== JSON.stringify(expected)) failures.push(`${name}: expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`);
    };
    const base = join(realpathSync(ctx.universeRoot), 'studio-files'), market = join(base, 'markets', 'fixture'), source = join(base, 'source'), configPath = join(base, 'config.json');
    for (const dir of [market, join(source, 'works')]) mkdirSync(dir, { recursive: true });
    writeFileSync(join(source, 'plugin.json'), JSON.stringify({ id: STUDIO, name: 'Work Studio', version: '1.0.0' }));
    writeFileSync(join(source, 'plugin.ts'), 'export default { name: "Work" };');
    writeFileSync(join(source, 'works', 'sample.txt'), 'the sample of the studio');
    const bytes = packDirDeterministic(source), keys = generateIndexKeyPair();
    writeFileSync(join(market, 'work.tgz'), bytes);
    writeFileSync(configPath, JSON.stringify({ market: { trustedKeys: [{ keyId: keys.keyId, publicKey: keys.publicKey }] } }));
    const index = Buffer.from(JSON.stringify({ name: 'fixture', interface: { displayName: 'Fixture' }, sequence: 1, plugins: [{ name: STUDIO, version: '1.0.0', source: { source: 'local', path: 'source' },
      artifact: { key: 'work.tgz', bytes: bytes.length, sha256: createHash('sha256').update(bytes).digest('hex') }, 'ai.elanous': { capabilities: [], connectors: [], pricing: { model: 'free' } } }] }));
    writeFileSync(join(market, 'marketplace.json'), index);
    writeFileSync(join(market, 'index.sig'), signIndex(index, keys.privateKeyPem, keys.keyId));

    let older = false; // an Elanous that does not know the kept folders
    const fetchImpl = (async (input: string | URL | Request, init?: RequestInit) => {
      const path = new URL(String(input instanceof Request ? input.url : input)).pathname, method = (init?.method ?? 'GET').toUpperCase();
      const request = new Request(`http://market.invalid${path}`, { method, ...(init?.body ? { body: String(init.body) } : {}), headers: { authorization: `Bearer ${TOKEN}` } });
      if (path === '/v1/plugins/index') return handlePluginsIndexGet(request, AUTH, base, configPath);
      if (path === '/v1/plugins/install') return handlePluginsInstall(request, AUTH, base, configPath);
      if (path === '/v1/plugins/kept' && !older) return handlePluginsKeptGet(request, AUTH, base);
      if (path === `/v1/plugins/${STUDIO}/bring-back`) return handlePluginsBringBack(request, STUDIO, AUTH, base);
      if (path === `/v1/plugins/${STUDIO}` && method === 'DELETE') return handlePluginsRemove(request, STUDIO, AUTH, base);
      if (path === '/v1/plugins') return handlePluginsGet(request, AUTH, base);
      return new Response('{}', { status: 404 });
    }) as typeof fetch;
    const client = createNexusClient({ baseUrl: 'http://market.invalid', token: TOKEN, fetchImpl, timeoutMs: 0 });
    const stranger = new Request('http://market.invalid/v1/plugins/kept', { headers: { 'sec-fetch-site': 'cross-site' } });
    check('nobody else reads or copies', [handlePluginsKeptGet(stranger, AUTH, base).status, handlePluginsBringBack(stranger, STUDIO, AUTH, base).status], [401, 401]);

    const { window } = parseHTML('<html><body><div id="root"></div></body></html>'), document = window.document, host = document.querySelector('#root')! as HTMLElement;
    const globals = { window, document, HTMLElement: window.HTMLElement, Node: window.Node, navigator: { language: 'ko-KR', userAgent: 'Electron/37.2.0' }, IS_REACT_ACT_ENVIRONMENT: true };
    const originals = Object.fromEntries(Object.keys(globals).map(key => [key, Object.getOwnPropertyDescriptor(globalThis, key)]));
    for (const [key, value] of Object.entries(globals)) Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });
    const view = createRoot(host);
    const button = (label: string) => [...host.querySelectorAll('button')].find(node => node.textContent === label) as HTMLButtonElement | undefined;
    const until = async (seen: () => boolean) => {
      for (let i = 0; i < 100 && !seen(); i++) await act(async () => { await new Promise(resolve => setTimeout(resolve, 10)); }); // wait-reason: the screen's reads settle before the scene looks
    };
    const press = async (label: string, next: string) => {
      const target = button(label);
      check(`«${label}» is there`, !!target, true);
      await act(async () => { target?.click(); });
      await until(() => !!button(next) && !button(next)!.disabled);
    };
    const keptText = () => host.querySelector('[data-kept]')?.textContent ?? null;
    const at = () => listInstalledPlugins(base).find(item => item.name === STUDIO)!.path;
    try {
      await act(async () => { view.render(createElement(StudioMarketView, { client })); });
      await until(() => !!button('받기'));
      await press('받기', '지우기');
      // A studio nobody made anything in leaves no line behind.
      await press('지우기', '받기');
      check('no files, no line', [keptText(), keptFiles(base)], [null, []]);

      await press('받기', '지우기');
      writeFileSync(join(at(), 'works', 'my-poster.bin'), Buffer.from([0, 1, 255, 42]));
      writeFileSync(join(at(), 'works', 'sample.txt'), 'my own words over the sample');
      writeFileSync(join(at(), 'my-hook.ts'), 'export default 1');
      chmodSync(join(at(), 'works', 'my-poster.bin'), 0o755);
      mkdirSync(join(at(), '.cache'));
      writeFileSync(join(at(), '.cache', 'tool'), 'x');
      await press('지우기', '받기');
      const folder = keptFiles(base)[0]?.folder ?? '';
      check('the person reads where the files are', keptText(), `만드신 파일 3개는 엘라누스가 도는 컴퓨터에 그대로 있습니다: ${folder}`);
      check('and they are there', [...readFileSync(join(folder, '0', 'works', 'my-poster.bin'))], [0, 1, 255, 42]);
      check('nothing to bring back into yet', [!!button('가져오기'), handlePluginsBringBack(new Request('http://market.invalid/x', { method: 'POST', headers: { authorization: `Bearer ${TOKEN}` } }), STUDIO, AUTH, base).status], [false, 500]);

      await press('받기', '가져오기');
      check('taking it again copies nothing by itself', readdirSync(join(at(), 'works')), ['sample.txt']);
      check('it asks', keptText(), `지난번에 만드신 파일 3개가 보관되어 있습니다: ${folder}`);
      older = true;
      await press('다시 읽기', '지우기');
      await until(() => keptText() === null);
      check('an older Elanous still shows its market', [keptText(), !!button('열기')], [null, true]);
      older = false;
      await press('다시 읽기', '가져오기');
      await press('가져오기', '지우기');
      await until(() => keptText() === null);
      check('the screen says what came back', host.querySelector('[role="status"]')?.textContent, '파일 1개를 가져왔습니다. 2개는 보관 폴더에만 있습니다. 같은 이름의 파일이 이미 있거나, 실행할 수 있는 파일입니다.');
      const back = join(at(), 'works', 'my-poster.bin');
      check('the work is back and does not run', [[...readFileSync(back)], statSync(back).mode & 0o111], [[0, 1, 255, 42], 0]);
      check('a file that is there is not overwritten', readFileSync(join(at(), 'works', 'sample.txt'), 'utf8'), 'the sample of the studio');
      check('a file that runs waits in the folder', [existsSync(join(at(), 'my-hook.ts')), existsSync(join(folder, '0', 'my-hook.ts'))], [false, true]);
      check('the kept folder is whole', readFileSync(join(folder, '0', 'works', 'sample.txt'), 'utf8'), 'my own words over the sample');
      check('it asks once', [keptText(), !!button('가져오기')], [null, false]);
      return failures.length ? simWorldFailure(failures.join('\n')) : { ok: true };
    } finally {
      await act(async () => { view.unmount(); });
      for (const [key, descriptor] of Object.entries(originals)) { if (descriptor) Object.defineProperty(globalThis, key, descriptor); else Reflect.deleteProperty(globalThis, key); }
    }
  },
}];
