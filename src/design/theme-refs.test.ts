import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { boardFromPlan } from './board-from-prompt.js';
import { createDesignBoard, type DesignBoard, type DesignLayer } from './design-model.js';
import { createDesignStore } from './design-store.js';
import { defaultDesignSystemsDir, listDesignSystems } from './design-systems.js';
import { framePaint, layerPaint } from './layer-style-edit.js';
import { themeRefsFor } from './theme-refs.js';

const now = '2026-12-25T00:00:00.000Z';
const kinds = ['container', 'text', 'button', 'input', 'image', 'component'] as const;

function withStore(run: (apply: (board: DesignBoard, systemId: string) => DesignBoard) => void): void {
  const projectRoot = mkdtempSync(join(tmpdir(), 'theme-refs-'));
  try {
    const store = createDesignStore({ projectRoot });
    run((board, systemId) => {
      store.saveBoard(board);
      const result = store.applyFlowEvent({ type: 'design.board.flow.requested', mutation: { kind: 'apply-design-system', boardId: board.id, systemId } });
      return result.board;
    });
  } finally { rmSync(projectRoot, { recursive: true, force: true }); }
}

test('a wireframe the AI drew takes the colors of every one of the 52 themes', () => {
  const plan = { steps: ['A', 'B', 'C'].map((title) => ({ title, elements: kinds.map((kind) => ({ kind, text: kind })) })) };
  const board = boardFromPlan(plan, { title: 'Shop', device: 'web', now });
  const systems = listDesignSystems(defaultDesignSystemsDir());
  expect(systems).toHaveLength(52);
  withStore((apply) => {
    for (const { id, swatch } of systems) {
      const themed = apply(board, id);
      const layer = (kind: string) => layerPaint(themed, themed.frames[0]!.layers.find((l) => l.kind === kind)!);
      expect([id, framePaint(themed).background, layer('text').color, layer('button').fill]).toEqual([id, swatch.bg, swatch.fg, swatch.accent]);
      expect(layer('button').color).toBe(themed.themeTokens['--accent-on']!);
      expect(`${layer('input').radius}px`).toBe(themed.themeTokens['--radius-md']!);
      expect(layer('text').fontFamily.startsWith(themed.themeTokens['--font-body']!.split(',')[0]!)).toBe(true);
      expect(layer('text').radius).toBeNull();
    }
  });
});

const board = (layers: DesignLayer[]): DesignBoard => createDesignBoard({
  id: 'old', projectId: 'p', title: 'Old', updatedAt: now,
  frames: [{ id: 'f', title: 'F', stepId: null, device: 'web', width: 1440, height: 900, layers }],
});

test('a board saved with the old color names, or with none, takes a theme too; colors of its own stay', () => {
  withStore((apply) => {
    const themed = apply(board([
      { id: 'title', name: 'Title', kind: 'text', tokenRefs: { foreground: '--foreground' }, dataEl: 'design.x.title' },
      { id: 'go', name: 'Go', kind: 'button', tokenRefs: { fill: '--primary', foreground: '--primary-foreground' } },
      { id: 'bare', name: 'Bare', kind: 'container', tokenRefs: {}, children: [{ id: 'in', name: 'In', kind: 'button', tokenRefs: {} }] },
      { id: 'own', name: 'Own', kind: 'button', tokenRefs: {}, style: { fill: '#FF0000' } },
      { id: 'linked', name: 'Linked', kind: 'button', tokenRefs: { fill: '--primary' }, dataEl: 'shop.buy' },
    ]), 'brutalism');
    const [title, go, bare, own, linked] = themed.frames[0]!.layers;
    expect(layerPaint(themed, title!).color).toBe(themed.themeTokens['--fg']!);
    expect(layerPaint(themed, go!)).toMatchObject({ fill: themed.themeTokens['--accent'], color: themed.themeTokens['--accent-on'] });
    expect(bare!.children![0]!.tokenRefs).toEqual(themeRefsFor('button'));
    expect([own!.tokenRefs, layerPaint(themed, own!).fill]).toEqual([{}, '#FF0000']);
    // The layer linked to code keeps its reference word for word, and is painted in the theme.
    expect(linked!.tokenRefs).toEqual({ fill: '--primary' });
    expect(layerPaint(themed, linked!).fill).toBe(themed.themeTokens['--accent']!);
  });
});

test('a color name no theme has is still refused', () => {
  withStore((apply) => expect(() => apply(board([{ id: 'x', name: 'X', kind: 'text', tokenRefs: { foreground: '--nowhere' } }]), 'minimal')).toThrow('missing referenced tokens: --nowhere'));
});
