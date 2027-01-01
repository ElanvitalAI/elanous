// Board document kind: distinguished from plain .excalidraw, created via action=new, and placed in «생각» before requirements on the map.
import { mkdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { makeMap } from '../../../../apps/pwa/src/lib/design/design-docs-refs-client.js';
import { docEditable, docKind } from '../../../design/docs/doc-kinds.js';
import { LANES, laneOf } from '../../../design/docs/doc-map.js';
import { handleDesignDocs } from '../../../nexus/api/design-docs.js';
import { boardPage } from './board-page.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';
import { madeUp, SET } from './docs-made-up-set.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'DOCS-BOARD-KIND',
  title: 'Board filenames are registered as board, plain .excalidraw stays excalidraw, and boards sit in «생각» before requirements',
  async run(ctx) {
    const failures: string[] = [];
    const check = (name: string, actual: unknown, expected: unknown) => {
      ctx.recorder.event('design.docs', { name, actual, expected });
      if (JSON.stringify(actual) !== JSON.stringify(expected)) failures.push(`${name}: expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`);
    };

    // C1: a board file opens as the drawing, with no second bar of tools above it, also for one who only looks
    const drawn = await boardPage('excalidraw', false);
    check('a drawing opens', drawn.startsWith('<div') && drawn.includes('design.docs.excalidraw'), true);
    check('a board opens as the drawing', await boardPage('board', false), drawn);
    check('a board on a look-only link opens as the drawing', await boardPage('board', true), drawn);
    check('board kind', docKind('docs/ideas.board.excalidraw'), 'board');
    check('board editable', docEditable('docs/ideas.board.excalidraw'), true);
    check('plain excalidraw stays excalidraw', docKind('docs/ux-flow.excalidraw'), 'excalidraw');
    check('bare board ending is null', docKind('.board.excalidraw'), null);

    // Creation via real route: board vs drawing
    const folder = join(ctx.universeRoot, 'project');
    mkdirSync(folder, { recursive: true });
    const client = madeUp(folder, { 'docs/01-requirements.md': SET['docs/01-requirements.md']! });
    const route = (path: string, init?: RequestInit) => handleDesignDocs(new Request(`http://pc/v1/design/docs${path}`, init), { resolveRepository: () => ({ repoRoot: folder, repoSource: 'project' }), projectFolder: () => null });
    const make = async (kind: string, name: string) => (await route('?action=new', { method: 'POST', body: JSON.stringify({ kind, name, language: 'ko' }) })).json() as Promise<{ ok: boolean; path?: string }>;

    const board = await make('board', 'brainstorm');
    check('board created path', board.path, 'docs/brainstorm.board.excalidraw');
    const boardRead = await (await route('?path=docs%2Fbrainstorm.board.excalidraw')).json() as { kind: string; text: string };
    check('board read kind', boardRead.kind, 'board');
    check('board initial json', JSON.parse(boardRead.text).type, 'excalidraw');

    // Save and reopen through the shipped route, including fields unknown to the editor.
    const boardPath = '?path=docs%2Fbrainstorm.board.excalidraw';
    const initial = await (await route(boardPath)).json() as { version: string; text: string };
    const elements = [{ id: 'note-1', type: 'rectangle', x: 14, y: 27, width: 180, height: 90, customData: { elanous: { kind: 'sticky', text: 'Discuss' }, future: [1, 2] } },
      { id: 'section-1', type: 'text', x: 44, y: 52, text: 'Ideas', customData: { elanous: { kind: 'section' } } }];
    const savedText = JSON.stringify({ ...JSON.parse(initial.text), elements });
    const saved = await (await route(boardPath, { method: 'PUT', body: JSON.stringify({ text: savedText, version: initial.version }) })).json() as { ok: boolean };
    check('board save succeeded', saved.ok, true);
    const reopened = await (await route(boardPath)).json() as { text: string };
    check('board reopened elements field by field', JSON.parse(reopened.text).elements, elements);

    // The model is outside the product; the board recognition and ask route are not.
    const asked = await handleDesignDocs(new Request(`http://pc/v1/design/docs${boardPath}`, { method: 'POST', body: JSON.stringify({ action: 'ask', text: 'Describe the board', write: false }) }), {
      resolveRepository: () => ({ repoRoot: folder, repoSource: 'project' }), projectFolder: () => null,
      authorBrain: async () => ({ text: JSON.stringify({ say: 'Two ideas', ops: [] }), provider: 'test', model: 'test' }),
    });
    const askedBody = await asked.json() as { ok: boolean; say?: string; reason?: string };
    check('board ask status', asked.status, 200);
    check('board ask answer', askedBody.say, 'Two ideas');

    const drawing = await make('drawing', 'sketch');
    check('drawing created path', drawing.path, 'docs/sketch.excalidraw');
    const drawingRead = await (await route('?path=docs%2Fsketch.excalidraw')).json() as { kind: string };
    check('plain drawing read kind', drawingRead.kind, 'excalidraw');

    // C2: map-lane metadata and unfolded map placement
    const thinkingIdx = LANES.findIndex(([, label]) => label === '생각');
    const reqIdx = LANES.findIndex(([id]) => id === 'requirements');
    check('생각 lane before requirements', thinkingIdx >= 0 && thinkingIdx < reqIdx, true);
    check('board laneOf', laneOf('docs/brainstorm.board.excalidraw', undefined), LANES[thinkingIdx]![0]);
    check('plain drawing laneOf', laneOf('docs/sketch.excalidraw', undefined), 'other');

    const made = await makeMap(client);
    check('map made', made.ok && made.cards, 3);
    interface Node { id: string; type: string; file?: string; label?: string; x: number; y: number; width: number; height: number }
    const canvas = JSON.parse(readFileSync(join(folder, 'docs/architecture.canvas'), 'utf8')) as { nodes: Node[] };
    const lanes = canvas.nodes.filter((g) => g.type === 'group').map((g) => [
      g.label,
      canvas.nodes.filter((n) => n.type === 'file' && n.x >= g.x && n.x + n.width <= g.x + g.width && n.y + n.height <= g.y + g.height).map((n) => n.file!.slice(5)),
    ]);
    check('map lanes order and membership', lanes, [
      ['생각', ['brainstorm.board.excalidraw']],
      ['요구사항', ['01-requirements.md']],
      ['그 밖', ['sketch.excalidraw']],
    ]);

    if (failures.length) return simWorldFailure(failures.join('\n'), failures[0]);
    return { ok: true };
  },
}];
