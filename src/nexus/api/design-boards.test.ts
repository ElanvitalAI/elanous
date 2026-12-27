import { testDesktopDeviceIds } from '../../../test/design-device-frames-regression';
// /v1/design/boards — list (newest first · empty + reason when no project) · get · create · save (validated).
import { afterEach, describe, expect, test } from 'bun:test';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import { createDesignBoard } from '../../../apps/desktop/src/design/design-model';
import { createDesignStore } from '../../../apps/desktop/src/design/design-store';
import { handleDesignBoards, listDesignBoardRows, type DesignBoardsRouteDeps } from './design-boards';
import { DESIGN_BOARDS_PATH } from './rest-route-paths';
import { undoRun } from '../../rtcu/run-undo';
import { boardRevision } from './design-boards';

const roots: string[] = [];
afterEach(() => { for (const r of roots.splice(0)) rmSync(r, { recursive: true, force: true }); });

function projectDeps(root?: string): Partial<DesignBoardsRouteDeps> {
  const repoRoot = root ?? mkdtempSync(join(tmpdir(), 'design-boards-'));
  if (!root) roots.push(repoRoot);
  let n = 0;
  let t = 0;
  return {
    resolveRepository: () => ({ repoRoot, repoSource: 'config' }),
    now: () => `2026-12-12T00:00:0${++t}.000Z`,
    newId: () => `board-t${++n}`,
  };
}

const call = (method: string, path: string, deps: Partial<DesignBoardsRouteDeps>, body?: unknown) =>
  handleDesignBoards(new Request(`http://x${path}`, {
    method, ...(body === undefined ? {} : { body: JSON.stringify(body), headers: { 'content-type': 'application/json' } }),
  }), path, deps);

describe('/v1/design/boards', () => {
  test('finds only confirmed guide versions for the requested use', async () => {
    const deps = { ...projectDeps(), authenticateGuideMember: async () => 'member-1' };
    const post = async (body: object) => call('POST', DESIGN_BOARDS_PATH, deps, body);
    const create = async (use: string, text: string) => {
      const response = await post({ action: 'save-style-guide', use, text });
      const { hash } = await response.json() as { hash: string };
      return { use, hash };
    };
    const newsletter = await create('newsletter', 'Use a bright coral border.');
    await create('newsletter', 'Unconfirmed purple.');
    const poster = await create('poster', 'Use a blue border.');
    expect((await post({ action: 'confirm-style-guide', ...newsletter })).status).toBe(200);
    expect((await post({ action: 'confirm-style-guide', ...poster })).status).toBe(200);
    const found = await post({ action: 'list-style-guides', use: 'newsletter' });
    expect(found.status).toBe(200);
    expect(await found.json()).toEqual({ ok: true, guides: [{ hash: '960f96df247cad89f693cf20c1fd602449f4b060ddc263b3a0ea86a9a5da3fec', text: 'Use a bright coral border.' }] });
    expect(await (await post({ action: 'list-style-guides', use: 'other' })).json()).toEqual({ ok: true, guides: [] });
    expect((await post({ action: 'list-style-guides', use: '../other' })).status).toBe(400);
    const marker = join(deps.resolveRepository!().repoRoot!, '.elanous', 'design', 'style-guides', `newsletter.${newsletter.hash}.human-confirmed`);
    writeFileSync(marker, '{broken');
    const broken = await post({ action: 'list-style-guides', use: 'newsletter' });
    expect(broken.status).toBe(400);
    expect(await broken.json()).toEqual({ ok: false, reason: 'guide-unavailable' });
    expect((await post({ action: 'list-style-guides', use: 'poster' })).status).toBe(200);
  });
  test('style guide confirmation requires a signed-in member and preserves the reviewed version', async () => {
    const deps = projectDeps();
    const draft = await call('POST', DESIGN_BOARDS_PATH, deps, { action: 'save-style-guide', use: 'newsletter', text: 'Use a bright coral border.' });
    const { hash } = await draft.json() as { hash: string };
    const ref = { use: 'newsletter', hash };
    const unauthenticated = await call('POST', DESIGN_BOARDS_PATH, deps, { action: 'confirm-style-guide', ...ref });
    expect(unauthenticated.status).toBe(401);
    expect(await unauthenticated.json()).toEqual({ ok: false, reason: 'member-connection-required' });
    const reviewed = await call('POST', DESIGN_BOARDS_PATH, deps, { action: 'read-style-guide', ...ref });
    expect(await reviewed.json()).toEqual({ ok: true, text: 'Use a bright coral border.' });
    const authorized = { ...deps, authenticateGuideMember: async () => 'member-1' };
    expect((await call('POST', DESIGN_BOARDS_PATH, authorized, { action: 'confirm-style-guide', ...ref })).status).toBe(200);
    const marker = join(deps.resolveRepository!().repoRoot!, '.elanous', 'design', 'style-guides', `newsletter.${hash}.human-confirmed`);
    expect(JSON.parse(readFileSync(marker, 'utf8'))).toEqual({ use: 'newsletter', hash, memberId: 'member-1' });
  });
  test('space-scoped orders reject a request without a member session', async () => {
    const deps = { ...projectDeps(), person: 'person-1' };
    await call('POST', DESIGN_BOARDS_PATH, deps, { id: 'space-board', title: 'Space board' });
    const path = `${DESIGN_BOARDS_PATH}/space-board`;
    const req = new Request(`http://x${path}?space=another-space`, {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ action: 'design-order-list' }),
    });
    const response = await handleDesignBoards(req, path, deps);
    expect(response.status).toBe(404);
    expect(await response.json()).toEqual({ ok: false, reason: 'not-found' });
  });
  test('run-scoped PUT records the previous board and detects subsequent edits', async () => {
    const deps = projectDeps();
    const project = deps.resolveRepository!().repoRoot!;
    deps.undoRoot = join(project, 'ledger');
    const path = `${DESIGN_BOARDS_PATH}/undo-board`;
    await call('POST', DESIGN_BOARDS_PATH, deps, { id: 'undo-board', title: 'Before' });
    const before = (await (await call('GET', path, deps)).json() as { board: Record<string, unknown> }).board;
    expect((await call('PUT', path, deps, { board: { ...before, title: 'After' }, runId: 'run' })).status).toBe(200);
    const store = createDesignStore({ projectRoot: project });
    const ports = {
      hashOf: async () => { const board = store.loadBoard('undo-board'); return board ? boardRevision(board) : null; },
      back: async (row: { handle: string }) => { const saved = JSON.parse(row.handle); store.saveBoard(saved.board); },
    };
    expect(await undoRun(deps.undoRoot, 'run', ports)).toEqual({ undone: ['undo-board'], leftAlone: [] });
    expect(store.loadBoard('undo-board')?.title).toBe('Before');
    expect(await undoRun(deps.undoRoot, 'run', ports)).toEqual({ undone: [], leftAlone: [] });
    const restored = (await (await call('GET', path, deps)).json() as { board: Record<string, unknown> }).board;
    expect((await call('PUT', path, deps, { board: { ...restored, title: 'Run edit' }, runId: 'run2' })).status).toBe(200);
    const changed = (await (await call('GET', path, deps)).json() as { board: Record<string, unknown> }).board;
    expect((await call('PUT', path, deps, { ...changed, title: 'Person edit' })).status).toBe(200);
    expect(await undoRun(deps.undoRoot, 'run2', ports)).toEqual({ undone: [], leftAlone: [{ target: 'undo-board', why: 'Changed since the run' }] });
    expect(store.loadBoard('undo-board')?.title).toBe('Person edit');
  });
  test('prompt creates linked frames; a question creates no board', async () => {
    const deps = projectDeps();
    let calls = 0;
    const ask = async () => { calls++; return JSON.stringify({ steps: [
      { title: 'Sign up', elements: [{ kind: 'input', text: 'Email' }] },
      { title: 'Book', elements: [{ kind: 'button', text: 'Choose' }] },
      { title: 'Pay', elements: [{ kind: 'input', text: 'Card' }] },
      { title: 'Done', elements: [{ kind: 'text', text: 'Confirmed' }] },
    ] }); };
    const res = await call('POST', DESIGN_BOARDS_PATH, { ...deps, ask }, { action: 'from-prompt', prompt: 'booking app: sign up to payment', device: 'mobile' });
    expect(res.status).toBe(201);
    const body = await res.json() as { board: { steps: { id: string; frameId: string }[]; frames: { id: string; stepId: string }[] } };
    expect(body.board.steps.map(s => s.frameId)).toEqual(['frame-1', 'frame-2', 'frame-3', 'frame-4']);
    expect(body.board.frames.map(f => f.stepId)).toEqual(['step-1', 'step-2', 'step-3', 'step-4']);
    expect(calls).toBe(1);
    const qdeps = projectDeps();
    const q = await call('POST', DESIGN_BOARDS_PATH, { ...qdeps, ask: async () => '{"question":"Which service?"}' }, { action: 'from-prompt', prompt: 'booking', device: 'web' });
    expect(await q.json()).toEqual({ ok: true, question: 'Which service?' });
    expect(listDesignBoardRows(qdeps).boards).toEqual([]);
    const noLlmDeps = projectDeps();
    const noLlm = await call('POST', DESIGN_BOARDS_PATH, { ...noLlmDeps, ask: async () => { throw new Error('Brain unavailable'); } }, { action: 'from-prompt', prompt: 'booking', device: 'web' });
    expect(noLlm.status).toBe(503);
    expect(await noLlm.json()).toEqual({ ok: false, reason: 'no-llm' });
    expect(listDesignBoardRows(noLlmDeps).boards).toEqual([]);
  });
  test('no project → empty list with a reason, not an error', async () => {
    const res = await call('GET', DESIGN_BOARDS_PATH, { resolveRepository: () => ({ repoRoot: null, repoSource: null }) });
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ ok: true, boards: [], reason: 'no-repository' });
  });

  test('missing project folder → empty list · reason no-directory', () => {
    const body = listDesignBoardRows({ resolveRepository: () => ({ repoRoot: join(tmpdir(), 'nope-design-boards-x'), repoSource: 'config' }) });
    expect(body).toMatchObject({ boards: [], reason: 'no-directory' });
  });

  test('project without boards → empty list, reason null', () => {
    expect(listDesignBoardRows(projectDeps())).toMatchObject({ boards: [], reason: null });
  });

  test('create → list (newest first) → get → save', async () => {
    const deps = projectDeps();
    const a = await call('POST', DESIGN_BOARDS_PATH, deps, { title: 'Signup flow' });
    expect(a.status).toBe(201);
    const created = (await a.json()) as { board: { id: string; projectId: string; activeDevice: string } };
    expect(created.board.id).toBe('board-t1');
    expect(created.board.activeDevice).toBe('web');
    expect((created.board as unknown as { themeTokens: Record<string, string> }).themeTokens['--accent']).toBeTruthy();
    expect(created.board.projectId).toBe(basename(deps.resolveRepository!().repoRoot!));
    const b = await call('POST', DESIGN_BOARDS_PATH, deps, { id: 'checkout', title: 'Checkout', activeDevice: 'mobile' });
    expect(b.status).toBe(201);

    const list = (await (await call('GET', DESIGN_BOARDS_PATH, deps)).json()) as { boards: Array<{ id: string; device: string; stepCount: number; frameCount: number }> };
    expect(list.boards.map((r) => r.id)).toEqual(['checkout', 'board-t1']);
    expect(list.boards[0]).toMatchObject({ device: 'mobile', stepCount: 0, frameCount: 0 });

    const got = await call('GET', `${DESIGN_BOARDS_PATH}/checkout`, deps);
    expect(got.status).toBe(200);
    const board = ((await got.json()) as { board: Record<string, unknown> }).board;
    const saved = await call('PUT', `${DESIGN_BOARDS_PATH}/checkout`, deps, { ...board, title: 'Checkout v2' });
    expect(saved.status).toBe(200);
    expect(((await saved.json()) as { board: { title: string } }).board.title).toBe('Checkout v2');
  });

  test('apply bundled system through board API persists the CSS token value and rejects unknown systems', async () => {
    const deps = projectDeps();
    expect((await call('POST', DESIGN_BOARDS_PATH, deps, { id: 'tokens', title: 'Tokens' })).status).toBe(201);
    const path = `${DESIGN_BOARDS_PATH}/tokens`;
    const applied = await call('POST', path, deps, { systemId: 'brutalism' });
    expect(applied.status).toBe(200);
    const board = (await applied.json() as { board: { themeTokens: Record<string, string> } }).board;
    const css = readFileSync(join(import.meta.dir, '../../../docs/design/systems/brutalism/tokens.css'), 'utf8');
    const accent = /^\s*--accent\s*:\s*([^;]+);/m.exec(css)?.[1]?.trim();
    if (!accent) throw new Error('brutalism CSS is missing --accent');
    expect(board.themeTokens['--accent']).toBe(accent);
    expect((await (await call('GET', path, deps)).json() as { board: unknown }).board).toEqual(board);
    expect((await call('POST', path, deps, { systemId: '../missing' })).status).toBe(400);
    expect((await (await call('GET', path, deps)).json() as { board: unknown }).board).toEqual(board);
    expect((await call('POST', `${DESIGN_BOARDS_PATH}/missing`, deps, { systemId: 'brutalism' })).status).toBe(404);
  });

  test('a stale whole-board PUT cannot undo a system applied after the board was loaded', async () => {
    const deps = projectDeps();
    const path = `${DESIGN_BOARDS_PATH}/stale`;
    await call('POST', DESIGN_BOARDS_PATH, deps, { id: 'stale', title: 'Stale' });
    const stale = (await (await call('GET', path, deps)).json() as { board: Record<string, unknown> }).board;
    const applied = await call('POST', path, deps, { systemId: 'brutalism' });
    expect(applied.status).toBe(200);
    const current = (await applied.json() as { board: unknown }).board;
    const save = await call('PUT', path, deps, { ...stale, title: 'Edited elsewhere' });
    expect(save.status).toBe(409);
    expect((await (await call('GET', path, deps)).json() as { board: unknown }).board).toEqual(current);
  });

  test('duplicate create → 409 · unknown id → 404 · bad id → 400', async () => {
    const deps = projectDeps();
    expect((await call('POST', DESIGN_BOARDS_PATH, deps, { id: 'a', title: 'A' })).status).toBe(201);
    expect((await call('POST', DESIGN_BOARDS_PATH, deps, { id: 'a', title: 'A' })).status).toBe(409);
    expect((await call('GET', `${DESIGN_BOARDS_PATH}/zzz`, deps)).status).toBe(404);
    expect((await call('GET', `${DESIGN_BOARDS_PATH}/..%2Fetc`, deps)).status).toBe(400);
  });

  test('invalid board → 400 with reasons · nothing written', async () => {
    const deps = projectDeps();
    expect((await call('POST', DESIGN_BOARDS_PATH, deps, { id: 'x' })).status).toBe(400);
    const bad = await call('PUT', `${DESIGN_BOARDS_PATH}/x`, deps, { schema: 1, id: 'x' });
    expect(bad.status).toBe(400);
    const body = (await bad.json()) as { reason: string; errors: string[] };
    expect(body.reason).toBe('invalid-board');
    expect(body.errors).toContain('board.projectId is required');
    const root = (deps.resolveRepository!()).repoRoot!;
    expect(existsSync(join(root, '.elanous', 'design', 'boards', 'x.json'))).toBe(false);
  });

  test('PUT id must match the path · PUT on a missing board → 404', async () => {
    const deps = projectDeps();
    const board = createDesignBoard({ id: 'one', projectId: 'p', title: 'One', updatedAt: '2026-12-12T00:00:00.000Z' });
    expect((await call('PUT', `${DESIGN_BOARDS_PATH}/two`, deps, board)).status).toBe(400);
    expect((await call('PUT', `${DESIGN_BOARDS_PATH}/one`, deps, board)).status).toBe(404);
  });

  test('PUT over an unreadable board file → 422 and the old file is untouched', async () => {
    const deps = projectDeps();
    const dir = join(deps.resolveRepository!().repoRoot!, '.elanous', 'design', 'boards');
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, 'one.json'), '{broken');
    const board = createDesignBoard({ id: 'one', projectId: 'p', title: 'One', updatedAt: '2026-12-12T00:00:00.000Z' });
    const res = await call('PUT', `${DESIGN_BOARDS_PATH}/one`, deps, board);
    expect(res.status).toBe(422);
    expect(((await res.json()) as { reason: string }).reason).toBe('unreadable');
    expect(readFileSync(join(dir, 'one.json'), 'utf8')).toBe('{broken');
  });

  test('an unreadable board file → empty list with reason unreadable', () => {
    const deps = projectDeps();
    const dir = join(deps.resolveRepository!().repoRoot!, '.elanous', 'design', 'boards');
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, 'broken.json'), '{nope');
    expect(listDesignBoardRows(deps)).toMatchObject({ boards: [], reason: 'unreadable' });
  });

  test('POST { action: export-frame } writes the saved frame as PNG·SVG·HTML under the project outputs folder', async () => {
    const deps = projectDeps();
    const root = deps.resolveRepository!().repoRoot!;
    const board = createDesignBoard({ id: 'exp', projectId: 'p', title: 'Exp', updatedAt: '2026-12-12T00:00:00.000Z', frames: [{
      id: 'home', title: 'Home', stepId: null, device: 'web', width: 320, height: 200,
      layers: [{ id: 'cta', name: 'CTA', kind: 'button', text: 'Start', tokenRefs: {}, style: { fill: '#112233' } }],
    }] });
    createDesignStore({ projectRoot: root }).saveBoard(board);
    const res = await call('POST', `${DESIGN_BOARDS_PATH}/exp`, deps, { action: 'export-frame', frameId: 'home' });
    expect(res.status).toBe(200);
    const body = await res.json() as { ok: boolean; files: string[] };
    expect(body.files).toEqual(['.elanous/outputs/exp-home.png', '.elanous/outputs/exp-home.svg', '.elanous/outputs/exp-home.html']);
    expect(readFileSync(join(root, body.files[1]!), 'utf8')).toContain('>Start</text>');
    expect((await call('POST', `${DESIGN_BOARDS_PATH}/exp`, deps, { action: 'export-frame', frameId: 'nope' })).status).toBe(404);
    expect((await call('POST', `${DESIGN_BOARDS_PATH}/exp`, deps, { action: 'export-frame' })).status).toBe(400);
  });
});

describe('/v1/design/boards?project=<id> (DESIGN-ELEMENT-MENU-COMPONENT)', () => {
  test('the named project folder wins over the default repository · its saved components are listed · unknown id → no-repository', async () => {
    const shown = mkdtempSync(join(tmpdir(), 'design-boards-shown-'));
    const other = mkdtempSync(join(tmpdir(), 'design-boards-other-'));
    roots.push(shown, other);
    const deps: Partial<DesignBoardsRouteDeps> = {
      resolveRepository: () => ({ repoRoot: other, repoSource: 'config' }),
      projectFolder: (id) => (id === 'p-shown' ? shown : null),
      components: (root) => (root === shown ? [{ id: 'c1', name: 'Card', layerCount: 1 }] : []),
    };
    const get = (query: string) => handleDesignBoards(new Request(`http://x${DESIGN_BOARDS_PATH}${query}`), DESIGN_BOARDS_PATH, deps).then((r) => r.json());
    expect(await get('?project=p-shown')).toMatchObject({ repoRoot: shown, repoSource: 'project', reason: null, components: [{ id: 'c1' }] });
    expect(await get('')).toMatchObject({ repoRoot: other, repoSource: 'config', components: [] });
    expect(await get('?project=p-missing')).toMatchObject({ reason: 'no-repository', boards: [], components: [] });
  });
});

testDesktopDeviceIds();
