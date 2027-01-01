// The documents of a project, through the page's own client and the real route, over a real folder on the disk. Only the wire between is short.
import { chmodSync, mkdirSync, readdirSync, readFileSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { list, read, readPicture, write, writeBlob, type DocsClient } from '../../../../apps/pwa/src/lib/design/design-docs-client.js';
import { handleDesignDocs } from '../../../nexus/api/design-docs.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const PNG = Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3]);

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'DESIGN-DOCS-OF-A-PROJECT',
  title: 'Design lists, reads and saves the documents of a project and touches nothing else',
  async run(ctx) {
    const failures: string[] = [];
    const check = (name: string, actual: unknown, expected: unknown) => {
      ctx.recorder.event('design.docs', { name, actual, expected });
      if (JSON.stringify(actual) !== JSON.stringify(expected)) failures.push(`${name}: expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`);
    };
    const folder = join(ctx.universeRoot, 'project'), outside = join(ctx.universeRoot, 'outside');
    const put = (path: string, text: string | Uint8Array) => { mkdirSync(join(path, '..'), { recursive: true }); writeFileSync(path, text); };
    const text = '# 계획\r\n\r\n첫 줄\n';
    put(join(folder, 'docs/계획.md'), text);
    chmodSync(join(folder, 'docs/계획.md'), 0o640);
    put(join(folder, 'docs/map.excalidraw'), '{"type":"excalidraw","elements":[]}');
    put(join(folder, 'docs/note.excalidraw.md'), 'a drawing in a note');
    put(join(folder, 'paper.pdf'), '%PDF-1.7 fixture');
    put(join(folder, 'tokens.json'), '{}');
    for (const hidden of ['credentials.md', '.env.md', '.git-notes/a.md', 'node_modules/x/README.md']) put(join(folder, hidden), 'not shown');
    put(join(folder, 'other-checkout/README.md'), 'another project');
    put(join(folder, 'other-checkout/.git'), 'gitdir: elsewhere');
    put(join(outside, 'private.md'), 'private');
    symlinkSync(join(outside, 'private.md'), join(folder, 'docs/link.md'));
    symlinkSync(outside, join(folder, 'docs/away'));

    const client: DocsClient = { fetchResponse: async (path, init) =>
      handleDesignDocs(new Request(`http://pc${path}`, init), { resolveRepository: () => ({ repoRoot: folder, repoSource: 'project' }), projectFolder: () => null }) };

    const seen = await list(client);
    check('the documents, and only they', seen.files.map((f) => [f.path, f.kind, f.editable]), [
      ['docs/map.excalidraw', 'excalidraw', true], ['docs/note.excalidraw.md', 'excalidraw', false], ['docs/계획.md', 'markdown', true], ['paper.pdf', 'pdf', false]]);
    const plan = await read(client, 'docs/계획.md');
    check('the text comes as it is', plan.ok && plan.text, text);
    const paper = await read(client, 'paper.pdf');
    check('a PDF comes as bytes', paper.ok && await paper.blob?.text(), '%PDF-1.7 fixture');

    const reason = (r: { ok: boolean; reason?: string }) => (r.ok ? 'done' : r.reason);
    for (const [path, expected] of [['../outside/private.md', 'outside'], ['docs/../../outside/private.md', 'outside'], [join(outside, 'private.md'), 'outside'],
      ['docs/link.md', 'outside'], ['docs/away/private.md', 'outside'], ['.env.md', 'outside'], ['credentials.md', 'not-a-document'], ['tokens.json', 'not-a-document'], ['docs/none.md', 'gone']] as const) {
      check(`reading ${path}`, reason(await read(client, path)), expected);
    }
    if (!plan.ok) return simWorldFailure(failures.join('\n'), failures[0]);

    const saved = await write(client, 'docs/계획.md', `${text}둘째 줄\n`, plan.version);
    check('a save is on the disk', [reason(saved), readFileSync(join(folder, 'docs/계획.md'), 'utf8')], ['done', `${text}둘째 줄\n`]);
    check('the file keeps who may read it', statSync(join(folder, 'docs/계획.md')).mode & 0o777, 0o640);
    writeFileSync(join(folder, 'docs/계획.md'), 'saved by another program');
    check('a change by another program is not written over', [reason(await write(client, 'docs/계획.md', 'mine', saved.ok ? saved.version : '')), readFileSync(join(folder, 'docs/계획.md'), 'utf8')], ['changed', 'saved by another program']);
    const again = await read(client, 'docs/계획.md');
    const both = await Promise.all(['one', 'two'].map((mine) => write(client, 'docs/계획.md', mine, again.ok ? again.version : '')));
    check('of two saves at the same time one is told', both.map(reason).sort(), ['changed', 'done']);
    for (const [path, expected] of [['docs/link.md', 'outside'], ['docs/away/private.md', 'outside'], ['../outside/private.md', 'outside'], ['paper.pdf', 'not-editable'], ['tokens.json', 'not-editable'], ['docs/new.md', 'gone']] as const) {
      check(`writing ${path}`, reason(await write(client, path, 'x', plan.version)), expected);
    }
    check('outside nothing changed', readFileSync(join(outside, 'private.md'), 'utf8'), 'private');

    const picture = new Blob([PNG], { type: 'image/png' });
    check('a new picture is added with its folder', reason(await writeBlob(client, 'docs/assets/one.png', picture)), 'done');
    check('it is never written over', reason(await writeBlob(client, 'docs/assets/one.png', picture)), 'exists');
    check('a picture that is none is refused', reason(await writeBlob(client, 'docs/assets/two.png', new Blob(['<html>'], { type: 'image/png' }))), 'not-editable');
    check('a picture through a link is refused', reason(await writeBlob(client, 'docs/away/one.png', picture)), 'outside');
    const shown = await readPicture(client, 'docs/assets/one.png');
    check('the page can show it', shown.ok && [shown.blob.type, shown.blob.size], ['image/png', PNG.length]);
    check('no file of the work is left', [...readdirSync(join(folder, 'docs')), ...readdirSync(join(folder, 'docs/assets'))].filter((name) => name.endsWith('.tmp')), []);
    if (failures.length) return simWorldFailure(failures.join('\n'), failures[0]);
    return { ok: true };
  },
}];
