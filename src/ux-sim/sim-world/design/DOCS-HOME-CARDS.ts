// The Design home shows a card for each project with documents, and «project documents» goes to one of them: the shipped home view over the
// real documents route and real files.
import { join } from 'node:path';
import { handleDesignDocs } from '../../../nexus/api/design-docs.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';
import { madeUp } from './docs-made-up-set.js';
import { pagePart, screen } from './docs-screen.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'DOCS-HOME-CARDS',
  title: 'A project with documents is a card on the Design home and one press opens its overview',
  async run(ctx) {
    const failures: string[] = [];
    const check = (name: string, actual: unknown, expected: unknown) => {
      ctx.recorder.event('design.docs', { name, actual, expected });
      if (JSON.stringify(actual) !== JSON.stringify(expected)) failures.push(name + ': expected ' + JSON.stringify(expected) + ', got ' + JSON.stringify(actual));
    };
    const folders: Record<string, string> = { booking: join(ctx.universeRoot, 'booking'), shop: join(ctx.universeRoot, 'shop'), bare: join(ctx.universeRoot, 'bare') };
    madeUp(folders.booking!, { 'docs/00-overview.md': '# 예약 앱 — 한 장 요약\n\n| 누가 | 무엇 |\n|---|---|\n| 손님 | **예약** |\n', 'docs/01-requirements.md': '# 요구서\n' });
    madeUp(folders.shop!, { 'docs/notes.md': '# 가게\n' });
    madeUp(folders.bare!, {});
    const projects = [{ id: 'booking', name: '예약 앱', primaryFolder: folders.booking }, { id: 'bare', name: '빈 곳', primaryFolder: folders.bare }, { id: 'shop', name: '가게', primaryFolder: folders.shop }];
    const deps = { resolveRepository: () => ({ repoRoot: folders.bare!, repoSource: 'project' as const }), projectFolder: (id: string) => folders[id] ?? null };
    const client = { fetchResponse: async (path: string, init?: RequestInit) => (path.startsWith('/v1/projects')
      ? Response.json({ projects }) : handleDesignDocs(new Request('http://pc' + path, init), deps)) };

    const { loadProjectDocs, rememberDocsProject } = await pagePart('lib/design/project-docs') as { loadProjectDocs: (c: typeof client) => Promise<{ id: string; count: number; first: string; preview: string[] }[]>; rememberDocsProject: (id: string) => void };
    const rows = await loadProjectDocs(client);
    check('the two projects with documents, not the empty one', rows.map((row) => [row.id, row.count, row.first]).sort(), [['booking', 2, 'docs/00-overview.md'], ['shop', 1, 'docs/notes.md']]);
    check('the first lines of the first page as words', rows.find((row) => row.id === 'booking')?.preview, ['예약 앱 — 한 장 요약', '누가 · 무엇', '손님 · 예약']);

    const { DesignHomeView } = await pagePart('components/design/DesignHome');
    const page = await screen('http://pc/app/design/');
    try {
      await page.show(DesignHomeView, { boards: [], projects: rows, reason: null });
      check('a card for each', page.all('[data-el="design.home.project"]').length, 2);
      const card = page.all('[data-project="booking"]')[0];
      check('name, number of documents and the page', [card?.textContent?.includes('예약 앱'), /2/u.test(card?.textContent ?? ''), card?.textContent?.includes('손님 · 예약')], [true, true, true]);
      check('one press opens its overview', card?.querySelector('a')?.getAttribute('href'), '/design/docs?project=booking&path=docs%2F00-overview.md');
      check('no line saying there is no project', page.all('[data-el="design.home.recent.empty"]').length, 0);
      check('with several and none used yet, project documents is a list', page.all('[data-el="design.home.docs"]')[0]?.getAttribute('aria-expanded'), 'false');
      await page.press(page.all('[data-el="design.home.docs"]')[0]!);
      check('of both', page.all('[data-el="design.home.docs.list"] a').length, 2);
      rememberDocsProject('shop');
      await page.show(DesignHomeView, { boards: [], projects: [...rows], reason: null });
      check('then it opens the one used last', await page.until(() => page.all('[data-el="design.home.docs"]')[0]?.getAttribute('href') === '/design/docs?project=shop&path=docs%2Fnotes.md'), true);
    } finally { await page.close(); }
    if (failures.length) return simWorldFailure(failures.join('\n'), failures[0]);
    return { ok: true };
  },
}];
