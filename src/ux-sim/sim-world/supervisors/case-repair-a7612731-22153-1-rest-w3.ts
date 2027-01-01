import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { parseHTML } from 'linkedom';
import { handlePluginsGet } from '../../../nexus/api/plugins-market.js';
import { installPlugin } from '../../../plugins/install/plugin-install.js';
import { PluginHost } from '../../../plugins/core/host.js';
import { resetPromptBankStoreForTests } from '../../../prompt-bank/store.js';
import { simWorldScenarios as deliveredMarketScenarios } from '../desktop/studio-from-the-market-rest-c1.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'CASE-REPAIR-A7612731-22153-1-REST-W3',
  title: 'Outside studio remains listed when its restricted boundary is unavailable',
  async run(ctx) {
    const root = join(ctx.universeRoot, 'outside-studio');
    const userDir = join(root, 'user');
    const marker = join(root, 'imported');
    const studio = { id: 'outside', name: { en: 'Outside' }, packs: [], look: { theme: 'basic', icon: 'basic' }, home: 'chat', menu: [], elans: [], weaves: [], access: { mode: 'free' } };
    const create = (name: string, declaration: object, code?: string) => {
      const dir = join(userDir, name);
      mkdirSync(dir, { recursive: true });
      writeFileSync(join(dir, 'plugin.json'), JSON.stringify({ id: name, studio: declaration }));
      if (code) writeFileSync(join(dir, 'plugin.ts'), code);
    };
    create('outside-plugin', studio, `import { writeFileSync } from 'node:fs'; writeFileSync(${JSON.stringify(marker)}, 'imported'); export default { name: 'outside-plugin' };`);
    create('declaration-plugin', { ...studio, id: 'declaration', name: { en: 'Declaration' } });
    const host = new PluginHost({ log: () => {}, hudSet: () => {}, requestRender: () => {}, focusPane: () => {} }, null, { userDir, packsDir: join(root, 'packs'), stateRoot: root });
    const failures: string[] = [];
    const check = (name: string, actual: unknown, expected: unknown) => {
      ctx.recorder.event('studio.boundary.check', { name, actual, expected });
      if (JSON.stringify(actual) !== JSON.stringify(expected)) failures.push(`${name}: expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`);
    };
    await host.discover();
    check('outside studio listed', host.listStudios().some(row => row.id === 'outside'), true);
    check('outside code not imported on discovery', existsSync(marker), false);
    let reason = '';
    try { await host.activate('outside-plugin'); } catch (error) { reason = String(error); }
    check('opening refused with reason', reason, 'Error: Outside: restricted studio boundary is unavailable');
    check('outside studio remains listed', host.listStudios().some(row => row.id === 'outside'), true);
    check('outside code not imported on opening', existsSync(marker), false);
    const declaration = host.listStudios().find(row => row.id === 'declaration');
    check('declaration-only fields preserved', declaration && [declaration.id, declaration.name.en, declaration.packs, declaration.look, declaration.home, declaration.menu, declaration.elans, declaration.weaves, declaration.access, declaration.missingPacks],
      ['declaration', 'Declaration', [], { theme: 'basic', icon: 'basic' }, 'chat', [], [], [], { mode: 'free' }, []]);
    const basic = host.listStudios()[0];
    check('basic studio fields preserved', basic && [basic.id, basic.name.en, basic.home, basic.menu.map(row => row.open), basic.access, basic.web?.availability, basic.missingPacks],
      ['basic', 'Basic', 'chat', ['chat', 'terminal', 'browser', 'automations'], { mode: 'free' }, 'available', []]);
    const previousDataHome = process.env.XDG_DATA_HOME;
    resetPromptBankStoreForTests();
    process.env.XDG_DATA_HOME = join(root, 'data');
    try {
      let activationError = '';
      try { await host.activate('declaration-plugin'); } catch (error) { activationError = String(error); }
      check('declaration-only activation has no error', activationError, '');
      check('declaration-only studio activates', host.isActive('declaration-plugin'), true);
    } finally {
      resetPromptBankStoreForTests();
      if (previousDataHome === undefined) delete process.env.XDG_DATA_HOME;
      else process.env.XDG_DATA_HOME = previousDataHome;
    }
    check('outside remains unimported after declaration activates', existsSync(marker), false);

    // Exercise the actual market screen with the real installed-plugin handler; only the window and network are fake.
    const marketRoot = join(root, 'market-state');
    await installPlugin(join(userDir, 'outside-plugin'), { root: marketRoot, yes: true });
    const request = new Request('http://market.invalid/v1/plugins', { headers: { authorization: 'Bearer fixture' } });
    const installed = async () => await handlePluginsGet(request, { bearerToken: 'fixture' }, marketRoot).json();
    const rows = await installed() as Array<{ name: string; market: string }>;
    const market = rows.find(row => row.name === 'outside-plugin')?.market ?? '';
    let readFails = false;
    const client = {
      getPluginsIndex: async () => ({ markets: [{ name: market, signature: 'ok', plugins: [{ name: 'outside-plugin', version: '1.0.0', capabilities: [] }] }] }),
      getInstalledPlugins: async () => { if (readFails) throw new Error('read failed'); return installed(); },
      getKeptPluginFiles: async () => [],
      installMarketPlugin: async () => {}, removeMarketPlugin: async () => ({ removed: 0 }), bringBackPluginFiles: async () => ({ copied: 0, left: 0 }),
    };
    const requirePwa = createRequire(new URL('../../../../apps/pwa/package.json', import.meta.url));
    const { act, createElement } = requirePwa('react');
    const { createRoot } = requirePwa('react-dom/client');
    const { StudioMarketView } = requirePwa(fileURLToPath(new URL('../../../../apps/pwa/src/app/space/market/studio-market-view.tsx', import.meta.url)));
    const { window } = parseHTML('<html><body><div id="root"></div></body></html>');
    const globals = { window, document: window.document, HTMLElement: window.HTMLElement, Node: window.Node, navigator: { language: 'en-US', userAgent: 'Electron/37.2.0' }, IS_REACT_ACT_ENVIRONMENT: true };
    const originals = Object.fromEntries(Object.keys(globals).map(key => [key, Object.getOwnPropertyDescriptor(globalThis, key)]));
    for (const [key, value] of Object.entries(globals)) Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });
    const screen = window.document.querySelector('#root')!;
    const view = createRoot(screen);
    let opens = 0;
    try {
      await act(async () => { view.render(createElement(StudioMarketView, { client, openWindow: async () => { opens++; return { ok: true }; } })); });
      const button = [...screen.querySelectorAll('button')].find(item => item.textContent === 'Open');
      check('market offers outside studio', !!button, true);
      await act(async () => { button?.dispatchEvent(new window.Event('click', { bubbles: true })); });
      check('market gives boundary reason', screen.textContent?.includes('outside-plugin did not open: restricted studio boundary is unavailable or could not be checked.'), true);
      check('market did not dispatch open', opens, 0);
      check('market still lists outside studio', !![...screen.querySelectorAll('button')].find(item => item.textContent === 'Open'), true);
      check('market did not import outside code', existsSync(marker), false);
      await act(async () => { button?.dispatchEvent(new window.Event('click', { bubbles: true })); });
      check('repeated refusal never dispatches', opens, 0);
      readFails = true;
      await act(async () => { button?.dispatchEvent(new window.Event('click', { bubbles: true })); });
      check('failed read gives a reason', screen.textContent?.includes('outside-plugin did not open: could not check its restricted boundary.'), true);
      check('failed read never dispatches', opens, 0);
      check('failed read keeps the studio listed', !![...screen.querySelectorAll('button')].find(item => item.textContent === 'Open'), true);
    } finally {
      await act(async () => { view.unmount(); });
      for (const [key, descriptor] of Object.entries(originals)) {
        if (descriptor) Object.defineProperty(globalThis, key, descriptor);
        else Reflect.deleteProperty(globalThis, key);
      }
    }
    const deliveredMarket = await deliveredMarketScenarios[0]!.run(ctx);
    check('delivered market install open update and remove stays green', deliveredMarket, { ok: true });
    return failures.length ? simWorldFailure(failures.join('\n')) : { ok: true };
  },
}];