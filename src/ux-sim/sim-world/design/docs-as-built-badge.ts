// Exercise the shipped documents list against a synthetic project and builder record.
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { handleDesignDocs } from '../../../nexus/api/design-docs.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';
import { pagePart, screen } from './docs-screen.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'DOCS-AS-BUILT-BADGE',
  title: 'Document build status in the project list',
  async run(ctx) {
    const folder = join(ctx.universeRoot, 'project');
    mkdirSync(join(folder, 'docs'), { recursive: true });
    writeFileSync(join(folder, 'docs/current.md'), 'Current\n');
    writeFileSync(join(folder, 'docs/changed.md'), 'Old\n');
    writeFileSync(join(folder, 'docs/differs.md'), 'Current\n');
    const list = async () => {
      const response = await handleDesignDocs(new Request('http://pc/v1/design/docs'), {
        resolveRepository: () => ({ repoRoot: folder, repoSource: 'project' }), projectFolder: () => null,
      });
      return await response.json() as { files: { path: string; asBuilt?: { state: string; builtFrom: string; differs?: string } }[] };
    };
    const changedUrl = 'http://pc/v1/design/docs?path=docs%2Fchanged.md';
    const deps = { resolveRepository: () => ({ repoRoot: folder, repoSource: 'project' as const }), projectFolder: () => null };
    const before = await (await handleDesignDocs(new Request(changedUrl), deps)).json() as { version: string };
    await handleDesignDocs(new Request(changedUrl, { method: 'PUT', body: JSON.stringify({ text: 'Current\n', version: before.version }) }), deps);
    const failures: string[] = [];
    const check = (name: string, actual: unknown, expected: unknown) => {
      if (JSON.stringify(actual) !== JSON.stringify(expected)) failures.push(`${name}: expected ${JSON.stringify(expected)}, observed ${JSON.stringify(actual)}`);
    };
    check('E1 no record', (await list()).files.map((file) => file.asBuilt ?? null), [null, null, null]);
    const { DocTabs } = await pagePart('components/design/docs/DocTabs');
    const client = { fetchResponse: (path: string, init?: RequestInit) => handleDesignDocs(new Request(`http://pc${path}`, init), {
      resolveRepository: () => ({ repoRoot: folder, repoSource: 'project' }), projectFolder: () => null,
    }) };
    const emptyPage = await screen();
    try {
      await emptyPage.show(DocTabs, { client });
      check('E1 file list loads', await emptyPage.until(() => emptyPage.all('[data-el="design.docs.file"]').length >= 3), true);
      check('E1 no badge on screen', emptyPage.all('[data-el="design.docs.as-built"]').length, 0);
    } finally { await emptyPage.close(); }
    mkdirSync(join(folder, '.elanous/design'), { recursive: true });
    writeFileSync(join(folder, '.elanous/design/as-built.json'), JSON.stringify({ at: '2026-01-01T00:00:00Z', documents: {
      'docs/current.md': { builtFrom: 'e52556597ee0b7811f34a46f70dfd5d51222da5f014926bd415fb9c2881a0624' },
      'docs/changed.md': { builtFrom: '4e82898f7e3ddcf8d4782cee34d28cb9ce960afa34d1494e333a42a2f206fa81' },
      'docs/differs.md': { builtFrom: 'e52556597ee0b7811f34a46f70dfd5d51222da5f014926bd415fb9c2881a0624', differs: 'The app omits the calendar.' },
    } }));
    const rows = (await list()).files;
    const row = (path: string) => rows.find((file) => file.path === path)?.asBuilt;
    check('current version status', row('docs/current.md')?.state, 'built');
    check('changed version status', row('docs/changed.md'), { builtFrom: '4e82898f7e3ddcf8d4782cee34d28cb9ce960afa34d1494e333a42a2f206fa81', state: 'changed' });
    check('builder explanation', row('docs/differs.md')?.differs, 'The app omits the calendar.');
    check('app differs status', row('docs/differs.md')?.state, 'differs');
    const page = await screen();
    try {
      await page.show(DocTabs, { client });
      check('list loads badges', await page.until(() => page.all('[data-el="design.docs.file"]').length >= 3), true);
      const file = (path: string) => page.all('[data-el="design.docs.file"]').find((element) => element.getAttribute('title') === path);
      check('current badge in list', file('docs/current.md')?.querySelector('[data-el="design.docs.as-built"]')?.textContent, 'Built from this document');
      check('changed badge in list', file('docs/changed.md')?.querySelector('[data-el="design.docs.as-built"]')?.textContent, 'Document changed since build');
      check('explanation in list', file('docs/differs.md')?.querySelector('[data-el="design.docs.as-built-explanation"]')?.textContent, 'The app omits the calendar.');
      for (const path of ['docs/current.md', 'docs/changed.md', 'docs/differs.md']) {
        const element = file(path);
        if (element) await page.press(element); else failures.push(`missing file row ${path}`);
      }
      const tabs = page.all('[data-el="design.docs.tabs"] [data-el="design.docs.as-built"]');
      check('tab badges', tabs.map((element) => element.textContent), ['Built from this document', 'Document changed since build', 'App differs from documentThe app omits the calendar.']);
      const diffButton = page.all('[data-el="design.docs.built-diff-button"]')[0];
      if (diffButton) {
        await page.press(diffButton);
        check('difference loads', await page.until(() => page.all('[data-el="design.docs.built-difference"] pre').length > 0), true);
        check('difference shows built and current text', page.all('[data-el="design.docs.built-difference"] pre')[0]?.textContent?.includes('- Old') && page.all('[data-el="design.docs.built-difference"] pre')[0]?.textContent?.includes('+ Current'), true);
      } else failures.push('changed document has no difference action');
    } finally { await page.close(); }
    ctx.recorder.event('design.docs.as-built', { failures });
    return failures.length ? simWorldFailure('as-built list evidence', failures.join(' | ')) : { ok: true };
  },
}];
