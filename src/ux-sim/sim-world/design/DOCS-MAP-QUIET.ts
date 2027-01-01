// The map of 20 documents and 60 links: quiet at rest, one card's lines when it is chosen, and no name of a line on a card at any zoom.
import { join } from 'node:path';
import { handleDesignDocs } from '../../../nexus/api/design-docs.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';
import { madeUp } from './docs-made-up-set.js';
import { pagePart, screen } from './docs-screen.js';

const LANES = ['requirements', 'ux', 'frontend', 'backend', 'data', 'runs', 'deploy', 'other'];
const PER = [2, 3, 1, 3, 3, 2, 1, 5];
const docs = PER.flatMap((count, lane) => Array.from({ length: count }, (_, row) => ({ file: 'docs/' + LANES[lane] + '-' + (row + 1) + '.md', lane, row })));
const nodes = [
  ...LANES.map((name, i) => ({ id: 'lane-' + name, type: 'group', label: name, x: i * 400, y: 0, width: 360, height: 60 + PER[i]! * 280 })),
  ...docs.map((doc, i) => ({ id: 'n' + i, type: 'file', file: doc.file, x: doc.lane * 400 + 20, y: 60 + doc.row * 280, width: 320, height: 240 })),
];
const edges = Array.from({ length: 60 }, (_, i) => ({ id: 'e' + i, fromNode: 'n' + (i % 20), toNode: 'n' + ((i % 20 + 1 + Math.floor(i / 20) * 6) % 20), toEnd: 'arrow',
  label: ['01', '02', '03'].map((n) => 'REQ-' + i + n).join(', ') + ' +18' }));
const SET: Record<string, string> = Object.fromEntries([
  ...docs.map((doc) => [doc.file, '# 문서 ' + doc.lane + '-' + doc.row + ' — 말\n\n| 번호 | 할 일 |\n|---|---|\n| REQ-1 | **예약** |\n']),
  ['docs/architecture.canvas', JSON.stringify({ nodes, edges })],
]);

interface Rect { x: number; y: number; width: number; height: number }
const rect = (el: Element): Rect => {
  const style = el.getAttribute('style') ?? '';
  const of = (name: string) => Number.parseFloat(new RegExp('(?:^|;)\\s*' + name + ':\\s*(-?[\\d.]+)', 'u').exec(style)?.[1] ?? 'NaN');
  return { x: of('left'), y: of('top'), width: of('width'), height: of('height') };
};
const meet = (a: Rect, b: Rect): boolean => a.x < b.x + b.width && b.x < a.x + a.width && a.y < b.y + b.height && b.y < a.y + a.height;

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'DOCS-MAP-QUIET',
  title: 'A map of 20 documents and 60 links is quiet, and a chosen card names its links away from every card',
  async run(ctx) {
    const failures: string[] = [];
    const check = (name: string, actual: unknown, expected: unknown) => {
      ctx.recorder.event('design.docs', { name, actual, expected });
      if (JSON.stringify(actual) !== JSON.stringify(expected)) failures.push(name + ': expected ' + JSON.stringify(expected) + ', got ' + JSON.stringify(actual));
    };
    const folder = join(ctx.universeRoot, 'project');
    madeUp(folder, SET);
    const deps = { resolveRepository: () => ({ repoRoot: folder, repoSource: 'project' as const }), projectFolder: () => folder };
    const client = { fetchResponse: (path: string, init?: RequestInit) => handleDesignDocs(new Request('http://pc' + path, init), deps) };
    const { default: JsonCanvasDoc } = await pagePart('components/design/docs/JsonCanvasDoc');
    const opened: string[] = [];
    const page = await screen('http://pc/app/design/docs/');
    try {
      await page.show(JsonCanvasDoc, { client, path: 'docs/architecture.canvas', onDirty: () => {}, onOpen: (path: string) => { opened.push(path); } });
      check('the map is shown', await page.until(() => page.all('[data-node]').length === 20), true);
      const names = () => page.all('[data-edge-label]');
      const laneLines = page.all('[data-lane-line]').length;
      check('at rest: no name, and lines between lanes instead of 60', [names().length, laneLines > 0 && laneLines <= 28, page.all('[data-edge]').length], [0, true, 0]);
      const surface = page.all('[data-el="design.docs.canvas.surface"]')[0]!;
      const press = async (id: string | null) => {
        const node = id ? page.all('[data-node="' + id + '"]')[0]! : null;
        const target = { closest: (s: string) => (s === '[data-node]' ? node : null) };
        for (const [name, type] of [['onPointerDown', 'pointerdown'], ['onPointerUp', 'pointerup']] as const) await page.send(surface, name, { pointerId: 1, clientX: 10, clientY: 10, type, target });
      };
      const percent = () => Number.parseInt(/(\d+)%/u.exec(page.text())?.[1] ?? '0', 10);
      const zoom = async (to: number) => {
        for (let i = 0; i < 3 && percent() !== to; i += 1) {
          const event = Object.assign(new (globalThis as unknown as { window: { Event: typeof Event } }).window.Event('wheel'), { ctrlKey: true, metaKey: false, deltaX: 0, deltaY: -200 * Math.log(to / percent()), clientX: 400, clientY: 400 });
          surface.dispatchEvent(event);
          await page.until(() => percent() === to);
        }
        return percent();
      };
      const bad: string[] = [];
      let seen = 0;
      for (let i = 0; i < 20; i += 1) {
        await press(null);
        await press('n' + i);
        const own = edges.filter((e) => e.fromNode === 'n' + i || e.toNode === 'n' + i).length;
        if (!await page.until(() => names().length === own)) bad.push('n' + i + ': ' + names().length + ' names for ' + own + ' links');
        for (const at of [36, 60, 100]) {
          if (await zoom(at) !== at) bad.push('n' + i + ': zoom ' + percent() + ' for ' + at);
          const boxes = names().map(rect), cards = page.all('[data-node]').map(rect);
          seen += boxes.length;
          if (boxes.some((box) => !Number.isFinite(box.x + box.y + box.width + box.height) || cards.some((card) => meet(box, card)))) bad.push('n' + i + ' at ' + at + ': a name on a card');
          if (boxes.some((box, a) => boxes.some((other, b) => a < b && meet(box, other)))) bad.push('n' + i + ' at ' + at + ': two names on each other');
        }
      }
      check('36 %, 60 % and 100 %: no name on a card or on another name', [bad.slice(0, 5), seen], [[], 360]);
      check('three names and how many more', [names()[0]?.textContent?.endsWith('+18'), names()[0]?.textContent?.split(', ').length], [true, 3]);
      check('the other lines are very faint', page.all('[data-lane-line]')[0]?.getAttribute('opacity'), '0.12');
      check('nothing opened by choosing', opened, []);
      await press('n19');
      check('the second press opens the chosen card', opened, [docs[19]!.file]);
      await press(null);
      check('a press on empty is quiet again', [names().length, page.all('[data-own-edge]').length], [0, 0]);
      const card = () => page.all('[data-node="n0"]')[0]?.textContent ?? '';
      check('a card is named by words, with its file name', await page.until(() => card().includes('문서 0-0') && card().includes('requirements-1.md')), true);
      const cells = () => page.all('[data-node="n0"] table td').map((cell) => cell.textContent?.trim());
      check('a table of the document is a table on the card, with no raw signs', [await page.until(() => cells().length === 2), cells(), /\|---|\*\*/u.test(card())], [true, ['REQ-1', '예약'], false]);
    } finally { await page.close(); }
    if (failures.length) return simWorldFailure(failures.join('\n'), failures[0]);
    return { ok: true };
  },
}];
