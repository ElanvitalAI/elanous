// The shipped document page over the real documents route and a played board service.
import { join } from 'node:path';
import { readFileSync } from 'node:fs';
import { createDesignStore } from '../../../design/design-store.js';
import { handleDesignBoards } from '../../../nexus/api/design-boards.js';
import { exportDesignFrame } from '../../../../apps/desktop/src/design/design-store.js';
import { createDesignBoard } from '../../../design/design-model.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';
import { madeUp } from './docs-made-up-set.js';
import { pagePart, screen } from './docs-screen.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'DOCS-BOARDS-AS-TABS',
  title: 'Project screens stand beside files',
  async run(ctx) {
    const failures: string[] = [];
    const check = (name: string, actual: unknown, expected: unknown) => {
      ctx.recorder.event('design.docs', { name, actual, expected });
      if (JSON.stringify(actual) !== JSON.stringify(expected)) failures.push(`${name}: expected ${JSON.stringify(expected)}, saw ${JSON.stringify(actual)}`);
    };
    const folder = join(ctx.universeRoot, 'project');
    const files = madeUp(folder, { 'a.md': 'a', 'b.puml': 'b', 'c.puml': 'c' });
    files.put('.elanous/design/as-built.json', JSON.stringify({ at: '2026-01-01T00:00:00Z', documents: {
      'a.md': { builtFrom: 'ca978112ca1bbdcafac231b39a23dc4da786eff8147c4e72b9807785afee48bb' },
    } }));
    const board = createDesignBoard({ id: 'first', projectId: 'project-one', title: 'First screen', frames: [
      { id: 'alpha', title: 'Alpha', stepId: null, device: 'web', width: 320, height: 200, fill: '#abcdef', layers: [{ id: 'a', name: 'Alpha text', kind: 'text', text: 'First frame', tokenRefs: {}, at: { x: 10, y: 10, w: 100, h: 30 } }] },
      { id: 'beta', title: 'Beta', stepId: null, device: 'web', width: 640, height: 400, layers: [{ id: 'b', name: 'Beta text', kind: 'text', text: 'Second frame', tokenRefs: {} }] },
    ] });
    const store = createDesignStore({ projectRoot: folder });
    store.saveBoard(board);
    store.saveBoard(createDesignBoard({ id: 'second', projectId: 'project-one', title: 'Second screen' }));
    store.saveBoard(createDesignBoard({ id: 'away', projectId: 'project-one', title: 'Put away', archivedAt: '2026-01-01' }));
    const client = { fetchResponse: async (path: string, init?: RequestInit) => {
      if (path.startsWith('/v1/design/boards')) return handleDesignBoards(new Request(`http://pc${path}`, init), path.split('?')[0]!, {
        resolveRepository: () => ({ repoRoot: folder, repoSource: 'project' }), projectFolder: () => folder, isDirectory: () => true,
      });
      const url = new URL(path, 'http://pc');
      url.searchParams.delete('project'); // The fake service resolves this one made-up project to its folder.
      return files.fetchResponse(`${url.pathname}${url.search}`, init);
    } };
    const { DocTabs } = await pagePart('components/design/docs/DocTabs');
    const page = await screen('http://here.test/app/design/docs/?project=project-one');
    try {
      await page.show(DocTabs, { client });
      await page.until(() => page.all('aside [data-el="design.docs.screen"]').length === 2);
      check('three files and two screens', page.all('aside [data-el="design.docs.file"], aside [data-el="design.docs.screen"]').length, 5);
      check('put away board excluded', page.all('aside [data-el="design.docs.screen"]').map((el) => el.textContent).sort(), ['First screen', 'Second screen']);
      await page.press(page.all('aside [data-el="design.docs.screen"]').find((el) => el.textContent === 'First screen')!);
      await page.until(() => page.all('[data-el="design.docs.board.frame"]').length === 2);
      check('board opens as tab', page.all('[role="tab"]').map((el) => [el.getAttribute('title'), el.textContent]), [['board:first', 'First screen']]);
      const pictures = page.all('[data-el="design.docs.board.frame"] img');
      check('one picture for each frame', pictures.map((el) => el.getAttribute('alt')), ['Alpha', 'Beta']);
      check('first frame picture content', decodeURIComponent(pictures[0]?.getAttribute('src') ?? '').includes('#abcdef'), true);
      check('second frame picture content', decodeURIComponent(pictures[1]?.getAttribute('src') ?? '').includes('Second frame'), true);
      for (const [index, frame] of ['alpha', 'beta'].entries()) {
        const exported = await exportDesignFrame(folder, 'first', frame);
        const actual = decodeURIComponent((pictures[index]?.getAttribute('src') ?? '').split(',')[1] ?? '');
        check(`picture ${frame} matches the exported SVG`, actual, readFileSync(exported.find((path) => path.endsWith('.svg'))!, 'utf8'));
      }
      check('drawing keeps board and project', page.all('[data-el="design.docs.board.draw"]')[0]?.getAttribute('href'), '/design/studio?board=first&project=project-one');
      const document = page.all('aside [data-el="design.docs.file"]').find((el) => el.getAttribute('title') === 'a.md');
      if (document) await page.press(document); else failures.push('missing a.md');
      check('board and file tabs together', page.all('[role="tab"]').map((el) => el.getAttribute('title')), ['board:first', 'a.md']);
      check('file keeps its mark surface', page.all('[data-finger-mark-surface="a.md"]').length, 1);
      check('phone selector keeps board and file names', page.all('[data-el="design.docs.open-name"] option').map((el) => el.textContent), ['First screen', 'a.md']);
      check('phone selector truncates long names', page.all('[data-el="design.docs.open-name"]')[0]?.classList.contains('truncate'), true);
      check('file tab retains build badge', page.all('[data-el="design.docs.tabs"] [data-el="design.docs.as-built"]').map((el) => el.textContent), ['Built from this document']);
      check('board close uses its title', page.all('[data-el="design.docs.close"]')[0]?.getAttribute('aria-label'), 'Close First screen');

      const sharp = (await import('sharp')).default;
      const image = await sharp({ create: { width: 4, height: 4, channels: 4, background: '#ff0000' } }).png().toBuffer();
      store.saveBoard(createDesignBoard({ id: 'warped', projectId: 'project-one', title: 'Warped', frames: [{
        id: 'picture', title: 'Picture', stepId: null, device: 'web', width: 20, height: 20,
        layers: [{ id: 'mark', name: 'Mark', kind: 'image', tokenRefs: {}, imageSrc: `data:image/png;base64,${image.toString('base64')}`,
          at: { x: 0, y: 0, w: 10, h: 10 }, style: { corners: [{ x: 2, y: 0 }, { x: 8, y: 0 }, { x: 10, y: 10 }, { x: 0, y: 10 }] } }],
      }] }));
      const warpedExport = await exportDesignFrame(folder, 'warped', 'picture');
      const svg = readFileSync(warpedExport.find((path) => path.endsWith('.svg'))!, 'utf8');
      check('warped SVG embeds projected image', /<image[^>]*href="data:image\/png;base64,[^"]+"[^>]*width="10"[^>]*height="10"/u.test(svg), true);
      check('warped SVG is not the original flat image', svg.includes(image.toString('base64')), false);
      const png = await sharp(warpedExport.find((path) => path.endsWith('.png'))!).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
      const center = (5 * png.info.width + 5) * png.info.channels;
      check('warped PNG retains red image', [...png.data.subarray(center, center + 3)], [255, 0, 0]);
    } finally { await page.close(); }
    if (failures.length) return simWorldFailure(failures.join('\n'), failures[0]);
    return { ok: true };
  },
}];
