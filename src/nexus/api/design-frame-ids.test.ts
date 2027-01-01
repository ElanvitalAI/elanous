// A frame's id comes from its name, in any language: every id the board itself holds can be saved as a picture, through the owner's door and
// through a web link, and the files always lie in the outputs folder under names that Mac and Windows take.
import { afterEach, beforeEach, expect, test } from 'bun:test';
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { createDesignBoard } from '../../design/design-model';
import { createDesignStore } from '../../design/design-store';
import { isProjectPngName } from '../../design/png-name';
import { handleDesignBoards } from './design-boards';
import { designLinkDoor, makeDesignLink } from './design-link';

const IDS = ['보고서', '1-한-장', '봄 세일', '🎉', '👩‍💻', '../x', 'CON', 'a/b', 'a\\b', 'a:b*?"<>|', '.숨김', '끝.', 'a\u0000b', 'a\u202eb', '가'.repeat(300), `${'가'.repeat(300)}나`, '가'.normalize('NFD'), '가'];
let folder: string;
beforeEach(() => {
  folder = mkdtempSync(join(tmpdir(), 'design-frame-ids-'));
  createDesignStore({ projectRoot: folder }).saveBoard(createDesignBoard({ id: 'b', projectId: 'p', title: 'B', updatedAt: '2027-01-01T00:00:00.000Z', frames: IDS.map((id) => ({
    id, title: `N${IDS.indexOf(id)}`, stepId: null, device: 'web' as const, width: 40, height: 40, gradient: { from: '#ff0000', to: '#ff0000', angle: 0 },
    layers: [{ id: `l-${IDS.indexOf(id)}`, name: 'L', kind: 'text' as const, text: `No${IDS.indexOf(id)}.`, tokenRefs: {}, at: { x: 2, y: 20, w: 36, h: 12 } }],
  })) }));
});
afterEach(() => rmSync(folder, { recursive: true, force: true }));
const project = () => ({ resolveRepository: () => ({ repoRoot: folder, repoSource: 'config' as const }) });
const post = (body: unknown, headers = {}) => new Request('https://hq.net.ts.net/v1/design/boards/b', { method: 'POST', headers: { 'content-type': 'application/json', 'sec-fetch-site': 'same-origin', ...headers }, body: JSON.stringify(body) });
const save = async (body: unknown) => { const res = await handleDesignBoards(post(body), '/v1/design/boards/b', project()); return { status: res.status, ...await res.json() as { files?: string[]; reason?: string } }; };

test('every id the board holds can be saved, each under a name of its own inside the outputs folder', async () => {
  const outputs = join(resolve(folder), '.elanous', 'outputs'), all: string[] = [];
  for (const [n, id] of IDS.entries()) {
    const made = await save({ action: 'export-frame', frameId: id });
    expect([id, made.status, made.files?.length]).toEqual([id, 200, 3]);
    for (const file of made.files!) {
      const name = file.slice('.elanous/outputs/'.length);
      expect(dirname(resolve(folder, file))).toBe(outputs);
      expect(name).toMatch(/^[^\p{Cc}\p{Cf}/\\:*?"<>|. ][^\p{Cc}\p{Cf}/\\:*?"<>|]*$/u);
      expect(name).not.toMatch(/^(?:con|prn|aux|nul|com\d|lpt\d)(?:\.|$)/iu);
      expect([name.normalize('NFC') === name, Buffer.byteLength(name) <= 255, name.includes('..')]).toEqual([true, true, false]);
      all.push(name.toLowerCase());
    }
    expect(isProjectPngName(made.files![0]!.slice('.elanous/outputs/'.length))).toBe(true);
    expect(readFileSync(join(folder, made.files![1]!), 'utf8')).toContain(`>No${n}.</text>`);
  }
  expect(new Set(all).size).toBe(IDS.length * 3);
  expect(readdirSync(outputs).filter((name) => name !== '.gitignore').length).toBe(IDS.length * 3);
  expect(existsSync(join(folder, '.elanous', 'x.png'))).toBe(false);
});

test('a name that needs no care stays as it is, and the sheet with all frames is saved too', async () => {
  expect((await save({ action: 'export-frame', frameId: '보고서' })).files![0]).toBe('.elanous/outputs/b-보고서.png');
  expect((await save({ action: 'export-frame', frameId: '보고서' })).files![0]).toBe('.elanous/outputs/b-보고서-2.png');
  expect((await save({ action: 'export-frame', sheet: true })).files![0]).toBe('.elanous/outputs/b-sheet.png');
});

test('the ground of a frame is drawn whatever its id is', async () => {
  const { default: sharp } = await import('sharp');
  for (const frameId of ['보고서', '봄 세일', 'a:b*?"<>|']) {
    const made = await save({ action: 'export-frame', frameId, body: false });
    const { data } = await sharp(join(folder, made.files![0]!)).removeAlpha().raw().toBuffer({ resolveWithObject: true });
    expect([frameId, ...data.subarray(0, 3)]).toEqual([frameId, 255, 0, 0]);
  }
});

test('an id the board does not hold makes no file', async () => {
  for (const frameId of ['없는-것', '../../x', '', 7, { id: '보고서' }, undefined]) {
    const made = await save({ action: 'export-frame', frameId });
    expect([400, 404]).toContain(made.status);
  }
  expect(existsSync(join(folder, '.elanous', 'outputs'))).toBe(false);
});

test('a web link saves a frame with a Korean name as well', async () => {
  const dir = join(folder, 'state'), link = makeDesignLink({ folder, boards: ['b'] }, dir);
  const door = (req: Request) => designLinkDoor(req, { trusted: true, dir, boards: (r, pathname, root) => handleDesignBoards(r, pathname, { resolveRepository: () => ({ repoRoot: root, repoSource: 'project' }) }) });
  const cookie = (await door(new Request(`https://hq.net.ts.net/design-link/${link.key}`)))!.headers.get('set-cookie')!.split(';')[0]!;
  const answer = (await door(post({ action: 'export-frame', frameId: '보고서' }, { cookie })))!;
  expect([answer.status, (await answer.json() as { files?: string[] }).files?.[0]]).toEqual([200, '.elanous/outputs/b-보고서.png']);
});
