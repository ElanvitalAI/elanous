import { expect, test } from 'bun:test';
import { brokenBackupPath, diagnoseDoc, diffLines } from './doc-repair';

test('diagnoseDoc diagnoses cut-off excalidraw and proposes repair keeping complete elements', () => {
  const cut = '{\n  "type": "excalidraw",\n  "version": 2,\n  "elements": [\n    { "id": "a", "type": "rectangle", "x": 1, "y": 2 },\n    { "id": "b", "type": "text", "x": 3';
  const d = diagnoseDoc('excalidraw', cut);
  expect(d).not.toBeNull();
  expect(d!.binary).toBe(false);
  expect(d!.line).toBe(6);
  expect(d!.repair).not.toBeNull();
  const parsed = JSON.parse(d!.repair!.text) as { elements: readonly { id: string }[] };
  expect(parsed.elements.some((el) => el.id === 'a')).toBe(true);
});

test('diagnoseDoc diagnoses trailing comma in canvas and removes it in proposal', () => {
  const comma = '{\n  "nodes": [\n    { "id": "n1", "type": "text", "text": "hi", "x": 0, "y": 0, "width": 100, "height": 50 },\n  ],\n  "edges": []\n}';
  const d = diagnoseDoc('canvas', comma);
  expect(d).not.toBeNull();
  expect(d!.line).toBe(3);
  expect(d!.repair).not.toBeNull();
  const parsed = JSON.parse(d!.repair!.text) as { nodes: readonly { id: string }[] };
  expect(parsed.nodes.map((n) => n.id)).toEqual(['n1']);
});

test('diagnoseDoc refuses repair for binary content', () => {
  const d = diagnoseDoc('excalidraw', 'abc\x00def');
  expect(d).not.toBeNull();
  expect(d!.binary).toBe(true);
  expect(d!.repair).toBeNull();
  expect(d!.line).toBeNull();
});

test('diffLines and brokenBackupPath produce expected diff and backup name', () => {
  const diff = diffLines('a\nb\nc', 'a\nx\nc');
  expect(diff.some((l) => l.kind === 'remove' && l.text === 'b')).toBe(true);
  expect(diff.some((l) => l.kind === 'add' && l.text === 'x')).toBe(true);
  expect(brokenBackupPath('docs/a.excalidraw', new Date('2026-12-30T01:02:03Z'))).toBe('docs/a.excalidraw.broken-20261230T010203Z');
});
