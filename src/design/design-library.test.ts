import { createDesignStore } from '../../apps/desktop/src/design/design-store.js';
import { handleDesignBoards } from '../nexus/api/design-boards.js';
import { DESIGN_BOARDS_PATH } from '../nexus/api/rest-route-paths.js';
import { decompose } from '../webclone/webclone-decompose.js';
import { describe, expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { listDesignSystems } from './design-systems.js';
import { saveCustomSystem } from './design-library.js';
import { promotePaletteToSystem } from './system-from-extract.js';

describe('saveCustomSystem', () => {
  test('저장 모양이 listDesignSystems 로 읽히고 SOURCE.json commit 은 custom 이다', () => {
    const dir = mkdtempSync(join(tmpdir(), 'design-library-'));
    try {
      const system = promotePaletteToSystem(['#ffffff', '#111111', '#2255cc'], { id: 'ink-note', name: 'Ink Note' });
      const saved = saveCustomSystem(dir, system, { systemsDir: dir });
      expect(saved.dir).toBe(join(dir, 'ink-note'));
      expect(JSON.parse(readFileSync(join(dir, 'SOURCE.json'), 'utf8'))).toEqual({ commit: 'custom' });
      const listed = listDesignSystems(dir);
      expect(listed.map((item) => item.id)).toEqual(['ink-note']);
      expect(listed[0]).toMatchObject({
        name: 'Ink Note',
        category: 'Custom',
        sourceCommit: 'custom',
        swatch: { bg: '#ffffff', fg: '#111111', accent: '#2255cc' },
      });
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test('번들 id 와 테마 id 는 거부한다', () => {
    const dir = mkdtempSync(join(tmpdir(), 'design-library-'));
    try {
      const bundled = promotePaletteToSystem(['#fff', '#111'], { id: 'minimal', name: 'Nope' });
      expect(() => saveCustomSystem(dir, bundled)).toThrow(/겹친다/);
      const theme = promotePaletteToSystem(['#fff', '#111'], { id: 'nord-light', name: 'Nope' });
      expect(() => saveCustomSystem(dir, theme)).toThrow(/겹친다/);
      const bad = promotePaletteToSystem(['#fff', '#111'], { id: 'Has_Space', name: 'Nope' });
      expect(() => saveCustomSystem(dir, bad)).toThrow(/거부/);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

test('the board import event persists a frame and rejects a damaged extraction', async () => {
  const repoRoot = mkdtempSync(join(tmpdir(), 'design-import-'));
  const deps = { resolveRepository: () => ({ repoRoot, repoSource: 'config' as const }), newId: () => 'site' };
  const pack = {
    spec: decompose({ url: 'https://site.invalid', html: '<title>Synthetic site</title>', css: '' }),
    tokens: { url: 'https://final.invalid/home', requestedUrl: 'https://site.invalid/', viewport: { w: 800, h: 600 }, customProperties: { '--primary': '#2255cc' },
      roles: {
        h1: { __box: { x: 8, y: 12, w: 90, h: 24 }, 'font-size': '24px', color: 'rgb(18, 34, 56)' },
        button: { __box: { x: 8, y: 50, w: 60, h: 30 }, 'background-color': '#2255cc' },
      } },
  };
  const request = (input: unknown) => handleDesignBoards(new Request(new URL(DESIGN_BOARDS_PATH, 'file:///'), {
    method: 'POST', body: JSON.stringify({ action: 'import-webclone', pack: input }),
  }), DESIGN_BOARDS_PATH, deps);
  try {
    const damaged = await request({ ...pack, tokens: { ...pack.tokens, roles: { ...pack.tokens.roles, button: { __box: null } } } });
    expect(damaged.status).toBe(400);
    expect(await damaged.json()).toMatchObject({ reason: 'invalid-asset-pack', layerCount: 0 });
    const damagedSpec = await request({ ...pack, spec: { ...pack.spec, sections: [{ id: 'hero' }] } });
    expect(damagedSpec.status).toBe(400);
    expect(await damagedSpec.json()).toMatchObject({
      reason: 'invalid-asset-pack', layerCount: 0,
      errors: ['spec.sections: invalid entry'],
    });
    const unrelated = await request({ ...pack, tokens: { ...pack.tokens, requestedUrl: 'https://other.invalid/' } });
    expect(unrelated.status).toBe(400);
    expect(await unrelated.json()).toMatchObject({
      reason: 'invalid-asset-pack', layerCount: 0,
      errors: ['tokens.requestedUrl: the files must come from the same WebClone capture. Re-export redirected captures with the current WebClone version.'],
    });
    expect(createDesignStore({ projectRoot: repoRoot }).listBoards()).toEqual([]);
    const imported = await request(pack);
    expect(imported.status).toBe(201);
    expect(await imported.json()).toMatchObject({ guidance: 'Use the editable layers and tokens for site analysis and redesign.' });
    const boardPath = `${DESIGN_BOARDS_PATH}/site`;
    const reopened = await handleDesignBoards(new Request(new URL(boardPath, 'file:///')), boardPath, deps);
    expect(reopened.status).toBe(200);
    const { board } = await reopened.json();
    expect(board?.frames).toHaveLength(1);
    expect(board?.frames[0]?.layers).toHaveLength(2);
    expect(board?.frames[0]?.layers).toMatchObject([
      { tokenRefs: { fontSize: '--site-role-h1--font-size', foreground: '--site-role-h1--color' } },
      { tokenRefs: { fill: '--site-role-button--background-color' } },
    ]);
    expect(board?.themeTokens).toMatchObject({
      '--site-role-h1--font-size': '24px',
      '--site-role-h1--color': 'rgb(18, 34, 56)',
      '--site-role-button--background-color': '#2255cc',
    });
    expect(board?.themeTokens['--accent']).toBe('#2255cc');
  } finally {
    rmSync(repoRoot, { recursive: true, force: true });
  }
});
