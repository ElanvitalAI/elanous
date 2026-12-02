// ELN-INPUT-API §2 `attach` — the real composer binding: an image path → the paste path's image token, a file or a
// folder → the @ picker's file token, all in the composer's token → path map.
import { afterEach, beforeEach, expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createContextRegistry } from '../../context.js';
import { composerPorts } from './composer-port.js';

let root = '';
beforeEach(() => { root = mkdtempSync(join(tmpdir(), 'eln-input-composer-')); });
afterEach(() => { rmSync(root, { recursive: true, force: true }); });

function composer() {
  const tokens = new Map<string, string>();
  let editor = { text: 'look at ', cursor: 8 };
  let ordinal = 0;
  let refreshed = 0;
  const ports = composerPorts({
    tokens,
    registry: createContextRegistry(),
    nextOrdinal: () => ++ordinal,
    editor: () => editor,
    setEditor: (next) => { editor = next; },
    refreshAttachments: async () => { refreshed += 1; },
    submit: () => true,
    setStatus: () => {},
    render: () => {},
    lastPersonKeyAt: () => 0,
    turnRunning: () => false,
    panelOpen: () => false,
  });
  return { ports, tokens, text: () => editor.text, refreshed: () => refreshed };
}

test('an image path becomes the image token; a file and a folder become @-picker file tokens', async () => {
  const c = composer();
  const png = join(root, 'shot.png');
  // PNG signature + a few bytes — the paste path checks magic bytes, not the extension alone.
  writeFileSync(png, Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0]));
  const notes = join(root, 'notes.txt');
  writeFileSync(notes, 'notes\n');
  const folder = join(root, 'specs');
  mkdirSync(folder);

  expect(await c.ports.insertAttachment(png)).toBe('[Image #1]');
  expect(await c.ports.insertAttachment(notes)).toBe('[attached 1: notes.txt]');
  expect(await c.ports.insertAttachment(folder)).toBe('[attached 2: specs]');

  expect(c.text()).toBe('look at [Image #1] [attached 1: notes.txt] [attached 2: specs] ');
  expect([...c.tokens]).toEqual([
    ['[Image #1]', realpathSync(png)],
    ['[attached 1: notes.txt]', notes],
    ['[attached 2: specs]', folder],
  ]);
  expect(c.refreshed()).toBe(3);
  expect(c.ports.facts().attachments).toBe(3);
});

test('a file named like an image that is not one gets the @ picker image-kind token', async () => {
  const c = composer();
  const fake = join(root, 'fake.png');
  writeFileSync(fake, 'not really a png');
  expect(await c.ports.insertAttachment(fake)).toBe('[image 1: fake.png]');
});

test('text, draft and facts go to the same editor', () => {
  const c = composer();
  c.ports.insertText('this ');
  expect(c.ports.getDraft()).toBe('look at this ');
  c.ports.setDraft('fresh');
  expect(c.ports.getDraft()).toBe('fresh');
  expect(c.ports.facts()).toEqual({ lastPersonKeyAt: 0, turnRunning: false, panelOpen: false, attachments: 0 });
});
