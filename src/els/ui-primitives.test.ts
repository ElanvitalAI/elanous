import { describe, expect, test } from 'bun:test';
import {
  isKnownUiPrimitive,
  lintUiPrimitives,
  renderPrimitiveNode,
  UI_PRIMITIVE_FAMILIES,
  UI_PRIMITIVE_TYPES,
  type UiViewport,
} from './ui-primitives.js';
import type { WidgetSpec } from '../ui/declarative/spec.js';

const THREE_SIZES: readonly UiViewport[] = [
  { w: 28, h: 4 },
  { w: 48, h: 6 },
  { w: 72, h: 8 },
];

const PRIMITIVE_FIXTURES: readonly { name: string; spec: WidgetSpec; expectToken: string }[] = [
  { name: 'text', spec: { type: 'text', config: { value: 1384.25, fmt: 'num:2', tone: 'ok' } }, expectToken: '[ok] 1384.25' },
  { name: 'badge', spec: { type: 'badge', config: { value: 0.024, fmt: 'pct', tone: 'positive' } }, expectToken: '[++2.4%]' },
  { name: 'button', spec: { type: 'button', config: { label: 'Approve', key: 'y' } }, expectToken: '< [y] Approve >' },
  { name: 'input', spec: { type: 'input', config: { prompt: '› ', value: 'USDKRW' } }, expectToken: '› USDKRW_' },
  { name: 'gauge', spec: { type: 'gauge', config: { label: 'BUY', value: 0.75 } }, expectToken: '75%' },
  { name: 'sparkline', spec: { type: 'sparkline', config: { label: '5d', values: [1, 3, 2, 5, 4] } }, expectToken: '5d ▁▅▃█▆' },
  { name: 'bar', spec: { type: 'bar', config: { labels: ['Macro', 'Cycle'], values: [30, 15] } }, expectToken: 'Macro' },
  { name: 'list', spec: { type: 'list', config: { items: ['Overview', 'Orders'], selected: 1 } }, expectToken: '▸ Orders' },
  {
    name: 'table',
    spec: {
      type: 'table',
      config: {
        columns: ['Sym', 'Score'],
        rows: [{ Sym: '005930', Score: 82 }, { Sym: '097950', Score: 71 }],
        highlightRow: 0,
      },
    },
    expectToken: '005930',
  },
  {
    name: 'canvas',
    spec: {
      type: 'canvas',
      config: {
        nodes: [
          { id: 'fed', label: 'FED', state: 'lit' },
          { id: 'krw', label: 'KRW', state: 'propagating' },
        ],
        edges: [{ from: 'fed', to: 'krw' }],
      },
    },
    expectToken: '◉[FED] ─ ◎[KRW]',
  },
  { name: 'log', spec: { type: 'log', config: { lines: ['boot ok', 'tick 1'], flow: true } }, expectToken: '» tick 1' },
  { name: 'slot', spec: { type: 'slot', config: { name: 'footer' } }, expectToken: '<slot:footer>' },
  {
    name: 'box',
    spec: { type: 'box', chrome: { title: 'Quote' }, children: [{ type: 'text', config: { value: '1384.25' } }] },
    expectToken: '┌ Quote',
  },
  {
    name: 'row',
    spec: {
      type: 'row',
      config: { flex: [1, 1] },
      children: [
        { type: 'text', config: { value: 'LEFT' } },
        { type: 'text', config: { value: 'RIGHT' } },
      ],
    },
    expectToken: 'LEFT',
  },
  {
    name: 'column',
    spec: {
      type: 'column',
      children: [
        { type: 'text', config: { value: 'TOP' } },
        { type: 'text', config: { value: 'BOTTOM' } },
      ],
    },
    expectToken: 'BOTTOM',
  },
  {
    name: 'stack',
    spec: {
      type: 'stack',
      children: [
        { type: 'text', config: { value: 'BASE' } },
        { type: 'badge', config: { label: 'ALERT', tone: 'danger' } },
      ],
    },
    expectToken: '[!ALERT]',
  },
];

describe('ELS-UI-PRIMITIVES closed 12-family vocabulary', () => {
  test('declares 12 primitive families covering all 16 primitive node types', () => {
    expect(UI_PRIMITIVE_FAMILIES.length).toBe(12);
    expect(UI_PRIMITIVE_TYPES.length).toBe(16);
    expect(isKnownUiPrimitive('sparkline')).toBe(true);
    expect(isKnownUiPrimitive('unknown-custom-widget')).toBe(false);
  });

  test('renders every primitive deterministically at 3 viewport sizes with exact dimensions and literal expectations', () => {
    for (const fixture of PRIMITIVE_FIXTURES) {
      const lint = lintUiPrimitives(fixture.spec);
      expect(lint.ok).toBe(true);
      for (const vp of THREE_SIZES) {
        const rows = renderPrimitiveNode(fixture.spec, vp);
        expect(rows.length).toBe(vp.h);
        expect(rows.every((r) => r.length === vp.w)).toBe(true);
        expect(rows.join('\n')).toContain(fixture.expectToken);
      }
    }
  });

  test('rejects unknown primitive types and invalid configs fail-closed', () => {
    const unknown = lintUiPrimitives({ type: 'magic-3d-globe', config: {} });
    expect(unknown.ok).toBe(false);
    expect(unknown.issues[0]?.code).toBe('unknown-primitive');
    expect(() => renderPrimitiveNode({ type: 'magic-3d-globe', config: {} }, { w: 40, h: 4 })).toThrow();

    const badGauge = lintUiPrimitives({ type: 'gauge', config: { value: 2.5 } });
    expect(badGauge.ok).toBe(false);
    expect(badGauge.issues[0]?.code).toBe('invalid-value');
  });

  test('fills named slots with provided child specs', () => {
    const rows = renderPrimitiveNode(
      { type: 'slot', config: { name: 'footer' } },
      { w: 32, h: 2 },
      { footer: [{ type: 'text', config: { value: 'Updated 1s ago' } }] },
    );
    expect(rows[0]).toContain('Updated 1s ago');
  });
});
