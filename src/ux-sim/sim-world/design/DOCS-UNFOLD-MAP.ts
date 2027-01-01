// «펼쳐 보기» writes the map of the whole and keeps what a person did to it: the page's client, the real route, real files.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { makeMap } from '../../../../apps/pwa/src/lib/design/design-docs-refs-client.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';
import { madeUp, SET } from './docs-made-up-set.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'DOCS-UNFOLD-MAP',
  title: 'The map has every document in its lane, arrows between them, and keeps what a person moved',
  async run(ctx) {
    const failures: string[] = [];
    const check = (name: string, actual: unknown, expected: unknown) => {
      ctx.recorder.event('design.docs', { name, actual, expected });
      if (JSON.stringify(actual) !== JSON.stringify(expected)) failures.push(`${name}: expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`);
    };
    const folder = join(ctx.universeRoot, 'project');
    const client = madeUp(folder, SET);
    interface Node { id: string; type: string; file?: string; label?: string; x: number; y: number; width: number; height: number; mine?: string }
    const map = () => JSON.parse(readFileSync(join(folder, 'docs/architecture.canvas'), 'utf8')) as { nodes: Node[]; edges: { fromNode: string; toNode: string; label?: string }[]; later?: string };
    const lanes = () => {
      const { nodes } = map();
      return nodes.filter((g) => g.type === 'group').map((g) => [g.label, nodes.filter((n) => n.type === 'file' && n.x >= g.x && n.x + n.width <= g.x + g.width && n.y + n.height <= g.y + g.height).map((n) => n.file!.slice(5))]);
    };
    const made = await makeMap(client);
    check('made', made.ok && made.cards, 9);
    check('seven places, each document in its own', lanes(), [['요구사항', ['01-requirements.md']], ['UX', ['02-ux.md', 'ux-flow.excalidraw']], ['프런트', ['03-frontend.md']],
      ['백엔드', ['04-backend.md', 'sequence.mmd']], ['데이터', ['05-data.md']], ['돌아가는 곳', ['06-runs.md']], ['배포', ['07-deploy.md']]]);
    const from = (id: string) => map().edges.filter((e) => e.fromNode === id).map((e) => e.toNode.slice(9)).sort();
    check('an arrow from the requirements to each that points at a REQ', from('doc:docs/01-requirements.md'), ['02-ux.md', '05-data.md', 'sequence.mmd', 'ux-flow.excalidraw']);

    // A person moves a card, draws a note and another program adds a field; then a document is added.
    const mine = map();
    const moved = mine.nodes.find((n) => n.file === 'docs/02-ux.md')!;
    Object.assign(moved, { x: -500, y: 900, mine: 'kept' });
    mine.nodes.push({ id: 'note', type: 'text', x: 0, y: -200, width: 200, height: 80, ...{ text: '내 메모' } });
    mine.later = 'field of a later version';
    client.put('docs/architecture.canvas', JSON.stringify(mine));
    const same = readFileSync(join(folder, 'docs/architecture.canvas'), 'utf8');
    check('nothing new, nothing written', [(await makeMap(client)).ok, readFileSync(join(folder, 'docs/architecture.canvas'), 'utf8') === same], [true, true]);
    client.put('docs/idea.md', '# 생각\nREQ-3 더.\n');
    client.put('docs/ops.md', '<!-- elanous: lane=deploy -->\n# 운영\n');
    const again = await makeMap(client);
    check('only the new ones are added', again.ok && again.cards, 2);
    const after = map();
    check('the moved card is where the person put it', after.nodes.filter((n) => n.file === 'docs/02-ux.md').map((n) => [n.x, n.y, n.mine]), [[-500, 900, 'kept']]);
    check('what the person drew and unknown fields stay', [after.nodes.some((n) => n.id === 'note'), after.later], [true, 'field of a later version']);
    check('a document outside the set stands in «그 밖», one that says its lane stands there', lanes().filter(([name]) => name === '그 밖' || name === '배포'), [['배포', ['07-deploy.md', 'ops.md']], ['그 밖', ['idea.md']]]);

    const two = madeUp(join(ctx.universeRoot, 'two'), { 'docs/01-requirements.md': SET['docs/01-requirements.md']!, 'docs/05-data.md': SET['docs/05-data.md']! });
    await makeMap(two);
    check('two documents, two places', (JSON.parse(readFileSync(join(ctx.universeRoot, 'two/docs/architecture.canvas'), 'utf8')) as { nodes: Node[] }).nodes.filter((n) => n.type === 'group').map((n) => n.label), ['요구사항', '데이터']);
    two.put('docs/architecture.canvas', 'not a map');
    const broken = await makeMap(two);
    check('a file that is no map is left alone', [broken.ok, !broken.ok && broken.reason, readFileSync(join(ctx.universeRoot, 'two/docs/architecture.canvas'), 'utf8')], [false, 'not-a-canvas', 'not a map']);
    if (failures.length) return simWorldFailure(failures.join('\n'), failures[0]);
    return { ok: true };
  },
}];
