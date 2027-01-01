// A selected export is one prerequisite for a future external document share.
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { handleDesignDocs } from '../../../nexus/api/design-docs.js';
import { designLinkDoor, makeDesignLink } from '../../../nexus/api/design-link.js';
import { handleDesignLinks } from '../../../nexus/api/design-link-desk.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const original: SimWorldScenario = {
  id: 'DOCS-SHARE-LOOK-ONLY-LINK',
  title: 'An exported selection contains only the chosen documents',
  async run(ctx) {
    const folder = join(ctx.universeRoot, 'project');
    mkdirSync(join(folder, 'docs'), { recursive: true });
    for (const [name, text] of [['one', 'FIRST-CONTENT'], ['two', 'SECOND-CONTENT'], ['private', 'PRIVATE-CONTENT']]) writeFileSync(join(folder, 'docs', `${name}.md`), `# ${text}\n`);
    const response = await handleDesignDocs(new Request('http://local/v1/design/docs?action=export', {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ audience: 'developer', paths: ['docs/one.md', 'docs/two.md'] }),
    }), { resolveRepository: () => ({ repoRoot: folder, repoSource: 'project' }) });
    if (response.status !== 200) return simWorldFailure('export failed', `expected 200, saw ${response.status}: ${await response.text()}`);
    const result = await response.json() as { html: string };
    const html = readFileSync(join(folder, result.html), 'utf8');
    const actual = [html.includes('FIRST-CONTENT'), html.includes('SECOND-CONTENT'), html.includes('PRIVATE-CONTENT')];
    ctx.recorder.event('design.selected-export', { actual });
    if (JSON.stringify(actual) !== JSON.stringify([true, true, false])) return simWorldFailure('selection mismatch', `expected [true,true,false], saw ${JSON.stringify(actual)}`);
    return { ok: true as const };
  },
};
export const simWorldScenarios: readonly SimWorldScenario[] = [original, {
  id: 'DOCS-SHARE-LOOK-ONLY-LINK-C1',
  title: 'A document link opens only its selection until it is ended',
  async run(ctx) {
    const folder = join(ctx.universeRoot, 'project'), dir = join(ctx.universeRoot, 'config');
    mkdirSync(join(folder, 'docs'), { recursive: true });
    for (const [name, text] of [['one', 'FIRST'], ['two', 'SECOND'], ['private', 'SECRET']]) writeFileSync(join(folder, 'docs', `${name}.md`), text!);
    writeFileSync(join(folder, 'README.md'), 'PROJECT SECRET');
    const dot = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8/5+hHgAHggJ/PchI7wAAAABJRU5ErkJggg==', 'base64');
    mkdirSync(join(folder, 'docs', 'img'));
    for (const place of ['docs/img/shown.png', 'docs/img/beside.png', 'docs/img/named.png', 'docs/img/theirs.png', 'outside.png']) writeFileSync(join(folder, place), dot);
    writeFileSync(join(folder, 'docs', 'two.md'), 'SECOND\n\n![a](img/shown.png)\n\n![b](../outside.png)\n\n`![c](img/named.png)`\n');
    writeFileSync(join(folder, 'docs', 'private.md'), 'SECRET\n\n![d](img/theirs.png)\n');
    const desk = { dir, place: async () => ({ folder, boards: ['other'] }), base: async () => 'http://local' };
    const post = (body: unknown) => handleDesignLinks(new Request('http://local/v1/design/links', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }), desk);
    const madeResponse = await post({ action: 'make', docPaths: ['docs/one.md', 'docs/two.md'], days: 1 });
    if (madeResponse.status !== 200) return simWorldFailure('creation failed', await madeResponse.text());
    const made = await madeResponse.json() as { id: string; url: string };
    const door = { trusted: true, dir, boards: () => Response.json({ boards: [{ id: 'other' }] }), docs: (req: Request, root: string) => handleDesignDocs(req, { resolveRepository: () => ({ repoRoot: root, repoSource: 'project' }) }) };
    const opened = await designLinkDoor(new Request(made.url), door);
    const cookie = opened?.headers.getSetCookie().find((c) => c.includes('Path=/v1/design/docs'))?.split(';')[0];
    if (!cookie) return simWorldFailure('link did not open', `status ${opened?.status}`);
    const ask = async (path: string, init: RequestInit = {}) => designLinkDoor(new Request(`http://local${path}`, { ...init, headers: { cookie } }), door);
    const listing = await (await ask('/v1/design/docs'))?.json() as { files: { path: string; editable: boolean }[] };
    const listBoards = await (await ask('/v1/design/boards'))?.json() as { boards: unknown[] };
    const first = await (await ask('/v1/design/docs?path=docs%2Fone.md'))?.json() as { text?: string };
    const second = await (await ask('/v1/design/docs?path=docs%2Ftwo.md'))?.json() as { text?: string };
    const forbidden = await ask('/v1/design/docs?path=docs%2Fprivate.md');
    const outside = await ask('/v1/design/docs?path=README.md');
    const board = await ask('/v1/design/boards/other');
    const query = await ask('/v1/design/docs?action=search&words=SECRET');
    const duplicate = await ask('/v1/design/docs?path=docs%2Fone.md&path=docs%2Fprivate.md');
    const write = await ask('/v1/design/docs?path=docs%2Fone.md', { method: 'PUT' });
    const pictures: (number | undefined)[] = [];
    for (const place of ['docs/img/shown.png', 'docs/img/beside.png', 'docs/img/named.png', 'docs/img/theirs.png', 'outside.png']) pictures.push((await ask(`/v1/design/docs?path=${encodeURIComponent(place)}&raw=1`))?.status);
    const ended = await (await post({ action: 'end', id: made.id })).json() as { ok: boolean };
    const after = await ask('/v1/design/docs?path=docs%2Fone.md');
    const reopened = await designLinkDoor(new Request(made.url), door);
    const actual = [listing.files.map((f) => [f.path, f.editable]), listBoards.boards, first.text, second.text?.split('\n')[0], pictures, forbidden?.status, outside?.status, board?.status, query?.status, duplicate?.status, write?.status, ended.ok, after === undefined, reopened?.status];
    const expected = [[['docs/one.md', false], ['docs/two.md', false]], [], 'FIRST', 'SECOND', [200, 403, 403, 403, 400], 403, 400, 403, 403, 403, 400, true, true, 410];
    ctx.recorder.event('design.selected-link', { actual });
    if (JSON.stringify(actual) !== JSON.stringify(expected)) return simWorldFailure('selected link mismatch', `expected ${JSON.stringify(expected)}, saw ${JSON.stringify(actual)}`);
    return { ok: true as const };
  },
}, {
  id: 'DOCS-SHARE-LOOK-ONLY-LINK-C2',
  title: 'An expired link answers in one sentence',
  async run(ctx) {
    const folder = join(ctx.universeRoot, 'project');
    const dir = join(ctx.universeRoot, 'config');
    const expired = makeDesignLink({ folder, days: 1 }, dir, Date.parse('2020-01-01T00:00:00Z'));
    const answer = await designLinkDoor(new Request(`http://local/design-link/${expired.key}`), { trusted: true, dir, boards: () => new Response('{}') });
    const body = await answer?.text();
    const message = body?.match(/<p[^>]*>([^<]*)<\/p>/u)?.[1];
    ctx.recorder.event('design.expired-link', { status: answer?.status, message });
    if (answer?.status !== 410 || message !== '이 링크는 끝났습니다. 새 링크를 받아 주세요.' || !body?.includes('This link has ended; please ask for a new one.')) return simWorldFailure('expired response mismatch', `expected one sentence, saw ${JSON.stringify(message)}`);
    return { ok: true as const };
  },
}];
