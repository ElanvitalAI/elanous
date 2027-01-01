import { afterEach, expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createDesignBoard } from './design-model.js';
import { setDesignCloudChoice } from './design-cloud-choice.js';
import { createDesignStore } from './design-store.js';
import { designCloudView, folderKey, syncDesign } from './design-sync.js';
import { mergeDocuments } from './design-sync-merge.js';

const dirs: string[] = [];
afterEach(() => { for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true }); });
const place = () => { const dir = mkdtempSync(join(tmpdir(), 'design-sync-')); dirs.push(dir); const folder = join(dir, 'Design'); return { folder, stateDir: join(dir, 'state'), store: createDesignStore({ projectRoot: folder }) }; };
const layer = (id: string, more: object = {}) => ({ id, name: id, ...more });
const doc = (layers: object[], more: object = {}) => ({ title: 'A', frames: [{ id: 'f', layers }], ...more });

test('different layers come together, also when one is new or inside another', () => {
  const base = doc([layer('a'), layer('b', { children: [layer('c')] })]);
  const { merged, clashes } = mergeDocuments(base, doc([layer('a', { text: '1' }), layer('b', { children: [layer('c')] }), layer('new')]), doc([layer('a'), layer('b', { children: [layer('c', { text: '2' })] })]));
  expect(clashes).toEqual([]);
  expect(merged).toEqual(doc([layer('a', { text: '1' }), layer('b', { children: [layer('c', { text: '2' })] }), layer('new')]));
});

test('two changes of one layer are two versions, even on different sides of it', () => {
  const { clashes, merged } = mergeDocuments(doc([layer('a')]), doc([layer('a', { text: 'mine' })]), doc([layer('a', { fill: '#fff' })]));
  expect(clashes).toEqual(['/frames/f/layers/a']);
  expect(merged).toEqual(doc([layer('a', { fill: '#fff' })]));
});

test('a layer taken out stays out, but never against a change of it', () => {
  const base = doc([layer('a'), layer('b')]);
  expect(mergeDocuments(base, doc([layer('b')]), base).merged).toEqual(doc([layer('b')]));
  expect(mergeDocuments(base, doc([layer('b')]), doc([layer('a'), layer('b', { text: 'x' })])).merged).toEqual(doc([layer('b', { text: 'x' })]));
  expect(mergeDocuments(base, doc([layer('b')]), doc([layer('a', { text: 'x' }), layer('b')])).merged).toEqual(doc([layer('a', { text: 'x' }), layer('b')]));
});

test('an order changed on one side is kept, and the time is the later one', () => {
  const base = doc([layer('a'), layer('b')], { updatedAt: '1' });
  expect(mergeDocuments(base, doc([layer('b'), layer('a')], { updatedAt: '2' }), doc([layer('a'), layer('b', { text: 'x' })], { updatedAt: '3' }))).toEqual({ clashes: [], merged: doc([layer('b', { text: 'x' }), layer('a')], { updatedAt: '3' }) });
});

test('the same project has one folder name on every computer, also in Korean', () => {
  expect(folderKey('/home/a/My App')).toBe(folderKey('/Users/b/My App'));
  expect(folderKey('/a/디자인')).toMatch(/^[0-9a-f]{8}$/u);
  expect(folderKey('/a/디자인')).not.toBe(folderKey('/a/그림'));
});

const signedIn = Response.json({ memberId: 'm1', memberships: [] });
test('a server without these files keeps everything on this computer', async () => {
  const { folder, stateDir, store } = place();
  store.saveBoard(createDesignBoard({ id: 'b1', projectId: 'p', title: 'One' }));
  for (const status of [401, 404, 503, 409]) {
    const sent: string[] = [];
    const answer = await syncDesign({ into: folder, folders: [], stateDir, call: async (method, path) => { sent.push(method); return path.endsWith('/org-code') ? signedIn.clone() : new Response('no', { status }); } });
    expect(answer.state).toBe('not-there');
    expect(sent).toEqual(['GET', 'GET']);
  }
  expect(designCloudView(stateDir, folder).signOf('b1')).toBe('here');
});

test('a look that is still going is not started twice', async () => {
  const { folder, stateDir } = place();
  let open = () => {};
  const held = new Promise<void>(done => { open = done; });
  const first = syncDesign({ into: folder, folders: [], stateDir, call: async () => { await held; throw new Error('cut'); } });
  expect((await syncDesign({ into: folder, folders: [], stateDir, call: async () => signedIn.clone() })).state).toBe('busy');
  open();
  expect((await first).state).toBe('offline');
});

const ROOM = 10_000_000;
test('nothing is sent before a yes of this account, and a switch turned off ends a look that is under way', async () => {
  const { folder, stateDir, store } = place(), sent: string[] = [], marks = new Set<string | undefined>();
  let who = 'm1', during = () => {};
  store.saveBoard(createDesignBoard({ id: 'b1', projectId: 'p', title: 'One' }));
  const look = () => syncDesign({ into: folder, folders: [], stateDir, call: async (method, path, init) => {
    if (path.endsWith('/org-code')) return Response.json({ memberId: who, memberships: [] });
    marks.add(init?.headers?.['x-elanous-files-agreed']);
    if (method === 'GET') { during(); return Response.json({ files: [], usedBytes: 0, limitBytes: ROOM, maxFileBytes: ROOM }); }
    sent.push(path); return new Response('{}');
  } });
  expect((await look()).state).toBe('ask');
  expect(designCloudView(stateDir, folder).account).toEqual({ id: 'm1', company: false, limitBytes: ROOM, choice: 'ask' });
  setDesignCloudChoice(stateDir, 'm1', false);
  expect((await look()).state).toBe('off');
  setDesignCloudChoice(stateDir, 'm1', true);
  during = () => setDesignCloudChoice(stateDir, 'm1', false);
  expect((await look()).state).toBe('off');
  expect([sent, [...marks]]).toEqual([[], ['not-yet', 'yes']]);
  during = () => {}; setDesignCloudChoice(stateDir, 'm1', true);
  who = 'm2'; expect((await look()).state).toBe('ask'); // the yes of another account is not theirs
  expect(sent).toEqual([]);
  who = 'm1'; expect([(await look()).state, sent.length]).toEqual(['synced', 1]);
});
