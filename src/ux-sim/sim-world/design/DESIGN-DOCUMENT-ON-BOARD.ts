// DESIGN-EMBEDS — a Markdown file dropped on the shipped board page: it becomes a file of the project, stands on the board as text and as a picture,
// follows the file, opens by a double press, copies without its words, and by a web link is only its picture.
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { applyCanvasOps } from '../../../design/canvas-ops.js';
import { createDesignBoard, type DesignBoard, type DesignLayer } from '../../../design/design-model.js';
import { createDesignStore } from '../../../design/design-store.js';
import { embedOf } from '../../../design/embeds/embed-ref.js';
import { handleDesignBoards } from '../../../nexus/api/design-boards.js';
import { handleDesignDocs } from '../../../nexus/api/design-docs.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';
import { pagePart, screen } from './docs-screen.js';

const AT = '2026-12-31T00:00:00.000Z', WORD = 'only-in-the-file';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'DESIGN-DOCUMENT-ON-BOARD',
  title: 'A written document stands on a board, follows its file, and is only a picture for whoever has no file',
  async run(ctx) {
    const failures: string[] = [], root = join(ctx.universeRoot, 'trip');
    const check = (name: string, actual: unknown, expected: unknown): void => {
      ctx.recorder.event('design.embeds', { name, actual, expected });
      if (JSON.stringify(actual) !== JSON.stringify(expected)) failures.push(`${name}: expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`);
    };
    mkdirSync(root, { recursive: true });
    const store = createDesignStore({ projectRoot: root });
    store.saveBoard(applyCanvasOps(createDesignBoard({ id: 'trip', projectId: 'p', title: '여행', updatedAt: AT }), [{ op: 'add-frame', id: 'page', title: '여행', width: 1200, height: 800 }], AT).board);
    const layers = (): readonly DesignLayer[] => store.loadBoard('trip')!.frames[0]!.layers;
    const deps = { resolveRepository: () => ({ repoRoot: root, repoSource: 'project' as const }), projectFolder: () => root, now: () => AT };
    const door = async (path: string, init?: RequestInit): Promise<Response> => path.startsWith('/v1/design/docs') ? handleDesignDocs(new Request(`http://pc${path}`, init), deps) : handleDesignBoards(new Request(`http://pc${path}`, init), path.split('?')[0]!, deps);
    const page = await screen('http://pc/app/design/studio/?board=trip');
    try {
      const { DesignStudio } = await pagePart('components/design/DesignStudio');
      const { studioDoor, studioDocs } = await pagePart('lib/design/studio-door') as { studioDoor: (c: unknown, id: string) => { look(): Promise<DesignBoard> }; studioDocs: (c: unknown) => object };
      const { viewerFor } = await pagePart('components/design/docs/viewers');
      const client = { fetchResponse: door }, studio = { ...studioDoor(client, 'trip'), ...studioDocs(client) };
      await page.show(DesignStudio, { board: await studio.look(), door: studio, viewers: viewerFor });
      const stage = page.all('[data-el="design.studio.stage"]')[0]!, root0 = page.all('[data-el="design.studio"]')[0]!, box = (stage as unknown as { getBoundingClientRect(): { left: number; top: number } }).getBoundingClientRect();
      const file = new File([`# 봄 여행\n\n${WORD}\n`], '../../계획.md', { type: 'text/markdown' });
      await page.send(stage, 'onDrop', { preventDefault: () => undefined, clientX: box.left + 200, clientY: box.top + 200, dataTransfer: { files: [file], types: ['Files'], getData: () => '' } });
      const ref = () => { const one = store.loadBoard('trip')!.frames.flatMap((f) => f.layers).find((l) => embedOf(l)); return one ? { layer: one, ref: embedOf(one)! } : null; };
      check('the dropped file is a document of the board with its picture', await page.until(() => ref()?.ref.seen.length === 64), true);
      check('it is a file of the project, whatever its name says', [ref()?.ref.path, existsSync(join(root, 'docs/embeds/계획.md')), existsSync(join(ctx.universeRoot, '계획.md'))], ['docs/embeds/계획.md', true, false]);
      check('the board holds none of its words', readFileSync(join(root, '.elanous/design/boards/trip.json'), 'utf8').includes(WORD), false);
      check('the page shows its picture', await page.until(() => page.all('image').some((i) => i.getAttribute('href') === ref()!.layer.imageSrc)), true);

      const was = ref()!.layer.imageSrc;
      writeFileSync(join(root, 'docs/embeds/계획.md'), `# 여름 여행\n\n${WORD}\n`);
      check('the board follows the file', await page.until(() => page.all('image').some((i) => { const href = i.getAttribute('href'); return href === ref()!.layer.imageSrc && href !== was; })), true);

      const clip = new Map<string, string>();
      check('the part is chosen after the drop', page.all('[data-el="design.studio.selection"], [data-el="design.studio.frame-row"][aria-pressed="true"]').length > 0, true);
      const row = page.all('[data-el="design.studio.layer"]')[0]!;
      await page.press(row);
      await page.send(root0, 'onCopy', { preventDefault: () => undefined, target: { closest: () => null }, clipboardData: { setData: (kind: string, text: string) => { clip.set(kind, text); } } });
      const copied = [...clip.values()].join('\n');
      check('the clipboard names the document and holds none of its words', [copied.includes('docs/embeds/계획.md'), copied.includes(WORD)], [true, false]);
      await page.send(root0, 'onPaste', { preventDefault: () => undefined, target: { closest: () => null }, clipboardData: { files: [], getData: (kind: string) => clip.get(kind) ?? '' } });
      check('pasted, it shows the same document', await page.until(() => { const all = store.loadBoard('trip')!.frames.flatMap((f) => f.layers).map((l) => embedOf(l)?.path); return all.length === 2 && all[0] === all[1]; }), true);

      check('its page can be opened from the side', page.all('[data-el="design.embed.open"]').length, 1);
      await page.press(page.all('[data-el="design.embed.open"]')[0]!);
      check('it opens large', page.all('[data-el="design.embed.sheet"]').length, 1);
      await page.press(page.all('[data-el="design.embed.close"]')[0]!);
      check('and closes again', page.all('[data-el="design.embed.sheet"]').length, 0);

      // The outside door of a headquarters: the document that stands there is opened and written, none is put on the board.
      const outside = { fetchResponse: async (path: string, init?: RequestInit): Promise<Response> => path.startsWith('/v1/design/docs') ? door(path, init) : handleDesignBoards(new Request(`http://pc${path}`, init), path.split('?')[0]!, { ...deps, embeds: 'open' }) };
      const far = { ...studioDoor(outside, 'trip'), ...studioDocs(outside), docsStay: true };
      await page.show(DesignStudio, { key: 'outside', board: await far.look(), door: far, viewers: () => () => null });
      check('from outside there is a way into the document and none to put one', [page.all('[data-el="design.studio.open-document"]').length, page.all('[data-el="design.studio.document"]').length], [1, 0]);
      await page.press(page.all('[data-el="design.studio.open-document"]')[0]!);
      check('that document opens large', page.all('[data-el="design.embed.sheet"]').map((one) => one.getAttribute('aria-label')), ['docs/embeds/계획.md']);
      await page.press(page.all('[data-el="design.embed.close"]')[0]!);
      const before = ref()!.layer.imageSrc;
      const file2 = '/v1/design/docs?path=' + encodeURIComponent('docs/embeds/계획.md'), now = await (await door(file2)).json() as { version: string };
      check('saved', (await outside.fetchResponse(file2, { method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ text: `# 가을 여행\n\n${WORD}\n`, version: now.version }) })).status, 200);
      check('and the open board draws it again by itself', await page.until(() => page.all('image').some((i) => { const href = i.getAttribute('href'); return href === ref()!.layer.imageSrc && href !== before; })), true);

      rmSync(join(root, 'docs/embeds/계획.md'));
      const seen = await (await handleDesignBoards(new Request('http://pc/v1/design/boards/trip'), '/v1/design/boards/trip', { ...deps, embeds: false })).json() as { board: DesignBoard };
      const text = JSON.stringify(seen);
      check('without the file the picture stays, and a web link gets nothing but the picture', [text.includes(ref()!.layer.imageSrc!), text.includes('계획.md'), text.includes(WORD)], [true, false, false]);
      check('a web link cannot put a document', (await handleDesignBoards(new Request('http://pc/v1/design/boards/trip', { method: 'POST', body: JSON.stringify({ action: 'canvas-ops', ops: [{ op: 'add-embed', frame: 'page', embed: { kind: 'markdown', name: 'x', text: 'x' } }] }) }), '/v1/design/boards/trip', { ...deps, embeds: false })).status, 403);
      check('a path outside the project is refused', (await door('/v1/design/boards/trip', { method: 'POST', body: JSON.stringify({ action: 'canvas-ops', ops: [{ op: 'add-embed', frame: 'page', embed: { kind: 'markdown', doc: 'docs/../../secret.md' } }] }) })).status, 422);
      check('the frame of the board is untouched by refusals', layers().every((l) => l.id !== 'x'), true);
    } finally { await page.close(); }
    if (failures.length) return simWorldFailure(failures.join('\n'), failures[0]);
    return { ok: true };
  },
}];
