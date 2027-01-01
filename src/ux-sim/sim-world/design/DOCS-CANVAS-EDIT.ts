// A person arranges a temporary project through the shipped document tabs and saves the JSON Canvas.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { simWorldFailure, type SimWorldScenario } from '../types.js';
import { madeUp } from './docs-made-up-set.js';
import { pagePart, screen } from './docs-screen.js';

const MAP = { future: { keep: true }, nodes: [
  { id: 'group', type: 'group', x: 400, y: 0, width: 400, height: 600, label: 'Payments', future: 7 },
  { id: 'card', type: 'file', file: 'docs/a.md', x: 0, y: 80, width: 120, height: 100, custom: { keep: true } },
  { id: 'other', type: 'text', text: 'Other', x: 0, y: 300, width: 120, height: 100, extra: 'kept' },
], edges: [{ id: 'existing', fromNode: 'card', toNode: 'other', custom: 'kept' }] };

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'DOCS-CANVAS-EDIT', title: 'A person arranges and saves a canvas',
  async run(ctx) {
    const failures: string[] = [];
    const check = (name: string, actual: unknown, expected: unknown): void => {
      ctx.recorder.event('design.docs', { name, actual, expected });
      if (JSON.stringify(actual) !== JSON.stringify(expected)) failures.push(`${name}: expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`);
    };
    const folder = join(ctx.universeRoot, 'project');
    const client = madeUp(folder, { 'docs/a.md': '# Payment\n', 'docs/map.canvas': JSON.stringify(MAP) });
    const { DocTabs } = await pagePart('components/design/docs/DocTabs');
    const page = await screen('http://here.test/app/design/docs/?path=docs%2Fmap.canvas');
    try {
      await page.show(DocTabs, { client });
      check('map opened', await page.until(() => page.all('[data-node="card"]').length === 1), true);
      const surface = page.all('[data-el="design.docs.canvas.surface"]')[0]!;
      const card = page.all('[data-node="card"]')[0]!;
      const target = { closest: (selector: string) => selector === '[data-node]' ? card : null };
      const send = (handler: string, x: number, type: string) => page.send(surface, handler, { pointerId: 1, clientX: x, clientY: 0, type, target });
      await send('onPointerDown', 0, 'pointerdown');
      await send('onPointerMove', 400, 'pointermove');
      await send('onPointerUp', 400, 'pointerup');
      await page.press(page.all('[data-el="design.docs.canvas.text"]')[0]!);
      const fresh = page.all('[data-node]').find((node) => node.getAttribute('data-node') !== 'card' && node.getAttribute('data-node') !== 'other')!;
      const id = fresh.getAttribute('data-node')!;
      await page.press(page.all(`[data-node="${id}"] [data-connect="left"]`)[0]!);
      await page.press(page.all('[data-node="card"] [data-connect="right"]')[0]!);
      await page.press(page.all('[data-el="design.docs.canvas.undo"]')[0]!);
      check('undo removes just the new edge', page.all('[data-edge]').length, 1);
      await page.press(page.all(`[data-node="${id}"] [data-connect="left"]`)[0]!);
      await page.press(page.all('[data-node="card"] [data-connect="right"]')[0]!);
      await page.press(page.all('[data-el="design.docs.save"]')[0]!);
      const file = () => JSON.parse(readFileSync(join(folder, 'docs/map.canvas'), 'utf8')) as typeof MAP;
      check('saved', await page.until(() => file().nodes.length === 4 && file().edges.length === 2), true);
      const got = file();
      const moved = got.nodes.find((node) => node.id === 'card')!;
      const group = got.nodes.find((node) => node.id === 'group')!;
      check('card is inside group', moved.x >= group.x && moved.x + moved.width <= group.x + group.width && moved.y >= group.y && moved.y + moved.height <= group.y + group.height, true);
      check('only the card position changed', { ...moved, x: 0, y: 80 }, MAP.nodes[1]);
      check('other nodes unchanged', got.nodes.filter((node) => node.id === 'group' || node.id === 'other'), [MAP.nodes[0], MAP.nodes[2]]);
      check('existing edge unchanged', got.edges[0], MAP.edges[0]);
      check('top-level fields unchanged', got.future, MAP.future);
      check('one text node added', got.nodes.filter((node) => node.id === id).map((node) => node.type), ['text']);
      check('one connection added', got.edges.length, 2);
    } finally { await page.close(); }
    return failures.length ? simWorldFailure(failures.join('\n'), failures[0]) : { ok: true };
  },
}];
