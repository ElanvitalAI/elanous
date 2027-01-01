import { utimesSync } from 'node:fs';
import { join } from 'node:path';
import { createRequire } from 'node:module';
import { handleDesignDocs } from '../../../nexus/api/design-docs.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';
import { madeUp } from './docs-made-up-set.js';
import { pagePart, screen } from './docs-screen.js';

const requirePwa = createRequire(new URL('../../../../apps/pwa/package.json', import.meta.url));
const React = requirePwa('react') as { createElement: (...args: any[]) => unknown };

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'DOCS-DOOR-ON-DESIGN-HOME',
  title: 'The Design home leads to the documents of the open project',
  async run(ctx) {
    const failures: string[] = [];
    const check = (name: string, actual: unknown, expected: unknown) => {
      ctx.recorder.event('design.docs', { name, actual, expected });
      if (JSON.stringify(actual) !== JSON.stringify(expected)) failures.push(`${name}: expected ${JSON.stringify(expected)}, saw ${JSON.stringify(actual)}`);
    };
    const folder = join(ctx.universeRoot, 'booking');
    const empty = join(ctx.universeRoot, 'empty');
    madeUp(folder, { 'old.md': '# old', 'one.md': '# one', 'two.md': '# two', 'new.md': '# new' });
    madeUp(empty, {});
    // Distinct dates make the expected newest order independent of the filesystem clock.
    ['old.md', 'one.md', 'two.md', 'new.md'].forEach ( (name, index) => utimesSync(join(folder, name), index + 1, index + 1));
    const deps = { resolveRepository: () => ({ repoRoot: folder, repoSource: 'project' as const }), projectFolder: (id: string) => id === 'booking' ? folder : id === 'empty' ? empty : null };
    const client = { fetchResponse: (path: string, init?: RequestInit) => handleDesignDocs(new Request('http://pc' + path, init), deps) };
    const { DesignHomeView } = await pagePart('components/design/DesignHome');
    const { DaemonContext } = await pagePart('components/providers/DaemonProvider') as { DaemonContext: { Provider: unknown } };
    const saved = Object.getOwnPropertyDescriptor(globalThis, 'location');
    const show = (project: string) => {
      Object.defineProperty(globalThis, 'location', { configurable: true, value: { search: `?project=${project}` } });
      return function Home() { return React.createElement(DaemonContext.Provider, { value: { client } }, React.createElement(DesignHomeView, { boards: [], reason: null })); };
    };
    const page = await screen('http://pc/app/design/?project=booking');
    try {
      await page.show(show('booking'), {});
      check('door appears', await page.until(() => page.all('[data-el="design.home.docs-door"]').length === 1), true);
      const door = page.all('[data-el="design.home.docs-door"]')[0];
      check('four documents and the newest three', door?.textContent, 'Documents: 4new.md · two.md · one.md');
      check('door opens documents with project', door?.getAttribute('href'), '/design/docs?project=booking');
      await page.show(show('empty'), {});
      check('empty door appears', await page.until(() => page.all('[data-el="design.home.docs-door"]')[0]?.textContent === 'Make the first document'), true);
      check('empty action keeps project', page.all('[data-el="design.home.docs-door"]')[0]?.getAttribute('href'), '/design/docs?project=empty');
    } finally {
      await page.close();
      if (saved) Object.defineProperty(globalThis, 'location', saved); else Reflect.deleteProperty(globalThis, 'location');
    }
    if (failures.length) return simWorldFailure(failures.join('\n'), failures[0]);
    return { ok: true };
  },
}];
