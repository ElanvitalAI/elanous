import { deepStrictEqual, equal, throws } from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { parse } from 'yaml';
import { parseBrowserMenu } from '../../../../apps/desktop/src/browser-menu.js';
import { parseDesktopMenuTree } from '../../../maturity/desktop-menu-tree.js';
import type { SimWorldScenario } from '../types.js';

const policies = new URL('../../../../graphs/policies/', import.meta.url);

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'HOT-FILE-SPLIT-DESKTOP-MENU-TREE-379E28',
  title: 'Desktop Home and browser window menus have independent policies',
  async run(ctx) {
    const event = join(ctx.universeRoot, 'desktop-menu-tree.yaml');
    writeFileSync(event, readFileSync(new URL('desktop-menu-tree.yaml', policies)));
    const shell = parse(readFileSync(event, 'utf8'));
    equal(shell.home, 'bundled');
    equal(Object.hasOwn(shell, 'browser_menu'), false);

    const home = parse(readFileSync(new URL('desktop-home.yaml', policies), 'utf8')).home;
    const browser = parse(readFileSync(new URL('desktop-browser-window-menu.yaml', policies), 'utf8'));
    deepStrictEqual(parseDesktopMenuTree(shell), parseDesktopMenuTree({ ...shell, home }));
    deepStrictEqual(parseBrowserMenu(), parseBrowserMenu(browser));

    // Inline documents still go through the original validation paths.
    throws(() => parseDesktopMenuTree({ ...shell, home: undefined }), /home must be a mapping/);
    throws(() => parseBrowserMenu({ browser_menu: [] }), /browser_menu must be a non-empty list/);
    ctx.recorder.event('desktop-menu-tree.split', { home: 'bundled', browserMenu: 'standalone' });
    return { ok: true };
  },
}];
