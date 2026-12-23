import { expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { applyToCode } from '../../../apps/desktop/src/design/apply-to-code.js';
import { canUndo, noteStep, type UndoRow } from '../../rtcu/run-undo.js';
import { handleDesignBoards } from './design-boards.js';
import { handleOutputCardActionPost } from './output-card-handler.js';
import { DESIGN_BOARDS_PATH } from './rest-route-paths.js';

test('the output card action restores a real file and board and names the sent form', async () => {
  const project = mkdtempSync(join(tmpdir(), 'mixed-undo-'));
  const root = join(project, 'ledger');
  const path = `${DESIGN_BOARDS_PATH}/board`;
  const deps = { undoRoot: root, resolveRepository: () => ({ repoRoot: project, repoSource: 'project' as const }) };
  const request = (method: string, body?: unknown) => handleDesignBoards(new Request(new URL(path, import.meta.url), {
    method, ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  }), path, deps);
  try {
    expect((await handleDesignBoards(new Request(new URL(DESIGN_BOARDS_PATH, import.meta.url), { method: 'POST', body: JSON.stringify({ id: 'board', title: 'Before' }) }), DESIGN_BOARDS_PATH, deps)).status).toBe(201);
    const original = (await (await request('GET')).json() as { board: Record<string, unknown> }).board;
    const file = join(project, 'style.css');
    writeFileSync(file, '.a { color: red; }');
    const page: UndoRow = { id: 'sent', runId: 'run', kind: 'page', target: 'Sent form', beforeHash: '', afterHash: '', handle: '', at: 'now' };
    expect(canUndo([page])).toEqual([{ target: 'Sent form', ok: false }]);
    expect(applyToCode({ project, file, undo: { runId: 'run', note: row => noteStep(root, row) } }, [{ selector: '.a', properties: { color: 'blue' } }]).status).toBe('applied');
    expect((await request('PUT', { board: { ...original, title: 'After' }, runId: 'run' })).status).toBe(200);
    noteStep(root, page);
    const card = { kind: 'rtcu.output-card@1', status: 'done', title: 'Change', app: 'Design', ref: { graph: 'g', run: 'run', node: 'n' }, replay: { href: '' }, irreversible: ['Sent form'] };
    const undo = () => handleOutputCardActionPost(new Request(new URL('/action', import.meta.url), { method: 'POST', body: JSON.stringify({ card, event: { undo: true, runId: 'run' } }) }), root);
    const first = await undo();
    expect(first.status).toBe(200);
    expect(await first.json()).toEqual({ undone: ['board', file], leftAlone: [{ target: 'Sent form', why: 'Cannot be undone' }] });
    expect(readFileSync(file, 'utf8')).toBe('.a { color: red; }');
    expect((await (await request('GET')).json() as { board: { title: string } }).board.title).toBe('Before');
    expect(await (await undo()).json()).toEqual({ undone: [], leftAlone: [{ target: 'Sent form', why: 'Cannot be undone' }] });
  } finally { rmSync(project, { recursive: true, force: true }); }
});
