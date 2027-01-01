import JSZip from 'jszip';
import { mkdirSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { openPack, PACK_LIMITS, PACK_NOT_OPENED, type OpenPack } from '../../../../src/design/docs/pack/pack-open.js';
import { packAsProject } from '../../../../apps/pwa/src/lib/design/pack-as-project';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const hash = async (value: string) => [...new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(value)))].map((byte) => byte.toString(16).padStart(2, '0')).join('');

async function archive(changed = false): Promise<Uint8Array> {
  const first = '# Stranger plan';
  const second = 'keep this note';
  const manifest = {
    format: 'elanous-project', formatVersion: '1.0', needs: ['markdown'],
    project: { id: 'stranger', name: 'Stranger project', madeAt: '2026-12-31T00:00:00Z', madeBy: 'A made-up person' },
    files: [
      { path: 'docs/plan.md', kind: 'markdown', bytes: new TextEncoder().encode(first).byteLength, sha256: await hash(changed ? '# changed' : first) },
      { path: 'docs/note.md', kind: 'markdown', bytes: new TextEncoder().encode(second).byteLength, sha256: await hash(second) },
    ], map: { nodes: [{ id: 'plan', label: 'Plan' }, { id: 'note', label: 'Note' }] }, boards: [], structure: null, collaboration: [], state: {}, 'left out': [], thumbnail: null,
  };
  const zip = new JSZip();
  zip.file('mimetype', 'application/vnd.elanous.project+zip', { compression: 'STORE' });
  zip.file('elanous-project.json', JSON.stringify(manifest));
  zip.file('docs/plan.md', first);
  zip.file('docs/note.md', second);
  return zip.generateAsync({ type: 'uint8array', compression: 'DEFLATE' });
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'DOCS-PACK-LOOK-FIRST',
  title: 'A stranger project is looked at before it can touch the disk',
  async run(ctx) {
    const failures: string[] = [];
    const check = (name: string, actual: unknown, expected: unknown) => {
      ctx.recorder.event('design.pack-look-first', { name, actual, expected });
      if (JSON.stringify(actual) !== JSON.stringify(expected)) failures.push(`${name}: expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`);
    };
    mkdirSync(ctx.universeRoot, { recursive: true });
    const before = readdirSync(ctx.universeRoot);
    const pack: OpenPack = await openPack(await archive(true), 'stranger.elanous');
    const client = packAsProject(pack);
    const listed = await client.fetchResponse('/api/design/docs');
    const list = await listed.json() as { files: Array<{ path: string; changed?: boolean }> };
    const plan = list.files.find((file) => file.path === 'docs/plan.md');
    const note = list.files.find((file) => file.path === 'docs/note.md');
    check('C1 documents are listed for tabs and the map', [list.files.map((file) => file.path), pack.map !== null], [['docs/plan.md', 'docs/note.md'], true]);
    check('C1 opening leaves the universe disk untouched', readdirSync(ctx.universeRoot), before);
    check('C2 manifest mismatch is marked changed', [plan?.changed, note?.changed], [true, undefined]);
    const noteResponse = await client.fetchResponse('/api/design/docs?path=docs/note.md');
    check('C2 unaffected document still opens', [noteResponse.status, (await noteResponse.json() as { ok: boolean }).ok], [200, true]);
    check('E1 look-only client refuses saving', (await client.fetchResponse('/api/design/docs?path=docs/note.md', { method: 'PUT', body: '{}' })).status, 405);
    let invalid = '';
    try { await openPack(new TextEncoder().encode('not a zip'), 'bad.elanous'); } catch (error) { invalid = error instanceof Error ? error.message : String(error); }
    check('E2 invalid archive names the refusal', invalid, PACK_NOT_OPENED.notOne);
    // What the file says of its own sizes is not believed: a small one that grows without end stops at the limit, wherever it stands.
    const refusal = async (input: Parameters<typeof openPack>[0]): Promise<string> => { try { await openPack(input); return 'opened'; } catch (error) { return error instanceof Error ? error.message : String(error); } };
    const growing = async (where: string): Promise<Uint8Array> => {
      const zip = await JSZip.loadAsync(await archive()), zeros = new Uint8Array(PACK_LIMITS.entryBytes + 1), next = new JSZip();
      for (const name of ['mimetype', 'elanous-project.json', 'docs/plan.md', 'docs/note.md']) next.file(name, name === where ? zeros : await zip.file(name)!.async('uint8array'));
      return next.generateAsync({ type: 'uint8array', compression: 'DEFLATE' });
    };
    for (const where of ['mimetype', 'elanous-project.json', 'docs/plan.md']) check(`E3 ${where} that grows over the limit is stopped`, await refusal(await growing(where)), PACK_NOT_OPENED.tooLarge);
    let read = false;
    const large = new Blob([]); Object.defineProperties(large, { size: { value: PACK_LIMITS.archiveBytes + 1 }, arrayBuffer: { value: async () => { read = true; return new ArrayBuffer(0); } } });
    check('E4 a file over the limit is refused before it is read', [await refusal(large), read], [PACK_NOT_OPENED.tooLarge, false]);
    const broken = await archive(); broken.fill(255, broken.length >> 2, broken.length >> 1);
    check('E5 a broken archive is refused in our words', (Object.values(PACK_NOT_OPENED) as string[]).includes(await refusal(broken)), true);
    const found = await (await client.fetchResponse('/v1/design/docs?action=search&words=KEEP')).json() as { hits: unknown };
    check('S1 the search of the list finds words in the file', found.hits, [{ path: 'docs/note.md', kind: 'markdown', line: 1, text: 'keep this note' }]);
    check('U1 stranger identity is retained without adoption', [pack.name, pack.manifest.project.madeBy, pack.readOnly], ['stranger', 'A made-up person', true]);
    return failures.length ? simWorldFailure(failures.join('\n'), failures[0]) : { ok: true };
  },
}];
