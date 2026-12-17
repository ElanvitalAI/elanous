// DESIGN-EXPORT-PREVIEW-PARITY — preview = export: the frame export (POST export-frame) draws every layer from the same two
// contracts the canvas preview (PWA PreviewLayer) applies — `layerPaint` (fill · foreground colour · single-line text: a
// multi-line text collapses to one line in both) and `layerLayout` (column · gap · padding · fixed height · clip: a long line is
// clipped to its box, a button with children stacks them like a column) — so the same board shows the same thing in both.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { createDesignBoard, type DesignLayer } from '../../../../apps/desktop/src/design/design-model.js';
import { createDesignStore } from '../../../../apps/desktop/src/design/design-store.js';
import type { SimWorldScenario } from '../types.js';
import { exportFrame, fail } from './design-export-png-html.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'DESIGN-EXPORT-PREVIEW-PARITY',
  title: 'Frame export paints each layer with the preview paint (fill · foreground · single-line text)',
  run: async (ctx) => {
    const projectRoot = join(ctx.universeRoot, 'project');
    const layers: DesignLayer[] = [
      { id: 'heading', name: 'Heading', kind: 'text', text: 'Welcome\nback', tokenRefs: { foreground: '--ink' } },
      { id: 'plain', name: 'Plain', kind: 'text', text: 'No token colour', tokenRefs: {} },
      { id: 'card', name: 'Card', kind: 'container', tokenRefs: { fill: '--panel' }, children: [
        { id: 'cta', name: 'CTA', kind: 'button', text: 'Continue', tokenRefs: { fill: '--accent', foreground: '--on-accent' } },
        { id: 'hex', name: 'Hex', kind: 'component', text: 'Override', tokenRefs: { fill: '--accent' }, style: { fill: '#ff8800' } },
      ] },
      { id: 'long', name: 'Long', kind: 'text', text: 'A very long single line '.repeat(12).trim(), tokenRefs: {} },
      { id: 'parent-button', name: 'Parent button', kind: 'button', tokenRefs: { fill: '--accent' }, children: [
        { id: 'icon-label', name: 'Icon label', kind: 'text', text: 'Pay', tokenRefs: {} },
        { id: 'sub-label', name: 'Sub label', kind: 'text', text: 'secure', tokenRefs: {} },
      ] },
      { id: 'field', name: 'Field', kind: 'input', tokenRefs: {} },
    ];
    const board = createDesignBoard({ id: 'parity', projectId: 'project', title: 'Parity', updatedAt: '2026-12-17T00:00:00.000Z',
      themeTokens: { '--ink': '#123456', '--panel': '#eef2ff', '--accent': '#2563eb', '--on-accent': '#fefefe' },
      frames: [{ id: 'home', title: 'Home', stepId: null, device: 'mobile', width: 390, height: 844, layers }] });
    createDesignStore({ projectRoot }).saveBoard(board);
    const result = await exportFrame(projectRoot, board.id, 'home');
    if (result.status !== 200) return fail(`export status ${result.status}`);
    const svg = readFileSync(result.files[1]!, 'utf8');
    const misses: string[] = [];
    // Hand-calculated from the fixture. Neither the renderer nor its layout helpers supply the oracle.
    const rows: readonly [string, number, number, string | null, string | null, string?][] = [
      ['heading', 0, 32, null, 'Welcome back', '#123456'],
      ['plain', 32, 32, null, 'No token colour'],
      ['card', 64, 124, '#eef2ff', null],
      ['cta', 80, 48, '#2563eb', 'Continue', '#fefefe'],
      ['hex', 140, 32, '#ff8800', 'Override'],
      ['long', 188, 32, null, 'A very long single line '.repeat(12).trim()],
      ['parent-button', 220, 88, '#2563eb', null],
      ['icon-label', 232, 32, null, 'Pay'],
      ['sub-label', 264, 32, null, 'secure'],
      ['field', 308, 48, null, null],
    ];
    for (const [id, y, height, fill, text, color = '#171717'] of rows) {
      const own = svg.split(`<g data-layer-id="${id}"`)[1]?.split(/<g |<\/g>/u)[0];
      if (!own?.includes(`data-y="${y}" data-height="${height}"`)) {
        misses.push(`${id} missing or wrong bounds`);
        continue;
      }
      if (fill && !own.includes(`fill="${fill}"`)) misses.push(`${id} fill`);
      if (text === null) {
        if (own.includes('<text ')) misses.push(`${id} unexpected text`);
        continue;
      }
      if (!own.includes(`fill="${color}">${text}</text>`)) misses.push(`${id} text or foreground`);
      const clip = own.match(/<clipPath id="([^"]+)"><rect x="[\d.]+" y="([\d.]+)" width="[\d.]+" height="([\d.]+)"\/><\/clipPath>/u);
      if (!clip || Number(clip[2]) !== y || Number(clip[3]) !== height || !own.includes(`clip-path="url(#${clip[1]})"`)) misses.push(`${id} clip`);
    }
    ctx.recorder.event('design.export.parity', { misses });
    return misses.length ? fail(misses.join(' · ')) : { ok: true as const };
  },
}];
