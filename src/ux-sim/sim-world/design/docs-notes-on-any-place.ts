import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { handleDesignDocs } from '../../../nexus/api/design-docs.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'DOCS-NOTES-ON-ANY-PLACE', title: 'Document notes retain their place',
  async run(ctx) {
    const folder = join(ctx.universeRoot, 'project');
    mkdirSync(folder, { recursive: true });
    writeFileSync(join(folder, 'plan.md'), 'First.\nTarget sentence.\n');
    writeFileSync(join(folder, 'drawing.excalidraw'), JSON.stringify({ elements: [{ id: 'box', x: 1 }] }));
    const where = { resolveRepository: () => ({ repoRoot: folder, repoSource: 'project' as const }) };
    const call = async (query: string, init?: RequestInit) => (await handleDesignDocs(new Request(`http://pc/v1/design/docs?${query}`, init), where)).json() as Promise<any>;
    const post = (path: string, anchor: unknown) => call(`path=${path}&action=note`, { method: 'POST', body: JSON.stringify({ text: 'Please check', author: 'Alice', anchor }) });
    const failures: string[] = [];
    const check = (name: string, actual: unknown, expected: unknown) => {
      ctx.recorder.event('design.docs.notes', { name, actual, expected });
      if (JSON.stringify(actual) !== JSON.stringify(expected)) failures.push(`${name}: expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`);
    };
    check('sentence note created', (await post('plan.md', { kind: 'quote', quote: 'Target sentence.', before: 'First.\n', after: '\n' })).ok, true);
    check('box note created', (await post('drawing.excalidraw', { kind: 'element', id: 'box' })).ok, true);
    writeFileSync(join(folder, 'plan.md'), 'New paragraph.\n\nFirst.\nTarget sentence.\n');
    writeFileSync(join(folder, 'drawing.excalidraw'), JSON.stringify({ elements: [{ id: 'box', x: 42 }] }));
    const notes = (await call('action=notes')).notes ?? [];
    check('sentence follows inserted paragraph', [notes[0]?.placed, notes[0]?.offset], [true, 23]);
    check('box follows its id after moving', [notes[1]?.placed, notes[1]?.anchor?.id], [true, 'box']);
    writeFileSync(join(folder, 'plan.md'), 'New paragraph.\n');
    const lost = (await call('action=notes')).notes ?? [];
    check('deleted sentence remains unplaced with quote', [lost[0]?.placed, lost[0]?.anchor?.quote], [false, 'Target sentence.']);
    return failures.length ? simWorldFailure(failures.join('\n'), failures[0]) : { ok: true };
  },
}];
