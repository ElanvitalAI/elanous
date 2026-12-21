import { readFileSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseHTML } from 'linkedom';
import { parse } from 'yaml';
import rawProduct from '../../../../graphs/policies/atelier-product.yaml';
import menuPolicy from '../../../../graphs/policies/desktop-app-menu.yaml';
import {
  parseAtelierProduct, type AtelierLocale, type AtelierProduct,
} from '../../../../apps/desktop/src/booth-studio/atelier-product.js';
import { boothStrings, currentLocale, localizeStudioText, studioLaunchLocale } from '../../../../apps/desktop/src/booth-studio/booth-strings.js';
import {
  BoothStudioOpener, type BoothStudioDownloadLike, type BoothStudioWindowLike,
} from '../../../../apps/desktop/src/booth-studio/booth-studio-window.js';
import { parseAppMenuLayout } from '../../../../apps/desktop/src/shell/app-menu-layout.js';
import type { SimWorldScenario, SimWorldScenarioContext } from '../types.js';

const htmlUrl = new URL('../../../../apps/desktop/src/booth-studio/booth-studio.html', import.meta.url);
const productUrl = new URL('../../../../graphs/policies/atelier-product.yaml', import.meta.url);
type DownloadListener = Parameters<BoothStudioWindowLike['webContents']['session']['on']>[1];
type Check = (name: string, actual: unknown, expected: unknown) => void;

function observeSurfaces(ctx: SimWorldScenarioContext, product?: AtelierProduct, locale?: AtelierLocale) {
  let search = '';
  let title: string | undefined;
  let download: DownloadListener | undefined;
  let savePath: string | undefined;
  const downloadsDir = join(ctx.universeRoot, 'Downloads');
  const opener = new BoothStudioOpener({
    product, locale, downloadsDir,
    htmlPath: fileURLToPath(htmlUrl),
    fs: { exists: () => false, mkdirp: () => {} },
    createWindow(options) {
      title = options.title;
      return {
        webContents: {
          setWindowOpenHandler() {}, on() {},
          session: { on(_event, listener) { download = listener; } },
        },
        async loadFile(_file, options) { search = new URLSearchParams(options?.query).toString(); }, isDestroyed: () => false, isMinimized: () => false,
        restore() {}, focus() {}, on() {},
      };
    },
  });
  const opened = opener.open().outcome;
  const item: BoothStudioDownloadLike = {
    getFilename: () => 'booth.png', setSavePath(path) { savePath = path; }, once() {},
  };
  download?.(undefined, item);
  const layout = parseAppMenuLayout(menuPolicy, product, locale);
  const menuItem = layout.menus.flatMap(menu => 'items' in menu ? menu.items : [])
    .find(item => item.kind === 'action' && item.action === 'booth-studio.open');
  const menu = menuItem?.kind === 'action' ? menuItem.label : undefined;
  const { document } = parseHTML(readFileSync(htmlUrl, 'utf8'));
  const language = currentLocale({ getItem: () => null }, studioLaunchLocale(search));
  localizeStudioText(document, language, product);
  return {
    opened, title, menu, heading: document.querySelector('h1')?.textContent, pageTitle: document.title,
    folder: savePath && basename(dirname(savePath)),
  };
}

function checkSurfaces(check: Check, surfaces: ReturnType<typeof observeSurfaces>, expectedName: string) {
  check('open outcome', surfaces.opened, 'opened');
  check('window title', surfaces.title, expectedName);
  check('menu item', surfaces.menu, expectedName);
  check('translated heading', surfaces.heading, expectedName);
  check('translated document title', surfaces.pageTitle, expectedName);
  check('export folder', surfaces.folder, expectedName);
}

function loadError(raw: unknown): string | undefined {
  try {
    parseAtelierProduct(raw);
  } catch (error) {
    if (error instanceof Error) return error.message;
    throw error;
  }
}

const scenes: Array<{ id: string; title: string; check: (ctx: SimWorldScenarioContext, check: Check) => void }> = [
  {
    id: 'ATELIER-NAME-PACK', title: 'Shipped product identity in English and Korean',
    check(ctx, check) {
      checkSurfaces(check, observeSurfaces(ctx), 'Atelier · Pavilion');
      checkSurfaces(check, observeSurfaces(ctx, undefined, 'ko'), '아뜰리에 · 파빌리온');
    },
  },
  {
    id: 'ATELIER-NAME-PACK-EDGES', title: 'Renamed product and invalid product policy',
    check(ctx, check) {
      const renamedYaml = readFileSync(productUrl, 'utf8').replace(/^(  name: \{ en: )[^,]+/mu, '$1Zeta');
      checkSurfaces(check, observeSurfaces(ctx, parseAtelierProduct(parse(renamedYaml)), 'en'), 'Zeta · Pavilion');
      const oldName = /Booth Studio|부스 스튜디오/u;
      const surfaces = [htmlUrl, productUrl, ...[
        'graphs/policies/desktop-app-menu.yaml', 'graphs/policies/booth-studio.yaml', 'plugins/booth-studio/plugin.json',
      ].map(path => new URL('../../../../' + path, import.meta.url))];
      for (const url of surfaces) {
        const content = readFileSync(url, 'utf8').replace(/<!--[\s\S]*?-->|^\s*#.*$/gmu, '');
        check(`legacy name in ${basename(url.pathname)}`, oldName.test(content), false);
      }
      check('legacy name in translated copy', oldName.test(JSON.stringify(boothStrings.locales)), false);
      const [pack] = rawProduct.packs;
      check('missing packs', loadError({ ...rawProduct, packs: [] }), 'atelier-product.yaml: packs must be a non-empty list');
      check('multiple defaults', loadError({
        ...rawProduct, packs: [pack, { ...pack, id: 'second' }],
      }), 'atelier-product.yaml: packs.default must select exactly one pack');
      check('blank name', loadError({
        ...rawProduct, app: { ...rawProduct.app, name: { ...rawProduct.app.name, en: ' ' } },
      }), 'atelier-product.yaml: app.name.en must be a non-empty string');
    },
  },
];

export const simWorldScenarios: readonly SimWorldScenario[] = scenes.map(scene => ({
  id: scene.id,
  title: scene.title,
  async run(ctx) {
    const failures: string[] = [];
    scene.check(ctx, (name, actual, expected) => {
      ctx.recorder.event('desktop.check', { name, actual, expected });
      if (actual !== expected) failures.push(`${name}: expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`);
    });
    return failures.length ? { ok: false, diff: failures.join('\n') } : { ok: true };
  },
}));
