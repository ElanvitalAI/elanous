// C1: Plain .excalidraw files are not treated as boards and retain drawing tools.
// C2: Boards appear in the map's «생각» lane before requirements.
// E1: Existing pinned document kinds and lane assignments remain unchanged.
import { mkdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { makeMap } from '../../../../apps/pwa/src/lib/design/design-docs-refs-client.js';
import { DESIGN_NEW_DOCUMENT_KO } from '../../../../apps/pwa/src/lib/words/design-new-document.js';
import { docEditable, docKind } from '../../../design/docs/doc-kinds.js';
import { LANES, laneOf } from '../../../design/docs/doc-map.js';
import { handleDesignDocs } from '../../../nexus/api/design-docs.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';
import { madeUp, SET } from './docs-made-up-set.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'ELAN-ASK-RUN-2E7DDA6D-CC4B-4E97-9E7F-C01C55441A85-1-REST-OPEN',
  title: 'Plain .excalidraw files keep drawing tools and are not boards, and boards sit in «생각» before requirements',
  async run(ctx) {
    const failures: string[] = [];
    const check = (name: string, actual: unknown, expected: unknown) => {
      ctx.recorder.event('design.docs', { name, actual, expected });
      if (JSON.stringify(actual) !== JSON.stringify(expected)) {
        failures.push(`${name}: expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`);
      }
    };

    // C1: plain .excalidraw is not a board and retains drawing tools; .board.excalidraw is board
    check('plain excalidraw kind', docKind('docs/sketch.excalidraw'), 'excalidraw');
    check('plain excalidraw not board', docKind('docs/sketch.excalidraw') === 'board', false);
    check('plain excalidraw editable', docEditable('docs/sketch.excalidraw'), true);
    check('board kind', docKind('docs/ideas.board.excalidraw'), 'board');
    check('board editable', docEditable('docs/ideas.board.excalidraw'), true);
    check('bare .board.excalidraw rejected', docKind('.board.excalidraw'), null);
    check('Board label localized', DESIGN_NEW_DOCUMENT_KO['Board'], '보드');
    check('Drawing label localized', DESIGN_NEW_DOCUMENT_KO['Drawing'], '그림');

    // E1: existing pinned document kinds and lanes stay unchanged
    check('pinned ux-flow kind', docKind('docs/ux-flow.excalidraw'), 'excalidraw');
    check('pinned ux-flow lane', laneOf('docs/ux-flow.excalidraw', undefined), 'ux');
    check('pinned excalidraw.md kind', docKind('docs/notes.excalidraw.md'), 'excalidraw');
    check('pinned excalidraw.md readonly', docEditable('docs/notes.excalidraw.md'), false);
    check('pinned requirements lane', laneOf('docs/01-requirements.md', undefined), 'requirements');

    // U1: drive synthetic events through the shipped entry point (handleDesignDocs)
    const folder = join(ctx.universeRoot, 'project');
    mkdirSync(folder, { recursive: true });
    const client = madeUp(folder, { 'docs/01-requirements.md': SET['docs/01-requirements.md']! });
    const askReply = JSON.stringify({
      say: 'Added a box',
      ops: [{ op: 'add-box', id: 'box-1', shape: 'rectangle', label: 'Login', x: 40, y: 40, width: 140, height: 60 }],
    });
    const route = (path: string, init?: RequestInit) =>
      handleDesignDocs(new Request(`http://pc/v1/design/docs${path}`, init), {
        resolveRepository: () => ({ repoRoot: folder, repoSource: 'project' }),
        projectFolder: () => null,
        askEdit: async () => askReply,
      });

    const createDoc = async (kind: string, name: string) =>
      (await route('?action=new', { method: 'POST', body: JSON.stringify({ kind, name, language: 'ko' }) })).json() as Promise<{ ok: boolean; path?: string }>;

    const board = await createDoc('board', 'brainstorm');
    check('board created path', board.path, 'docs/brainstorm.board.excalidraw');
    const boardRead = await (await route('?path=docs%2Fbrainstorm.board.excalidraw')).json() as { ok: boolean; kind: string; text: string };
    check('board read kind', boardRead.kind, 'board');
    check('board initial json type', JSON.parse(boardRead.text).type, 'excalidraw');

    const drawing = await createDoc('drawing', 'sketch');
    check('plain drawing created path', drawing.path, 'docs/sketch.excalidraw');
    const drawingRead = await (await route('?path=docs%2Fsketch.excalidraw')).json() as { ok: boolean; kind: string };
    check('plain drawing read kind', drawingRead.kind, 'excalidraw');

    // Plain .excalidraw retains drawing tools (askEdit op application through shipped route)
    const askRes = await (await route('?path=docs%2Fsketch.excalidraw', {
      method: 'POST',
      body: JSON.stringify({ action: 'ask', text: 'add Login box', write: false }),
    })).json() as { ok: boolean; ops?: unknown[]; made?: unknown[] };
    check('plain drawing ask ok', askRes.ok, true);
    check('plain drawing ask ops count', askRes.ops?.length ?? 0, 1);

    // C2: map lists boards in «생각» lane before requirements
    const thinkingIdx = LANES.findIndex(([, label]) => label === '생각');
    const reqIdx = LANES.findIndex(([id]) => id === 'requirements');
    check('생각 lane before requirements', thinkingIdx >= 0 && thinkingIdx < reqIdx, true);
    check('board laneOf is thinking', laneOf('docs/brainstorm.board.excalidraw', undefined), 'thinking');
    check('plain drawing laneOf is other', laneOf('docs/sketch.excalidraw', undefined), 'other');

    const made = await makeMap(client);
    check('map created cards count', made.ok && made.cards, 3);
    interface Node { id: string; type: string; file?: string; label?: string; x: number; y: number; width: number; height: number }
    const canvas = JSON.parse(readFileSync(join(folder, 'docs/architecture.canvas'), 'utf8')) as { nodes: Node[] };
    const lanes = canvas.nodes.filter((g) => g.type === 'group').map((g) => [
      g.label,
      canvas.nodes
        .filter((n) => n.type === 'file' && n.x >= g.x && n.x + n.width <= g.x + g.width && n.y + n.height <= g.y + g.height)
        .map((n) => n.file!.slice('docs/'.length)),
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
