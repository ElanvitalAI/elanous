import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { handleDesignDocs } from '../../../nexus/api/design-docs.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'DOCS-PHONE-MARK-WITH-A-FINGER', title: 'A finger marks a document place and keeps a note',
  async run(ctx) {
    const folder = join(ctx.universeRoot, 'project');
    mkdirSync(folder, { recursive: true });
    writeFileSync(join(folder, 'plan.md'), 'Opening paragraph.\nTarget paragraph.\nClosing paragraph.\n');
    writeFileSync(join(folder, 'drawing.excalidraw'), JSON.stringify({ elements: [{ id: 'shape-1', x: 10 }] }));
    const where = { resolveRepository: () => ({ repoRoot: folder, repoSource: 'project' as const }) };
    const call = async (query: string, init?: RequestInit) => (await handleDesignDocs(new Request(`http://phone.local/v1/design/docs?${query}`, init), where)).json() as Promise<any>;
    const failures: string[] = [];
    const check = (name: string, actual: unknown, expected: unknown) => {
      ctx.recorder.event('design.docs.finger-mark', { name, actual, expected });
      if (JSON.stringify(actual) !== JSON.stringify(expected)) failures.push(`${name}: expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`);
    };
    const stroke = { points: [{ x: 0.12, y: 0.31 }, { x: 0.2, y: 0.3 }, { x: 0.28, y: 0.32 }], width: 375, height: 640 };
    const sentenceAnchor = { kind: 'quote', quote: 'Target paragraph.', before: 'Opening paragraph.\n', after: '\nClosing paragraph.' };
    const created = await call('path=plan.md&action=note', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ text: 'This paragraph needs emphasis.', author: 'You', anchor: sentenceAnchor, stroke, thumbnail: 'data:image/svg+xml,marked-region' }) });
    check('phone edit link creates one marked note', [created.ok, created.note?.anchor?.quote, created.note?.stroke?.points?.length, created.note?.thumbnail?.startsWith('data:image/')], [true, 'Target paragraph.', 3, true]);
    const drawing = await call('path=drawing.excalidraw&action=note', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ text: 'This mark is a note.', author: 'You', anchor: { kind: 'page-area', page: 1, x: 80, y: 90 }, stroke, thumbnail: 'data:image/svg+xml,marked-region' }) });
    check('drawing mark remains a page note', [drawing.ok, drawing.note?.anchor?.kind, drawing.note?.stroke?.points?.length], [true, 'page-area', 3]);
    writeFileSync(join(folder, 'plan.md'), 'Inserted heading.\nOpening paragraph.\nTarget paragraph.\nClosing paragraph.\n');
    const notes = (await call('action=notes')).notes ?? [];
    check('desk places stroke on the same sentence', [notes[0]?.placed, notes[0]?.anchor?.quote, notes[0]?.stroke?.points?.length], [true, 'Target paragraph.', 3]);
    check('drawing note is not a drawing element', [notes[1]?.anchor?.kind, notes[1]?.anchor?.id ?? null], ['page-area', null]);
    const done = await call('path=plan.md&action=note-done', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ id: notes[0]?.id }) });
    const other = await call('path=plan.md&action=note-done', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ id: notes[1]?.id }) });
    const after = (await call('action=notes')).notes ?? [];
    check('a finished note is kept as finished, a note of another document stays open', [done.ok, other.ok, after[0]?.resolved, after[1]?.resolved], [true, false, true, false]);
    return failures.length ? simWorldFailure(failures.join('\n'), failures[0]) : { ok: true };
  },
}];
