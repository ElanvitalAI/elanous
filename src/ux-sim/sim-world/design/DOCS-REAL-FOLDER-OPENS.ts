// The real documents are copied into a disposable project; only the shipped page and route see them.
import { cpSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { simWorldFailure, type SimWorldScenario } from '../types.js';
import { madeUp } from './docs-made-up-set.js';
import { pagePart, screen } from './docs-screen.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'DOCS-REAL-FOLDER-OPENS',
  title: 'The real project papers are listed and can be filtered',
  async run(ctx) {
    const failures: string[] = [];
    const check = (name: string, actual: unknown, expected: unknown): void => {
      ctx.recorder.event('design.docs.real', { name, actual, expected });
      if (JSON.stringify(actual) !== JSON.stringify(expected)) failures.push(`${name}: expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`);
    };
    const folder = join(ctx.universeRoot, 'project');
    const source = new URL('../../../../docs/conductor/', import.meta.url).pathname;
    mkdirSync(join(folder, 'docs'), { recursive: true });
    cpSync(source, join(folder, 'docs/conductor'), { recursive: true });
    const client = madeUp(folder, {});
    mkdirSync(join(folder, 'node_modules', 'hidden'), { recursive: true });
    writeFileSync(join(folder, 'node_modules', 'hidden', 'not-a-document.md'), '# not listed');
    for (const dir of ['ignored', 'sub/cache-one', 'sub/kept', 'sub/private', 'sub/ignore-me']) {
      mkdirSync(join(folder, dir), { recursive: true });
      writeFileSync(join(folder, dir, 'not-a-document.md'), '# test');
    }
    writeFileSync(join(folder, '.gitignore'), 'ignored/\ncache-*/\nsub/keep*\n!sub/kept/\n');
    writeFileSync(join(folder, 'sub', '.gitignore'), '/private/\nignore-*/\n');
    mkdirSync(join(folder, 'other'), { recursive: true });
    for (let i = 0; i < 5_000; i += 1) writeFileSync(join(folder, 'other', `${i}.txt`), ''); // not-policy: the edge case specifies 5,000 other files
    const start = performance.now();
    const response = await client.fetchResponse('/v1/design/docs');
    const listed = await response.json() as { files: { path: string }[] };
    const elapsed = performance.now() - start;
    ctx.recorder.event('design.docs.real', { name: 'list elapsed ms', actual: elapsed });
    const paths = listed.files.map((file) => file.path);
    check('CONDUCTOR is listed', paths.includes('docs/conductor/CONDUCTOR.md'), true);
    check('ignored folders are not listed', paths.filter((path) => ['ignored/', 'node_modules/', 'sub/cache-one/', 'sub/private/', 'sub/ignore-me/'].some((dir) => path.startsWith(dir))), []);
    check('a negated folder stays listed', paths.includes('sub/kept/not-a-document.md'), true);
    const drawings = readdirSync(source).filter((name) => name.endsWith('.excalidraw')).sort();
    check('three real drawings', drawings.length, 3);
    for (const name of ['CONDUCTOR.md', ...drawings]) {
      const path = `docs/conductor/${name}`;
      const opened = await (await client.fetchResponse(`/v1/design/docs?path=${encodeURIComponent(path)}`)).json() as { ok: boolean; text: string; version: string };
      check(`${name} opens through the route`, opened.ok, true);
      check(`${name} contents match the copy`, opened.text === readFileSync(join(folder, path), 'utf8'), true);
      if (name.endsWith('.excalidraw')) {
        const saved = await (await client.fetchResponse(`/v1/design/docs?path=${encodeURIComponent(path)}`, { method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ text: opened.text, version: opened.version }) })).json() as { ok: boolean };
        check(`${name} unchanged route save`, saved.ok, true);
        check(`${name} elements after route save`, JSON.parse(readFileSync(join(folder, path), 'utf8')).elements, JSON.parse(opened.text).elements);
      }
    }
    const page = await screen();
    try {
      const { DocTabs } = await pagePart('components/design/docs/DocTabs');
      await page.show(DocTabs, { client });
      await page.until(() => page.all('[data-el="design.docs.file"]').length > 0);
      // Desktop and phone lists are both mounted.
      check('the list appears', page.all('[data-el="design.docs.file"]').length, paths.length * 2); // not-policy: two responsive lists
      const input = page.all('input[type="search"]')[0];
      check('filter is present', !!input, true);
      if (input) {
        await page.send(input, 'onChange', { target: { value: 'CONDUCTOR.md' } });
        const shown = page.all('[data-el="design.docs.file"]').map((el) => el.getAttribute('title'));
        const matching = paths.filter((path) => path.toLowerCase().includes('conductor.md')).sort();
        check('typing filters the list', [...new Set(shown)].sort(), matching);
      }
    } finally { await page.close(); }
    if (failures.length) return simWorldFailure(failures.join('\n'), failures[0]);
    return { ok: true };
  },
}];
