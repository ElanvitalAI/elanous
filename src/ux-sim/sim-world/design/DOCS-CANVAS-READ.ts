// A .canvas file is drawn in a tab of the documents and a press on a card opens the document: the shipped page part over the real route and real files.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { simWorldFailure, type SimWorldScenario } from '../types.js';
import { madeUp } from './docs-made-up-set.js';
import { pagePart, screen } from './docs-screen.js';

const card = (id: string, file: string, x: number, y: number) => ({ id, type: 'file', file, x, y, width: 300, height: 200 });
const MAP = { later: 'of a later version', nodes: [
  { id: 'g1', type: 'group', label: '요구사항', x: 0, y: 0, width: 400, height: 700 },
  { id: 'g2', type: 'group', label: 'UX', x: 440, y: 0, width: 400, height: 700 },
  { ...card('n1', 'docs/a.md', 20, 60), mine: 'kept' }, card('n2', 'docs/b.puml', 460, 60), card('n3', 'docs/c.md', 20, 300), card('n4', 'docs/none.md', 460, 300),
  { id: 'n5', type: 'link', url: 'https://example.com/out', x: 460, y: 520, width: 300, height: 100 },
], edges: [{ id: 'e1', fromNode: 'n1', toNode: 'n2', label: 'REQ-1' }, { id: 'e2', fromNode: 'n1', toNode: 'n3' }, { id: 'e3', fromNode: 'n2', toNode: 'n4' }] };

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'DOCS-CANVAS-READ',
  title: 'A map shows its cards and arrows, and a press on a card opens the document',
  async run(ctx) {
    const failures: string[] = [];
    const check = (name: string, actual: unknown, expected: unknown) => {
      ctx.recorder.event('design.docs', { name, actual, expected });
      if (JSON.stringify(actual) !== JSON.stringify(expected)) failures.push(`${name}: expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`);
    };
    const folder = join(ctx.universeRoot, 'project');
    const client = madeUp(folder, { 'docs/a.md': '# 첫 문서\n', 'docs/b.puml': '@startuml\n@enduml\n', 'docs/c.md': '# 셋째 문서\n', 'docs/architecture.canvas': JSON.stringify(MAP) });
    const asked: string[] = [];
    const seen = { fetchResponse: (path: string, init?: RequestInit) => { asked.push(path); return client.fetchResponse(path, init); } };
    const { DocTabs } = await pagePart('components/design/docs/DocTabs');
    const page = await screen('http://here.test/app/design/docs/?path=docs%2Farchitecture.canvas');
    try {
      await page.show(DocTabs, { client: seen });
      check('the map is shown', await page.until(() => page.all('[data-node]').length === 5 && page.text().includes('첫 문서')), true);
      const inside = (node: (typeof MAP.nodes)[number]) => MAP.nodes.filter((g) => g.type === 'group' && node.x >= g.x && node.x + node.width <= g.x + g.width).map((g) => g.id);
      check('groups, cards and arrows', [page.all('[data-group]').length, page.all('[data-node]').length, page.all('[data-edge]').length], [2, 5, 3]);
      check('every card stands in its group', MAP.nodes.filter((n) => n.type !== 'group').map((n) => inside(n).length), [1, 1, 1, 1, 1]);
      check('a card shows its document', page.all('[data-node="n1"]')[0]?.textContent?.includes('첫 문서'), true);
      check('a card whose file is gone says so', await page.until(() => /파일 없음|No file|File not found|There is no file/u.test(page.all('[data-node="n4"]')[0]?.textContent ?? '')), true);
      check('a link card loads nothing', [page.all('[src^="https:"], [href^="https:"], iframe').length, asked.filter((path) => path.includes('example.com')).length], [0, 0]);

      const surface = page.all('[data-el="design.docs.canvas.surface"]')[0]!;
      const pointer = async (id: string, name: string, x: number, y: number, type: string) => {
        const node = page.all(`[data-node="${id}"]`)[0]!;
        await page.send(surface, name, { pointerId: 1, clientX: x, clientY: y, type, target: { closest: (s: string) => (s === '[data-node]' ? node : null) } });
      };
      await pointer('n2', 'onPointerDown', 10, 10, 'pointerdown');
      await pointer('n2', 'onPointerUp', 10, 10, 'pointerup');
      check('the first press shows the card\'s lines and opens nothing', page.all('[role="tab"]').length, 1);
      await pointer('n2', 'onPointerDown', 10, 10, 'pointerdown');
      await pointer('n2', 'onPointerUp', 10, 10, 'pointerup');
      check('the next press opens the document in a new tab', await page.until(() => page.all('[role="tab"]').length === 2), true);
      check('the tab of that document', page.all('[role="tab"]').map((tab) => [tab.textContent, tab.getAttribute('aria-selected')]), [['architecture.canvas', 'false'], ['b.puml', 'true']]);
      check('looking changed nothing', readFileSync(join(folder, 'docs/architecture.canvas'), 'utf8'), JSON.stringify(MAP));

      // A card is moved and saved: only its place changes, and fields of a later version stay.
      await page.press(page.all('[role="tab"]')[0]!);
      await pointer('n3', 'onPointerDown', 10, 10, 'pointerdown');
      await pointer('n3', 'onPointerMove', 110, 10, 'pointermove');
      await pointer('n3', 'onPointerUp', 110, 10, 'pointerup');
      check('the move waits to be saved', await page.until(() => page.all('[data-el="design.docs.bar"] button').length === 1), true);
      await page.press(page.all('[data-el="design.docs.bar"] button')[0]!);
      const file = () => JSON.parse(readFileSync(join(folder, 'docs/architecture.canvas'), 'utf8')) as typeof MAP;
      await page.until(() => readFileSync(join(folder, 'docs/architecture.canvas'), 'utf8') !== JSON.stringify(MAP));
      const node = (id: string) => file().nodes.find((n) => n.id === id) as (typeof MAP.nodes)[number] & { mine?: string };
      check('only the moved card has a new place', file().nodes.filter((n) => JSON.stringify(n) !== JSON.stringify(MAP.nodes.find((m) => m.id === n.id))).map((n) => n.id), ['n3']);
      check('fields of a later version stay', [file().later, node('n1').mine], ['of a later version', 'kept']);
    } finally { await page.close(); }
    if (failures.length) return simWorldFailure(failures.join('\n'), failures[0]);
    return { ok: true };
  },
}];
