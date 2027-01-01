import { expect, test } from 'bun:test';
import { checkDrawing } from './canvas-check.js';
import { createDesignBoard } from './design-model.js';
import { defaultDesignSystemsDir, listDesignSystems } from './design-systems.js';
import { dressOf, startInTheme } from './theme-start.js';

const NOW = '2026-12-29T00:00:00.000Z';

test('every bundled theme starts a document of two screens whose words can be read', () => {
  const themes = listDesignSystems(defaultDesignSystemsDir());
  expect(themes).not.toHaveLength(0);
  const bad: string[] = [];
  for (const { id, swatch } of themes) {
    const start = startInTheme(id, swatch, 'ko', NOW);
    if (!start) { bad.push(`${id}: no colours`); continue; }
    expect(start.frames.map((f) => [f.width, f.layers.length])).toEqual([[390, 6], [1280, 5]]);
    const board = createDesignBoard({ id: 'b', projectId: 'p', title: id, frames: start.frames, updatedAt: NOW });
    for (const f of board.frames) for (const fault of checkDrawing(board, f.id).faults) if (fault.kind === 'contrast') bad.push(`${id} ${f.id} ${fault.name} ${fault.is}`);
  }
  expect(bad).toEqual([]);
}, 60_000);

test('the ground is the ground of the theme, and a theme without colours starts nothing', () => {
  expect(startInTheme('a', { bg: '#101010', fg: '#fafafa', accent: '#ffcc00' }, 'en', NOW)!.frames[0]!.fill).toBe('#101010');
  expect(dressOf({ bg: '#101010', fg: '#fafafa', accent: '#ffcc00' })!.onAccent).toBe('#101010');
  expect(startInTheme('a', { bg: 'var(--x)', fg: '#000000', accent: '#ff0000' }, 'en', NOW)).toBeNull();
});

test('the wide screen ends with its footer, right under the last part', () => {
  const wide = startInTheme('a', { bg: '#ffffff', fg: '#111111', accent: '#0a66ff' }, 'ko', NOW)!.frames[1]!, places = wide.layers.map((layer) => layer.at!);
  const foot = places.at(-1)!, above = Math.max(...places.slice(0, -1).map((at) => at.y + at.h));
  expect(wide.height).toBe(foot.y + foot.h);
  expect(foot.y - above).toBeGreaterThan(0);
  expect(foot.y - above).toBeLessThan(foot.h);
});
