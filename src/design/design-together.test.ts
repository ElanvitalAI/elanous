import { afterEach, expect, test } from 'bun:test';
import { mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PassThrough } from 'node:stream';
import { createDesignBoard } from './design-model.js';
import { createDesignStore } from './design-store.js';
import { syncDesign } from './design-sync.js';
import { answerTheLine, meetingPlace, throughTheLine, togetherDir } from './design-together.js';

const dirs: string[] = [];
afterEach(() => { for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true }); });

function computer() {
  const dir = mkdtempSync(join(tmpdir(), 'design-together-')), folder = join(dir, 'Design'), stateDir = togetherDir(join(dir, 'state'));
  dirs.push(dir);
  return { folder, stateDir, store: createDesignStore({ projectRoot: folder }) };
}
type Computer = ReturnType<typeof computer>;
const look = (pc: Computer, call: Parameters<typeof syncDesign>[0]['call']) => syncDesign({ ownComputers: true, into: pc.folder, stateDir: pc.stateDir, folders: [pc.folder], call });
const names = (pc: Computer) => pc.store.listBoards().map(b => b.title).sort();
const layer = (id: string, text: string) => ({ id, name: id, kind: 'text' as const, text, tokenRefs: {} });
const board = (id: string, title: string, layers = [layer('a', 'one')]) => {
  const empty = createDesignBoard({ id, projectId: 'p', title });
  return { ...empty, frames: [{ id: 'f', title: 'Screen', stepId: null, device: 'web' as const, width: 400, height: 300, layers }] } as unknown as ReturnType<typeof createDesignBoard>;
};

/** What `eln design sync --with` does, with two streams in the place of ssh. */
async function together(hq: Computer, laptop: Computer) {
  const place = meetingPlace(join(hq.stateDir, 'place')), out = new PassThrough(), back = new PassThrough();
  const first = await look(hq, place);
  out.write('Welcome to this computer\n'); // a login shell says things of its own
  const { call, done } = throughTheLine(back, out), served = answerTheLine(out, back, place);
  done(await look(laptop, call));
  const there = await served, last = await look(hq, place);
  return { here: { sent: first.sent + last.sent, received: first.received + last.received, kept: [...first.kept, ...last.kept] }, there: there! };
}

test('new documents go both ways, and a second look sends nothing', async () => {
  const hq = computer(), laptop = computer();
  hq.store.saveBoard(board('b1', 'From HQ')); laptop.store.saveBoard(board('b2', 'From the laptop'));
  const met = await together(hq, laptop);
  expect([met.here.received, met.there.received, met.there.sent]).toEqual([1, 1, 1]);
  expect(names(hq)).toEqual(['From HQ', 'From the laptop']);
  expect(names(laptop)).toEqual(['From HQ', 'From the laptop']);
  const again = await together(hq, laptop);
  expect([again.here.sent, again.here.received, again.there.sent, again.there.received]).toEqual([0, 0, 0, 0]);
});

test('two different changes of one document come together; two changes of one layer are kept as two documents', async () => {
  const hq = computer(), laptop = computer();
  hq.store.saveBoard(board('b1', 'Poster', [layer('a', 'one'), layer('b', 'two')]));
  await together(hq, laptop);
  const text = (pc: Computer, id: string) => pc.store.loadBoard('b1')!.frames[0]!.layers.find(l => l.id === id)!.text;
  const change = (pc: Computer, id: string, words: string) => { const now = pc.store.loadBoard('b1')!; pc.store.saveBoard({ ...now, frames: now.frames.map(f => ({ ...f, layers: f.layers.map(l => (l.id === id ? { ...l, text: words } : l)) })) }); };
  change(hq, 'a', 'HQ'); change(laptop, 'b', 'laptop');
  await together(hq, laptop);
  expect([text(hq, 'a'), text(hq, 'b'), text(laptop, 'a'), text(laptop, 'b')]).toEqual(['HQ', 'laptop', 'HQ', 'laptop']);
  change(hq, 'a', 'red'); change(laptop, 'a', 'blue');
  const met = await together(hq, laptop);
  expect([...met.here.kept, ...met.there.kept]).toHaveLength(1);
  for (const pc of [hq, laptop]) {
    const said = pc.store.listBoards().map(row => pc.store.loadBoard(row.id)!.frames[0]!.layers.find(l => l.id === 'a')!.text).sort();
    expect(said).toEqual(['blue', 'red']);
  }
});

test('the place answers for its own files only, and refuses a write over something it has not shown', async () => {
  const hq = computer(), root = join(hq.stateDir, 'place'), place = meetingPlace(root), body = new Uint8Array([1]);
  for (const path of ['/v1/members/files/design/..%2f..%2fout', '/v1/members/files/other/x', '/v1/members/files/design/%2e%2e/x']) expect((await place('PUT', path, { body })).status).toBe(404);
  expect((await place('PUT', '/v1/members/files/design/a', { body })).status).toBe(200);
  expect((await place('PUT', '/v1/members/files/design/a', { body })).status).toBe(412);
  expect((await place('DELETE' as never, '/v1/members/files/design/a')).status).toBe(405);
  expect(readdirSync(join(root, 'design'))).toEqual(['a']);
});

test('a line that ends in the middle is a failure on both sides, never a finished look', async () => {
  const out = new PassThrough(), back = new PassThrough(), hq = computer();
  const { call } = throughTheLine(back, out), served = answerTheLine(out, back, meetingPlace(join(hq.stateDir, 'place')));
  back.end(); out.end();
  await expect(call('GET', '/v1/members/org-code')).rejects.toThrow('the line ended');
  expect(await served).toBeNull();
});
