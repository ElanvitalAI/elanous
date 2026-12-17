// DESIGN-EXPORT-PNG-HTML — the frame screen's «내보내기» through the product entrypoint (POST /v1/design/boards/<id>
// { action: 'export-frame' }) on a board saved by the design store: three files with the drawn frame content land in
// the project's git-ignored outputs folder (repeat export = design-export-repeat.ts).
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import sharp from 'sharp';
import { createDesignBoard } from '../../../../apps/desktop/src/design/design-model.js';
import { createDesignStore } from '../../../../apps/desktop/src/design/design-store.js';
import { handleDesignBoards, type DesignBoardsRouteDeps } from '../../../nexus/api/design-boards.js';
import { DESIGN_BOARDS_PATH } from '../../../nexus/api/rest-route-paths.js';
import type { SimWorldScenario } from '../types.js';

export function savedBoard(projectRoot: string) {
  const board = createDesignBoard({ id: 'signup', projectId: 'project', title: 'Signup', updatedAt: '2026-12-17T00:00:00.000Z',
    themeTokens: { '--accent': '#2563eb', '--on-accent': '#ffffff' },
    frames: [{ id: 'start', title: 'Start', stepId: null, device: 'mobile', width: 390, height: 844, layers: [
      { id: 'title', name: 'Title', kind: 'text', text: 'Create your account', tokenRefs: {} },
      { id: 'cta', name: 'CTA', kind: 'button', text: '가입하기', tokenRefs: { fill: '--accent', foreground: '--on-accent' } },
    ] }] });
  createDesignStore({ projectRoot }).saveBoard(board);
  return board;
}

export async function exportFrame(projectRoot: string, boardId: string, frameId: string): Promise<{ status: number; files: string[] }> {
  const deps: Partial<DesignBoardsRouteDeps> = { resolveRepository: () => ({ repoRoot: projectRoot, repoSource: 'config' }) };
  const path = `${DESIGN_BOARDS_PATH}/${boardId}`;
  const res = await handleDesignBoards(new Request(`http://sim${path}`, {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ action: 'export-frame', frameId }),
  }), path, deps);
  const body = await res.json() as { files?: string[] };
  return { status: res.status, files: (body.files ?? []).map((file) => join(projectRoot, file)) };
}

export const fail = (reason: string) => ({ ok: false as const, diff: reason, reason });

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'DESIGN-EXPORT-PNG-HTML',
  title: 'Frame export event writes PNG · SVG · HTML with the frame content',
  run: async (ctx) => {
    const projectRoot = join(ctx.universeRoot, 'project');
    const board = savedBoard(projectRoot);
    const result = await exportFrame(projectRoot, board.id, 'start');
    ctx.recorder.event('design.export', { status: result.status, files: result.files.length });
    if (result.status !== 200 || result.files.length !== 3 || !result.files.every((file) => existsSync(file))) return fail(`export status ${result.status}`);
    const [pngPath, svgPath, htmlPath] = result.files as [string, string, string];
    const stats = await sharp(readFileSync(pngPath)).stats();
    if (!(stats.channels[0]!.min < stats.channels[0]!.max)) return fail('png is a blank image');
    for (const path of [svgPath, htmlPath]) {
      const text = readFileSync(path, 'utf8');
      if (!text.includes('>Create your account</text>') || !text.includes('>가입하기</text>') || !text.includes('fill="#2563eb"')) return fail(`${path} misses frame content`);
    }
    if (readFileSync(join(projectRoot, '.elanous', 'outputs', '.gitignore'), 'utf8').trim() !== '*') return fail('outputs folder not git-ignored');
    return { ok: true as const };
  },
}];
