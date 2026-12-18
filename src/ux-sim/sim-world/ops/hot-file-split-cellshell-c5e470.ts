// HOT-FILE-SPLIT-CELLSHELL-C5E470
import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { renderPwa } from '../desktop/overview-render.js';
import type { SimWorldScenario } from '../types.js';

const pwa = '../../../../apps/pwa/src/';
const cells = join(import.meta.dir, pwa, 'components/cells');

// Follow local imports, including re-exports and @/ aliases, from each split module.
function checkSplit() {
  const modules = ['CellShell.tsx', 'CellArea.tsx', 'AppCellFrame.tsx', 'cell-native.ts'].map(name => join(cells, name));
  const visited = new Set<string>();
  const active = new Set<string>();
  const cycles: string[] = [];
  const scanner = new Bun.Transpiler({ loader: 'tsx' });
  function visit(file: string) {
    if (active.has(file)) cycles.push(file);
    if (visited.has(file) || !/\.[jt]sx?$/.test(file)) return;
    visited.add(file);
    active.add(file);
    const edges = scanner.scanImports(readFileSync(file, 'utf8'))
      .filter(({ path }) => path.startsWith('.') || path.startsWith('@/'))
      .map(({ path }) => Bun.resolveSync(path.startsWith('@/') ? join(import.meta.dir, pwa, path.slice(2)) : path, dirname(file)));
    edges.forEach(visit);
    active.delete(file);
  }
  visit(modules[0]!);
  return { smaller: readFileSync(modules[0]!, 'utf8').split('\n').length - 1 < 1151,
    connected: modules.every(file => visited.has(file)), cycles };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'HOT-FILE-SPLIT-CELLSHELL-C5E470',
  title: 'CellShell keeps layout and app frame behavior after extraction',
  async run(ctx) {
    const failures: string[] = [];
    function check(name: string, actual: unknown, expected: unknown) {
      ctx.recorder.event('cells.check', { name, actual, expected });
      if (JSON.stringify(actual) !== JSON.stringify(expected)) failures.push(name);
    }
    check('split', checkSplit(), { smaller: true, connected: true, cycles: [] });
    const fixture = join(ctx.universeRoot, 'open-app.json');
    writeFileSync(fixture, JSON.stringify({ id: 'photo', name: 'Photo', entry: 'https://photo--alice.elanous.app/', allow: ['camera'] }));
    const { requestOpenApp, cellLayoutPolicy } = await import(pwa + 'lib/cell-layout.ts');
    for (const desktop of [true, false]) {
      const page = await renderPwa(pwa + 'components/cells/CellShell.tsx', 'CellShell', () => ({}),
        { children: 'Conversation', Terminal: () => null },
        { url: 'https://device/app/chat/', userAgent: desktop ? 'Electron/45.6.1' : 'Chrome/131' });
      try {
        const { window, doc } = page;
        const open = () => page.act(() => {
          requestOpenApp(window.localStorage, cellLayoutPolicy(), null, JSON.parse(readFileSync(fixture, 'utf8')));
          window.dispatchEvent(new window.Event('popstate'));
        });
        await open();
        const first = doc.querySelector('[data-cell-kind="app"]');
        await open();
        check('same app stays mounted', [doc.querySelectorAll('[data-cell-kind="app"]').length,
          doc.querySelector('[data-cell-kind="app"]') === first], [1, true]);
        check('one focused app after repeat open', doc.querySelectorAll('[data-cell-kind="app"][data-cell-focused="true"]').length, 1);
        const frame = doc.querySelector('iframe[data-elanous-app-cell]');
        const link = doc.querySelector('[data-elanous-app-outside] a');
        if (desktop) {
          check('desktop frame', [frame?.getAttribute('name'), frame?.getAttribute('allow'), link === null],
            ['elanous-app:photo', "camera; microphone 'none'", true]);
        } else {
          check('unguarded browser', [frame === null, link?.getAttribute('href'), link?.getAttribute('rel')],
            [true, 'https://photo--alice.elanous.app/', 'noopener noreferrer']);
        }
      } finally { await page.close(); }
    }
    return failures.length ? { ok: false, reason: failures[0]!, diff: failures.join(', ') } : { ok: true };
  },
}];
