import { expect, test } from 'bun:test';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { readDrawing, writeDrawing, type BoardNow, type Thing } from './excalidraw-file';

const DOCS = join(import.meta.dir, '../../../../../docs/conductor');
/** What the package does on opening: fields filled in, unknown ones left out, counters moved. */
const opened = (elements: readonly Thing[]): Thing[] => elements.map(({ ours: _ours, ...one }, i) => ({ frameId: null, index: `a${i}`, updated: 1, ...one, version: Number(one.version ?? 1) + 1, versionNonce: 7 } as unknown as Thing));
const board = (elements: readonly Thing[], more: Partial<BoardNow> = {}): BoardNow => ({ elements, appState: { viewBackgroundColor: '#ffffff' }, files: {}, ...more });
const box: Thing = { id: 'new-box', type: 'rectangle', x: 1, y: 2, width: 30, height: 40, version: 1, versionNonce: 1, isDeleted: false };

test('a drawing of docs/conductor: a box is added, and every earlier thing is equal field by field', () => {
  const names = readdirSync(DOCS).filter((name) => name.endsWith('.excalidraw'));
  expect(names.length).toBeGreaterThan(0);
  for (const name of names) {
    const text = readFileSync(join(DOCS, name), 'utf8'), file = readDrawing(text)!, start = board(opened(file.elements));
    expect(JSON.parse(writeDrawing(file, start, start))).toEqual(JSON.parse(text));
    const after = JSON.parse(writeDrawing(file, start, board([...opened(file.elements), box])));
    expect(after.elements.slice(0, -1)).toEqual(JSON.parse(text).elements);
    expect(after.elements.at(-1)).toEqual(box);
    expect({ ...after, elements: 0 }).toEqual({ ...JSON.parse(text), elements: 0 });
  }
});

const raw = { type: 'excalidraw', version: 2, source: 'x', ours: { keep: 1 }, elements: [
  { id: 'a', type: 'rectangle', x: 0, version: 3, versionNonce: 5, isDeleted: false, ours: 'mine' },
  { id: 'later', type: 'a-kind-of-tomorrow', x: 9 },
  { id: 'b', type: 'text', text: '안녕', version: 1, versionNonce: 1, isDeleted: false },
], appState: { viewBackgroundColor: '#ffffff', ours: true }, files: { old: { id: 'old' } } };
const text = `${JSON.stringify(raw, null, 2)}\n`, file = readDrawing(text)!;
const known = (): Thing[] => opened(file.elements.filter((one) => one.id !== 'later'));

test('only what the person changed is written; what the package does not know stays, in its place', () => {
  expect(writeDrawing(file, board(known()), board(known()))).toBe(text);
  const [a, b] = known(), moved = { ...a!, x: 50, version: 9, versionNonce: 99 };
  const out = JSON.parse(writeDrawing(file, board(known()), board([moved, b!], { files: { pic: { id: 'pic' }, unused: { id: 'unused' } } })));
  expect(out.elements).toEqual([{ ...raw.elements[0], x: 50, version: 9, versionNonce: 99, updated: 1 }, raw.elements[1], raw.elements[2]]);
  expect([out.ours, out.appState, out.files]).toEqual([raw.ours, raw.appState, raw.files]);
});

test('a thing taken away is gone, a new picture comes along, the colour of the board is kept', () => {
  const [a, b] = known(), picture = { ...box, id: 'p', type: 'image', fileId: 'pic' } as unknown as Thing;
  const out = JSON.parse(writeDrawing(file, board(known()), board([{ ...a!, isDeleted: true, version: 9 }, b!, picture], { appState: { viewBackgroundColor: '#fdf6e3' }, files: { pic: { id: 'pic' } } })));
  expect(out.elements.map((one: Thing) => one.id)).toEqual(['later', 'b', 'p']);
  expect([out.appState, Object.keys(out.files)]).toEqual([{ viewBackgroundColor: '#fdf6e3', ours: true }, ['old', 'pic']]);
});

test('an empty file is a new drawing; a damaged or a foreign one is not opened', () => {
  const fresh = readDrawing('\n')!;
  expect(JSON.parse(writeDrawing(fresh, board([]), board([box])))).toEqual({ type: 'excalidraw', version: 2, source: 'elanous', elements: [box] });
  for (const bad of ['{', '[]', '{"type":"x","elements":[]}', '{"type":"excalidraw","elements":[{"id":1}]}', '{"type":"excalidraw","elements":[{"id":"a","type":"text"},{"id":"a","type":"text"}]}']) expect(readDrawing(bad)).toBeNull();
});
