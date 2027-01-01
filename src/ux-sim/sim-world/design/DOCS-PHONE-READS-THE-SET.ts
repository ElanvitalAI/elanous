// The documents of a project on a phone through a web link: the link's own door, the shipped page part and real files.
import { readFileSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { list, read, write, type DocsClient } from '../../../../apps/pwa/src/lib/design/design-docs-client.js';
import { handleDesignDocs } from '../../../nexus/api/design-docs.js';
import { designLinkDoor, endDesignLink, makeDesignLink } from '../../../nexus/api/design-link.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';
import { madeUp } from './docs-made-up-set.js';
import { pagePart } from './docs-screen.js';
import { phoneScreen } from './docs-phone-screen.js';

const SET = { 'docs/01-requirements.md': '# 요구사항\n', 'docs/ux-flow.excalidraw': '{"type":"excalidraw","elements":[]}', 'docs/paper.pdf': '%PDF-1.7 fixture',
  'docs/architecture.canvas': '{"nodes":[{"id":"phone-note","type":"text","text":"Phone map note","x":0,"y":0,"width":200,"height":100}],"edges":[]}', 'README.md': 'not part of the set' };

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'DOCS-PHONE-READS-THE-SET',
  title: 'A web link reads the documents of its own project on a phone and changes nothing',
  async run(ctx) {
    const failures: string[] = [];
    const check = (name: string, actual: unknown, expected: unknown) => {
      ctx.recorder.event('design.docs', { name, actual, expected });
      if (JSON.stringify(actual) !== JSON.stringify(expected)) failures.push(`${name}: expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`);
    };
    const folder = join(ctx.universeRoot, 'project'), other = join(ctx.universeRoot, 'other'), dir = join(ctx.universeRoot, 'config');
    madeUp(folder, SET); madeUp(other, { 'docs/secret-plan.md': 'of another project' });
    writeFileSync(join(folder, 'docs/paper.pdf'), readFileSync(new URL('../../../graph-runner/capability-providers/fixtures/requirements.pdf', import.meta.url)));
    const door = { trusted: true, dir, boards: () => new Response('{}'),
      docs: (req: Request, of: string) => handleDesignDocs(req, { resolveRepository: () => ({ repoRoot: of, repoSource: 'project' }), projectFolder: () => other }) };
    const phone = async (want: Parameters<typeof makeDesignLink>[0]) => {
      const made = makeDesignLink(want, dir);
      const opened = await designLinkDoor(new Request(`http://pc/design-link/${made.key}`), door);
      const cookie = (opened?.headers.getSetCookie() ?? []).find((c) => c.includes('Path=/v1/design/docs'))?.split(';')[0];
      const client: DocsClient = { lookOnly: true, fetchResponse: async (path, init) => {
        const headers = new Headers(init?.headers);
        headers.set('cookie', cookie ?? `elanous_design_link=${made.key}`);
        return (await designLinkDoor(new Request(`http://pc${path}`, { ...init, headers }), door)) ?? new Response('{"error":"unauthorized"}', { status: 401 });
      } };
      return { client, cookie, made };
    };
    const reason = (r: { ok: boolean; reason?: string }) => (r.ok ? 'done' : r.reason);

    const plain = await phone({ folder, look: true });
    check('a link for every board made without the tick reads no document', [plain.cookie, (await plain.client.fetchResponse('/v1/design/docs')).status], [undefined, 403]);
    const link = await phone({ folder, look: true, docs: true });
    const seen = await list(link.client);
    check('the documents under docs/, none editable, and no place on the computer', [seen.files.map((f) => [f.path, f.editable]), seen.folder],
      [[['docs/01-requirements.md', false], ['docs/architecture.canvas', false], ['docs/paper.pdf', false], ['docs/ux-flow.excalidraw', false]], '']);
    for (const path of Object.keys(SET).filter((p) => p.startsWith('docs/'))) check(`reading ${path}`, reason(await read(link.client, path)), 'done');
    for (const path of ['docs/01-requirements.md', 'docs/ux-flow.excalidraw', 'docs/paper.pdf', 'docs/architecture.canvas']) {
      const before = readFileSync(join(folder, path));
      const opened = await read(link.client, path);
      check(`cannot save ${path}`, [reason(await write(link.client, path, 'changed', opened.ok ? opened.version : '')), readFileSync(join(folder, path)).equals(before)], ['not-editable', true]);
    }
    for (const path of ['README.md', '../other/docs/secret-plan.md', 'docs/../../other/docs/secret-plan.md', join(other, 'docs/secret-plan.md')]) check(`not readable: ${path}`, reason(await read(link.client, path)), 'outside');
    const named = await link.client.fetchResponse('/v1/design/docs?path=docs%2Fsecret-plan.md&project=other');
    check('naming another project opens nothing of it', [(await named.text()).includes('of another project'), named.status], [false, 404]);

    // CSS is a browser device, not a document viewer. The shipped drawing code is not substituted.
    Bun.plugin({ name: 'drawing-css', setup(build) { build.module('@excalidraw/excalidraw/index.css', () => ({ exports: {}, loader: 'object' })); } });
    const { DocsOnLink } = await pagePart('app/design/link/DocsOnLink');
    const globals = globalThis as unknown as Record<string, unknown>;
    const previousWorker = globals.pdfjsWorker;
    const requirePwa = createRequire(new URL('../../../../apps/pwa/package.json', import.meta.url));
    globals.pdfjsWorker = await import(requirePwa.resolve('pdfjs-dist/legacy/build/pdf.worker.mjs'));
    const page = await phoneScreen();
    try {
      await page.show(DocsOnLink, { client: link.client });
      check('the page offers the documents', await page.until(() => page.all('[data-el="design.link.docs.open"]').length === 1), true);
      await page.press(page.all('[data-el="design.link.docs.open"]')[0]!);
      check('and lists them', await page.until(() => new Set(page.all('[data-el="design.docs.file"]').map((b) => b.getAttribute('title'))).size === 4), true);
      check('with no way to make a map or leave for the app', page.all('[data-el="design.docs.unfold"], [data-el="design.docs.boards"]').length, 0);
      for (const [path, viewer] of [
        ['docs/01-requirements.md', 'markdown'], ['docs/ux-flow.excalidraw', 'excalidraw'], ['docs/paper.pdf', 'pdf'], ['docs/architecture.canvas', 'canvas'],
      ] as const) {
        const file = page.all('[data-el="design.docs.file"]').find((el) => el.getAttribute('title') === path);
        if (!file) { check(`file offered ${path}`, false, true); continue; }
        await page.press(file);
        check(`viewer opened ${path}`, await page.until(() => page.all(`[role="tabpanel"]:not([hidden]) [data-el="design.docs.${viewer}"]`).length === 1), true);
        if (viewer === 'markdown') check('markdown content is visible', page.text().includes('요구사항'), true);
        if (viewer === 'excalidraw') check('drawing canvas is interactive and opened in view mode', await page.until(() => page.all('[role="tabpanel"]:not([hidden]) canvas.interactive').length > 0), true);
        if (viewer === 'pdf') check('PDF has one page', await page.until(() => page.all('[role="tabpanel"]:not([hidden]) [data-page]').length === 1), true);
        if (viewer === 'canvas') check('map contains its note', page.all('[data-node="phone-note"]').map((el) => el.textContent), ['Phone map note']);
        check(`no save control ${path}`, page.all('[role="tabpanel"]:not([hidden]) [data-el="design.docs.save"], [data-el="design.docs.bar"] [data-el="design.docs.save"]').length, 0);
        await page.press(page.all('[data-el="design.docs.files-button"]')[0]!);
      }
    } finally { await page.close(); globals.pdfjsWorker = previousWorker; }

    const narrow = await phone({ folder, boards: ['one'], look: true, docs: true });
    check('a link for one drawing reads no document', [narrow.cookie, (await narrow.client.fetchResponse('/v1/design/docs')).status], [undefined, 403]);
    endDesignLink(link.made.id, dir);
    const ended = await link.client.fetchResponse('/v1/design/docs?path=docs%2F01-requirements.md');
    check('an ended link gives no document', [ended.status, (await ended.text()).includes('요구사항')], [401, false]);
    const page410 = await designLinkDoor(new Request(`http://pc/design-link/${link.made.key}`), door);
    check('and says in one sentence that it ended', [page410?.status, (await page410!.text()).includes('이 링크는 끝났습니다')], [410, true]);
    if (failures.length) return simWorldFailure(failures.join('\n'), failures[0]);
    return { ok: true };
  },
}];
