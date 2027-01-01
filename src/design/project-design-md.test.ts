import { afterEach, expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { handleDesignBoards } from '../nexus/api/design-boards';
import { DESIGN_BOARDS_PATH } from '../nexus/api/rest-route-paths';
import { createDesignBoard } from './design-model';
import { createDesignStore } from './design-store';
import { projectDesignMd } from './project-design-md';

const roots: string[] = [];
const folder = (): string => { const root = mkdtempSync(join(tmpdir(), 'design-md-')); roots.push(root); return root; };
afterEach(() => { for (const r of roots.splice(0)) rmSync(r, { recursive: true, force: true }); });

test('a drawing asked by words is told how the project looks, and only when the project says so', async () => {
  const seen = async (root: string): Promise<string> => {
    let told = '';
    createDesignStore({ projectRoot: root }).saveBoard(createDesignBoard({ id: 'board-md', projectId: 'p', title: 'One', frames: [] }));
    const path = `${DESIGN_BOARDS_PATH}/board-md`;
    const res = await handleDesignBoards(new Request(`http://x${path}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ action: 'canvas-ask', text: '로그인 화면' }) }), path, {
      resolveRepository: () => ({ repoRoot: root, repoSource: 'config' }), now: () => '2026-12-30T00:00:00.000Z',
      askEdit: async (_system, user) => { told = user; return JSON.stringify({ say: '그렸습니다', ops: [{ op: 'add-frame', id: 'a', title: 'A', width: 390, height: 844, layers: [] }] }); },
    });
    expect(res.status).toBe(200);
    return told;
  };
  const with_ = folder(), without = folder();
  writeFileSync(join(with_, 'DESIGN.md'), 'primary: "#1D2751"');
  expect(await seen(with_)).toContain('#1D2751');
  expect(await seen(without)).not.toContain('DESIGN.md');
});

test('a link, a folder of that name and an empty file are no DESIGN.md', () => {
  const a = folder(), b = folder(), c = folder();
  writeFileSync(join(a, 'elsewhere.txt'), 'secret'); symlinkSync(join(a, 'elsewhere.txt'), join(a, 'DESIGN.md'));
  mkdirSync(join(b, 'DESIGN.md')); writeFileSync(join(c, 'DESIGN.md'), ' \n');
  expect([a, b, c].map(projectDesignMd)).toEqual([null, null, null]);
});
