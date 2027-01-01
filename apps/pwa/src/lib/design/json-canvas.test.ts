import { expect, test } from 'bun:test';
import { addNodes, anchor, canvasColour, laneNodes, lived, moveNode, trimmedLanes, readCanvas, writeCanvas } from './json-canvas';

const file = JSON.stringify({
  later: { keep: 1 },
  nodes: [
    { id: 'a', type: 'file', file: 'docs/a.md', x: 0, y: 0, width: 100, height: 50, future: 'x' },
    { id: 'b', type: 'text', text: 'hi', x: 300, y: 0, width: 100, height: 50 },
    { id: 'broken', type: 'text' },
  ],
  edges: [{ id: 'e', fromNode: 'a', toNode: 'b', label: 'REQ-3', extra: true }],
});

test('a move changes one place and keeps every other field, also of a node that cannot be drawn', () => {
  const canvas = readCanvas(file)!;
  expect(canvas.nodes.map((n) => n.id)).toEqual(['a', 'b']);
  const moved = JSON.parse(moveNode(canvas, 'a', 10.4, 20.6)) as Record<string, unknown>;
  const wanted = JSON.parse(file) as { nodes: { x: number; y: number }[] };
  wanted.nodes[0]!.x = 10; wanted.nodes[0]!.y = 21;
  expect(moved).toEqual(wanted);
  expect(canvas.nodes[0]!.x).toBe(0);
});

test('new cards and the seven places are added at the end', () => {
  const canvas = readCanvas(writeCanvas(readCanvas('')!))!;
  const lanes = readCanvas(addNodes(canvas, laneNodes()))!;
  expect(lanes.nodes.map((n) => n.id)).toEqual(['lane-requirements', 'lane-ux', 'lane-frontend', 'lane-backend', 'lane-data', 'lane-runs', 'lane-deploy']);
  expect(lanes.nodes.every((n, i, all) => i === 0 || n.x >= all[i - 1]!.x + all[i - 1]!.width)).toBe(true);
});

test('not a canvas is not read, an arrow meets the sides that face each other, colours are checked', () => {
  for (const text of ['no', '[]', '{"nodes":1}']) expect(readCanvas(text)).toBeNull();
  const [a, b] = readCanvas(file)!.nodes;
  expect(anchor(a!, undefined, b!)).toEqual({ side: 'right', x: 100, y: 25 });
  expect(anchor(b!, 'top', a!)).toEqual({ side: 'top', x: 350, y: 0 });
  expect(canvasColour('1')).toBe('#E95047');
  expect(canvasColour('#abcdef')).toBe('#abcdef');
  expect(canvasColour('url(x)')).toBeUndefined();
});

test('lanes are drawn as high as the cards, and the first look takes only the lanes that have one', () => {
  const card = { id: 'c', type: 'file', file: 'docs/a.md', x: 20, y: 60, width: 320, height: 240 };
  const nodes = [...laneNodes(), card];
  expect(trimmedLanes(nodes).filter((n) => n.type === 'group').map((n) => n.height)).toEqual(Array(7).fill(324));
  expect(lived(nodes).map((n) => n.id)).toEqual(['lane-requirements', 'c']);
  expect(nodes[0]!.height).toBe(900);
  const other = [{ id: 'g', type: 'group', x: 0, y: 0, width: 500, height: 900 }, card];
  expect(trimmedLanes(other)[0]!.height).toBe(900);
});
