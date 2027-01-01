// A made-up project, its real document route, and the shipped canvas viewer on a synthetic phone.
import { join } from 'node:path';
import { simWorldFailure, type SimWorldScenario } from '../types.js';
import { madeUp } from './docs-made-up-set.js';
import { pagePart } from './docs-screen.js';
import { phoneScreen } from './docs-phone-screen.js';

const ids = ['lane-requirements', 'lane-ux', 'lane-frontend', 'lane-backend', 'lane-data', 'lane-runs', 'lane-deploy'];
const nodes = ids.flatMap((id, i) => [
  { id, type: 'group', label: id, x: i * 400, y: 0, width: 360, height: 900 },
  { id: `card-${i}`, type: 'file', file: `docs/${i}.md`, x: i * 400 + 20, y: 60, width: 300, height: 200 },
]);

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'DOCS-PHONE-MAP-AS-LANES', title: 'Phone map opens documents by lane',
  async run(ctx) {
    const failures: string[] = [];
    const check = (name: string, actual: unknown, expected: unknown) => {
      ctx.recorder.event('design.docs', { name, actual, expected });
      if (JSON.stringify(actual) !== JSON.stringify(expected)) failures.push(`${name}: expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`);
    };
    const client = madeUp(join(ctx.universeRoot, 'project'), {
      'docs/map.canvas': JSON.stringify({ nodes, edges: [
        { id: 'a', fromNode: 'card-0', toNode: 'card-1', label: 'REQ-1' },
        { id: 'b', fromNode: 'card-0', toNode: 'card-6', label: 'REQ-1' },
        { id: 'c', fromNode: 'card-2', toNode: 'card-3', label: 'REQ-2' },
      ] }),
      'docs/plain.canvas': JSON.stringify({ nodes: [{ id: 'note', type: 'text', text: 'plain', x: 0, y: 0, width: 100, height: 100 }], edges: [] }),
      'docs/0.md': '# Zero', 'docs/1.md': '# One', 'docs/2.md': '# Two', 'docs/3.md': '# Three',
      'docs/4.md': '# Four', 'docs/5.md': '# Five', 'docs/6.md': '# Six',
    });
    const { default: JsonCanvasDoc } = await pagePart('components/design/docs/JsonCanvasDoc');
    const page = await phoneScreen();
    const opened: string[] = [];
    const onOpen = (path: string) => opened.push(path);
    const onDirty = () => {};
    try {
      await page.show(JsonCanvasDoc, { client, path: 'docs/map.canvas', onOpen, onDirty });
      check('seven lanes appear', await page.until(() => page.all('[data-lane]').length === 7), true);
      check('lane order', page.all('[data-lane]').map((el) => el.getAttribute('data-lane')), ['lane-requirements', 'lane-ux', 'lane-frontend', 'lane-backend', 'lane-data', 'lane-runs', 'lane-deploy']);
      check('rows begin folded', page.all('[data-lane]').map((el) => el.hasAttribute('open')), [false, false, false, false, false, false, false]);
      for (const card of page.all('[data-lane-card]')) await page.press(card);
      check('each lane opens its document', opened, ['docs/0.md', 'docs/1.md', 'docs/2.md', 'docs/3.md', 'docs/4.md', 'docs/5.md', 'docs/6.md']);
      const follow = page.all('[data-el="design.docs.map.follow"]')[0];
      if (follow) await page.send(follow, 'onChange', { target: { value: 'REQ-1' } });
      check('selected ID lights only linked cards', page.all('[data-followed]').map((el) => el.getAttribute('data-lane-card')), ['card-0', 'card-1', 'card-6']);
      const scrolls: string[] = [];
      for (const row of page.all('[data-lane]')) Object.assign(row, { scrollIntoView: () => scrolls.push(row.getAttribute('data-lane') ?? '') });
      for (const button of page.all('[data-follow-lane]')) await page.press(button);
      check('follow visits every lane', scrolls, ['lane-requirements', 'lane-ux', 'lane-frontend', 'lane-backend', 'lane-data', 'lane-runs', 'lane-deploy']);
      check('visited lanes unfold', page.all('[data-lane]').map((el) => el.hasAttribute('open')), [true, true, true, true, true, true, true]);
      const toggle = page.all('[data-el="design.docs.map.toggle"]')[0];
      if (toggle) await page.press(toggle);
      check('map switch reveals the actual canvas', [page.all('[data-el="design.docs.map.lanes"]').length, page.all('[data-node]').length], [0, 7]);
      await page.show(JsonCanvasDoc, { client, path: 'docs/plain.canvas', onOpen, onDirty });
      check('non-map canvas is shown', await page.until(() => page.all('[data-node="note"]').length === 1), true);
      check('non-map has no lane switch', page.all('[data-el="design.docs.map.toggle"]').length, 0);
    } finally { await page.close(); }
    return failures.length ? simWorldFailure(failures.join('\n'), failures[0]) : { ok: true };
  },
}];
