// DESIGN-CANVAS-EDITOR-V0 — the canvas page saves through PUT /v1/design/boards/<id>: an edited layer style
// (token fill · corner · padding · font) comes back the same from GET; an invalid style is refused, nothing written.
import { afterEach, expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createDesignBoard } from '../../design/design-model';
import { createDesignStore } from '../../design/design-store';
import { applyLayerStyleEdit } from '../../design/layer-style-edit';
import { handleDesignBoards, type DesignBoardsRouteDeps } from './design-boards';
import { DESIGN_BOARDS_PATH } from './rest-route-paths';

const roots: string[] = [];
afterEach(() => { for (const r of roots.splice(0)) rmSync(r, { recursive: true, force: true }); });

const call = (method: string, path: string, deps: Partial<DesignBoardsRouteDeps>, body?: unknown) =>
  handleDesignBoards(new Request(`http://x${path}`, {
    method, ...(body === undefined ? {} : { body: JSON.stringify(body), headers: { 'content-type': 'application/json' } }),
  }), path, deps);

test('canvas edit saved through PUT reopens through GET with the same values; bad style refused', async () => {
  const repoRoot = mkdtempSync(join(tmpdir(), 'design-canvas-api-'));
  roots.push(repoRoot);
  const deps: Partial<DesignBoardsRouteDeps> = { resolveRepository: () => ({ repoRoot, repoSource: 'config' }), now: () => '2026-12-12T00:00:01.000Z' };
  const base = createDesignBoard({
    id: 'canvas-api', projectId: 'p', title: 'Canvas', updatedAt: '2026-12-12T00:00:00.000Z',
    themeTokens: { '--accent': '#4579F2', '--accent-strong': '#2F5FD9' },
    frames: [{ id: 'f1', title: 'Signup', stepId: null, device: 'mobile', width: 390, height: 844,
      layers: [{ id: 'btn', name: 'Button', kind: 'button', dataEl: 'signup.submit', tokenRefs: { fill: '--accent' } }] }],
  });
  const path = `${DESIGN_BOARDS_PATH}/canvas-api`;
  createDesignStore({ projectRoot: repoRoot }).saveBoard(base);

  let edited = (await (await call('GET', path, deps)).json() as { board: typeof base }).board;
  for (const edit of [{ prop: 'fill', token: '--accent-strong' }, { prop: 'radius', value: 26 }, { prop: 'padding', value: [16, 24] }, { prop: 'font', value: 'Pretendard SemiBold 14' }] as const) {
    const r = applyLayerStyleEdit(edited, 'f1', 'btn', edit);
    if (!r.ok) throw new Error(r.reason);
    edited = r.value;
  }
  expect((await call('PUT', path, deps, edited)).status).toBe(200);
  const got = (await (await call('GET', path, deps)).json()) as { board: typeof base };
  expect(got.board.frames[0]!.layers[0]).toEqual(edited.frames[0]!.layers[0]!);

  const file = join(repoRoot, '.elanous', 'design', 'boards', 'canvas-api.json');
  const before = readFileSync(file, 'utf8');
  const bad = JSON.parse(JSON.stringify(edited));
  bad.frames[0].layers[0].style.padding = [-4, 8];
  const refused = await call('PUT', path, deps, bad);
  expect(refused.status).toBe(400);
  expect(readFileSync(file, 'utf8')).toBe(before);
});

test('applying a design system persists the CSS token used by a canvas layer', async () => {
  const repoRoot = mkdtempSync(join(tmpdir(), 'design-canvas-system-'));
  roots.push(repoRoot);
  const deps: Partial<DesignBoardsRouteDeps> = { resolveRepository: () => ({ repoRoot, repoSource: 'config' }), now: () => '2026-12-12T00:00:01.000Z' };
  const base = createDesignBoard({
    id: 'canvas-system', projectId: 'p', title: 'Canvas', updatedAt: '2026-12-12T00:00:00.000Z',
    themeTokens: { '--accent': '#4579F2' },
    frames: [{ id: 'f1', title: 'Signup', stepId: null, device: 'mobile', width: 390, height: 844,
      layers: [{ id: 'btn', name: 'Button', kind: 'button', dataEl: 'signup.submit', tokenRefs: { fill: '--accent' } }] }],
  });
  const path = `${DESIGN_BOARDS_PATH}/canvas-system`;
  createDesignStore({ projectRoot: repoRoot }).saveBoard(base);
  const applied = await call('POST', path, deps, { systemId: 'brutalism' });
  expect(applied.status).toBe(200);
  const appliedBoard = (await applied.json() as { board: typeof base }).board;
  const ref = appliedBoard.frames[0]!.layers[0]!.tokenRefs.fill!;
  const css = readFileSync(join(import.meta.dir, '../../../docs/design/systems/brutalism/tokens.css'), 'utf8');
  const cssAccent = /^\s*--accent\s*:\s*([^;]+);/m.exec(css)?.[1]?.trim();
  expect(ref).toBe('--accent');
  if (!cssAccent) throw new Error('brutalism CSS is missing --accent');
  expect(appliedBoard.themeTokens[ref]).toBe(cssAccent);
  const reopened = (await (await call('GET', path, deps)).json() as { board: typeof base }).board;
  expect(reopened.themeTokens[ref]).toBe(cssAccent);
});

import { testDesktopDeviceIds } from '../../../test/design-device-frames-regression';
testDesktopDeviceIds();
