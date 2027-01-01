// One thing named in several documents is found in all of them: the page's client, the real route, real files.
import { rmSync } from 'node:fs';
import { join } from 'node:path';
import { readRefs } from '../../../../apps/pwa/src/lib/design/design-docs-refs-client.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';
import { madeUp, SET } from './docs-made-up-set.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'DOCS-REFS-INDEX',
  title: 'An id is found where it is defined and everywhere it is pointed at',
  async run(ctx) {
    const failures: string[] = [];
    const check = (name: string, actual: unknown, expected: unknown) => {
      ctx.recorder.event('design.docs', { name, actual, expected });
      if (JSON.stringify(actual) !== JSON.stringify(expected)) failures.push(`${name}: expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`);
    };
    const folder = join(ctx.universeRoot, 'project');
    const client = madeUp(folder);
    const refs = await readRefs(client);
    const req = refs.ids.find((one) => one.id === 'REQ-3');
    check('REQ-3 is defined in the requirements', req?.defined.map((p) => [p.path, p.text]), [['docs/01-requirements.md', '## REQ-3 예약']]);
    check('and pointed at from the drawing, the sequence, the data and the screen', req?.used.map((p) => p.path).sort(), ['docs/02-ux.md', 'docs/05-data.md', 'docs/sequence.mmd', 'docs/ux-flow.excalidraw']);
    check('an id in a shell block is not counted', refs.ids.filter((one) => one.id === 'API-shellonly' || one.id === 'REQ-99'), []);
    check('a diagram node does not define what a table already does', refs.ids.find((one) => one.id === 'API-book')?.defined.map((p) => p.path), ['docs/04-backend.md']);
    check('missing', refs.missing, ['SVC-ghost']);
    check('nothing is double yet', refs.double, []);
    client.put('docs/more.md', '## REQ-3 같은 번호를 또\n');
    check('defined twice is listed', (await readRefs(client)).double, ['REQ-3']);
    rmSync(join(folder, 'docs/more.md'));
    rmSync(join(folder, '.elanous'), { recursive: true, force: true });
    check('the answer comes from the files alone', await readRefs(client), refs);
    check('the set is what it was', Object.keys(SET).length, 9);
    if (failures.length) return simWorldFailure(failures.join('\n'), failures[0]);
    return { ok: true };
  },
}];
