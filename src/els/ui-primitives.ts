// ELS-UI-PRIMITIVES (0.4.8 P1 · OP · 내부 문서 `ELS-UI-YAML` §3 & §9):
// Closed 12-family primitive vocabulary (text · box/row/column/stack · table · list ·
// sparkline/bar · gauge · badge · button · input · canvas · log · slot), schema linter
// (`lintUiPrimitives`), and pure terminal renderers (`renderPrimitiveNode`) for els.
import type { WidgetSpec } from '../ui/declarative/spec.js';
import { readChart, type ChartRead } from '../ui/chart-spec.js';
import { renderChartRows } from './chart-render.js';

export const UI_PRIMITIVE_FAMILIES = [
  'text',
  'layout',
  'table',
  'list',
  'sparkline-bar',
  'gauge',
  'badge',
  'button',
  'input',
  'canvas',
  'log',
  'slot',
] as const;

export const UI_PRIMITIVE_TYPES = [
  'text',
  'box',
  'row',
  'column',
  'stack',
  'table',
  'list',
  'sparkline',
  'bar',
  'chart',
  'gauge',
  'badge',
  'button',
  'input',
  'canvas',
  'log',
  'slot',
] as const;

export type UiPrimitiveType = (typeof UI_PRIMITIVE_TYPES)[number];
const PRIMITIVE_SET: ReadonlySet<string> = new Set(UI_PRIMITIVE_TYPES);

export interface UiViewport {
  readonly w: number;
  readonly h: number;
}

export interface UiLintIssue {
  readonly path: string;
  readonly code: 'unknown-primitive' | 'invalid-config' | 'invalid-value';
  readonly message: string;
}

export interface UiLintResult {
  readonly ok: boolean;
  readonly issues: readonly UiLintIssue[];
}

export function isKnownUiPrimitive(type: string): type is UiPrimitiveType {
  return PRIMITIVE_SET.has(type);
}

export function lintUiPrimitives(
  input: WidgetSpec | readonly WidgetSpec[],
  slots?: Readonly<Record<string, readonly WidgetSpec[]>>,
): UiLintResult {
  const nodes = Array.isArray(input) ? input : [input];
  const issues: UiLintIssue[] = [];

  const visit = (node: WidgetSpec, path: string): void => {
    if (!node || typeof node.type !== 'string' || !isKnownUiPrimitive(node.type)) {
      issues.push({
        path,
        code: 'unknown-primitive',
        message: `unknown primitive type "${String(node?.type ?? '')}" — allowed: ${UI_PRIMITIVE_TYPES.join(', ')}`,
      });
      return;
    }
    const cfg = node.config ?? {};
    if (node.type === 'gauge') {
      const v = cfg.value;
      if (typeof v !== 'number' || !Number.isFinite(v) || v < 0 || v > 1) {
        issues.push({ path: `${path}.config.value`, code: 'invalid-value', message: 'gauge.value must be a number in [0, 1]' });
      }
    } else if (node.type === 'button') {
      if (typeof cfg.label !== 'string' || cfg.label.trim().length === 0) {
        issues.push({ path: `${path}.config.label`, code: 'invalid-config', message: 'button.label must be a non-empty string' });
      }
    } else if (node.type === 'badge') {
      if (cfg.text === undefined && cfg.label === undefined && cfg.value === undefined) {
        issues.push({ path: `${path}.config`, code: 'invalid-config', message: 'badge requires text, label, or value' });
      }
    } else if (node.type === 'table') {
      if (!Array.isArray(cfg.columns) || cfg.columns.length === 0) {
        issues.push({ path: `${path}.config.columns`, code: 'invalid-config', message: 'table.columns must be a non-empty array' });
      }
    } else if (node.type === 'sparkline' || node.type === 'bar') {
      if (!Array.isArray(cfg.values)) {
        issues.push({ path: `${path}.config.values`, code: 'invalid-config', message: `${node.type}.values must be a number array` });
      }
    } else if (node.type === 'chart') {
      const read = chartOfConfig(cfg);
      if (!read.ok) issues.push({ path: `${path}.config`, code: 'invalid-config', message: `chart: ${read.reason}` });
    } else if (node.type === 'canvas') {
      if (!Array.isArray(cfg.nodes)) {
        issues.push({ path: `${path}.config.nodes`, code: 'invalid-config', message: 'canvas.nodes must be an array' });
      }
    } else if (node.type === 'slot') {
      const slotName = typeof cfg.name === 'string' ? cfg.name : '';
      if (!slotName) {
        issues.push({ path: `${path}.config.name`, code: 'invalid-config', message: 'slot.name must be a non-empty string' });
      } else if (slots?.[slotName]) {
        slots[slotName]!.forEach((child, idx) => visit(child, `${path}.slot[${slotName}][${idx}]`));
      }
    }

    if (node.children?.length) {
      node.children.forEach((child, idx) => visit(child, `${path}.children[${idx}]`));
    }
  };

  nodes.forEach((node, idx) => visit(node, `root[${idx}]`));
  return { ok: issues.length === 0, issues };
}

// ELAN-SIM-ELS-SURFACE: widths are terminal CELLS (Hangul · CJK · emoji = 2), not UTF-16 units — a Korean label used to overflow
// its box by one cell per syllable. Grapheme-safe cut, then pad to exactly `width` cells.
const GRAPHEMES = new Intl.Segmenter(undefined, { granularity: 'grapheme' });
export function cellWidth(text: string): number {
  return Bun.stringWidth(text);
}

function fitPlain(text: string, width: number): string {
  if (width <= 0) return '';
  const total = cellWidth(text);
  if (total === width) return text;
  if (total < width) return text + ' '.repeat(width - total);
  const room = width === 1 ? 1 : width - 1;
  let out = '';
  let used = 0;
  for (const { segment } of GRAPHEMES.segment(text)) {
    const cells = cellWidth(segment);
    if (used + cells > room) break;
    out += segment;
    used += cells;
  }
  if (width === 1) return out + ' '.repeat(Math.max(0, 1 - used));
  return `${out}…${' '.repeat(Math.max(0, width - 1 - used))}`;
}

function normalizeRows(rows: readonly string[], w: number, h: number): string[] {
  const out: string[] = [];
  for (let i = 0; i < h; i += 1) {
    out.push(fitPlain(rows[i] ?? '', w));
  }
  return out;
}

function formatTextValue(raw: unknown, fmt?: string): string {
  if (raw === undefined || raw === null) return '—';
  if (typeof raw === 'number' && Number.isFinite(raw)) {
    if (fmt?.startsWith('num:')) {
      const digits = Number.parseInt(fmt.slice(4), 10);
      return Number.isFinite(digits) ? raw.toFixed(Math.max(0, digits)) : String(raw);
    }
    if (fmt === 'pct') {
      const sign = raw > 0 ? '+' : '';
      return `${sign}${(raw * 100).toFixed(1)}%`;
    }
  }
  return String(raw);
}

const SPARK_CHARS = ['▁', '▂', '▃', '▄', '▅', '▆', '▇', '█'] as const;

function renderSparklineString(values: readonly number[], width: number): string {
  if (values.length === 0 || width <= 0) return '';
  const slice = values.slice(-width);
  const min = Math.min(...slice);
  const max = Math.max(...slice);
  const span = max - min;
  return slice
    .map((v) => {
      const ratio = span === 0 ? 0.5 : (v - min) / span;
      const idx = Math.min(SPARK_CHARS.length - 1, Math.max(0, Math.round(ratio * (SPARK_CHARS.length - 1))));
      return SPARK_CHARS[idx]!;
    })
    .join('');
}

function splitSizes(total: number, count: number, flex?: readonly number[]): number[] {
  if (count <= 0) return [];
  const weights = Array.from({ length: count }, (_, i) => {
    const f = flex?.[i];
    return typeof f === 'number' && Number.isFinite(f) && f > 0 ? f : 1;
  });
  const sum = weights.reduce((a, b) => a + b, 0);
  const sizes: number[] = [];
  let assigned = 0;
  for (let i = 0; i < count; i += 1) {
    const sz = i === count - 1 ? Math.max(0, total - assigned) : Math.floor((total * weights[i]!) / sum);
    sizes.push(sz);
    assigned += sz;
  }
  return sizes;
}

/** The `config` of a `chart` node as chart@1: `bind` and `when` are the screen's own words, and data that has not
 *  arrived yet (a bound node without values, or an empty list) is an empty chart, not a wrong one. */
function chartOfConfig(config: Readonly<Record<string, unknown>>): ChartRead {
  const { bind, when: _when, ...own } = config;
  const rest: Record<string, unknown> = { ...own };
  if (typeof bind === 'string' && rest.values === undefined && rest.series === undefined) rest.values = [];
  if (Array.isArray(rest.values) && rest.values.length === 0) delete rest.x;
  return readChart(rest);
}

/** Render one primitive WidgetSpec node into an exact `size.h × size.w` plain text matrix. */
export function renderPrimitiveNode(
  node: WidgetSpec,
  size: UiViewport,
  slots?: Readonly<Record<string, readonly WidgetSpec[]>>,
): string[] {
  const w = Math.max(1, Math.floor(size.w));
  const h = Math.max(1, Math.floor(size.h));
  const cfg = node.config ?? {};

  if (!isKnownUiPrimitive(node.type)) {
    throw new Error(`unknown primitive type "${node.type}"`);
  }

  switch (node.type) {
    case 'text': {
      const text = formatTextValue(cfg.value ?? cfg.text ?? cfg.message, typeof cfg.fmt === 'string' ? cfg.fmt : undefined);
      const tone = typeof cfg.tone === 'string' && cfg.tone ? `[${cfg.tone}] ` : '';
      return normalizeRows(`${tone}${text}`.split('\n'), w, h);
    }

    case 'badge': {
      const raw = cfg.text ?? cfg.label ?? cfg.value ?? '';
      const text = formatTextValue(raw, typeof cfg.fmt === 'string' ? cfg.fmt : undefined);
      const tone = typeof cfg.tone === 'string' ? cfg.tone : '';
      const prefix = tone === 'positive' || tone === 'ok' ? '+' : tone === 'danger' || tone === 'error' ? '!' : '';
      return normalizeRows([`[${prefix}${text}]`], w, h);
    }

    case 'button': {
      const label = String(cfg.label ?? 'Action');
      const key = typeof cfg.key === 'string' && cfg.key ? `[${cfg.key}] ` : '';
      return normalizeRows([`< ${key}${label} >`], w, h);
    }

    case 'input': {
      const value = typeof cfg.value === 'string' && cfg.value.length > 0
        ? cfg.value
        : typeof cfg.placeholder === 'string'
          ? cfg.placeholder
          : '';
      const prompt = typeof cfg.prompt === 'string' ? cfg.prompt : '› ';
      return normalizeRows([`${prompt}${value}_`], w, h);
    }

    case 'gauge': {
      const rawVal = typeof cfg.value === 'number' && Number.isFinite(cfg.value) ? cfg.value : 0;
      const clamped = Math.max(0, Math.min(1, rawVal));
      const pct = `${Math.round(clamped * 100)}%`;
      const label = typeof cfg.label === 'string' && cfg.label ? `${cfg.label} ` : '';
      const barW = Math.max(4, w - label.length - pct.length - 3);
      const filled = Math.round(clamped * barW);
      const bar = `${'█'.repeat(filled)}${'░'.repeat(Math.max(0, barW - filled))}`;
      return normalizeRows([`${label}[${bar}] ${pct}`], w, h);
    }

    case 'sparkline': {
      const values = Array.isArray(cfg.values)
        ? cfg.values.filter((v): v is number => typeof v === 'number' && Number.isFinite(v))
        : [];
      const label = typeof cfg.label === 'string' && cfg.label ? `${cfg.label} ` : '';
      const chart = renderSparklineString(values, Math.max(1, w - label.length));
      return normalizeRows([`${label}${chart}`], w, h);
    }

    case 'bar': {
      const values = Array.isArray(cfg.values)
        ? cfg.values.filter((v): v is number => typeof v === 'number' && Number.isFinite(v))
        : [];
      const labels = Array.isArray(cfg.labels) ? cfg.labels.map(String) : [];
      const maxVal = values.length > 0 ? Math.max(...values, 1) : 1;
      const rows = values.slice(0, h).map((v, i) => {
        const name = (labels[i] ?? `#${i + 1}`).slice(0, 8).padEnd(8);
        const barW = Math.max(2, w - 15);
        const fill = Math.max(0, Math.round((v / maxVal) * barW));
        return `${name} ${'▓'.repeat(fill)} ${v}`;
      });
      return normalizeRows(rows, w, h);
    }

    case 'chart': {
      const read = chartOfConfig(cfg);
      return normalizeRows(read.ok ? renderChartRows(read.chart, { w, h }) : [`chart: ${read.reason}`], w, h);
    }

    case 'list': {
      const items = Array.isArray(cfg.items) ? cfg.items.map(String) : [];
      const selected = typeof cfg.selected === 'number' ? cfg.selected : 0;
      const rows = items.slice(0, h).map((item, i) => `${i === selected ? '▸' : ' '} ${item}`);
      return normalizeRows(rows, w, h);
    }

    case 'table': {
      const columns = Array.isArray(cfg.columns) ? cfg.columns.map(String) : [];
      const rowsData = Array.isArray(cfg.rows) ? (cfg.rows as Array<Record<string, unknown> | unknown[]>) : [];
      const gutterW = 2;
      const colW = columns.length > 0 ? Math.max(4, Math.floor((Math.max(4, w - gutterW) - (columns.length - 1)) / columns.length)) : w;
      const formatRow = (cells: readonly string[], prefix: string): string =>
        `${prefix}${cells.map((c) => fitPlain(c, colW)).join(' ')}`;
      const out: string[] = [formatRow(columns, '  '), '─'.repeat(w)];
      const highlight = typeof cfg.highlightRow === 'number' ? cfg.highlightRow : -1;
      rowsData.slice(0, Math.max(0, h - 2)).forEach((r, idx) => {
        const cells = Array.isArray(r)
          ? columns.map((_, ci) => String(r[ci] ?? ''))
          : columns.map((col) => String((r as Record<string, unknown>)[col] ?? ''));
        out.push(formatRow(cells, idx === highlight ? '> ' : '  '));
      });
      return normalizeRows(out, w, h);
    }

    case 'log': {
      const lines = Array.isArray(cfg.lines) ? cfg.lines.map(String) : [];
      const tail = lines.slice(-h);
      const ribbon = node.motion?.preset === 'slide-up' || cfg.flow === true;
      const formatted = tail.map((line, idx) => (ribbon && idx === tail.length - 1 ? `» ${line}` : line));
      return normalizeRows(formatted, w, h);
    }

    case 'canvas': {
      const nodes = Array.isArray(cfg.nodes)
        ? (cfg.nodes as Array<{ id?: string; label?: string; state?: string }>)
        : [];
      const edges = Array.isArray(cfg.edges)
        ? (cfg.edges as Array<{ from?: string; to?: string }>)
        : [];
      const stateIcon = (st?: string): string => (st === 'lit' ? '◉' : st === 'propagating' ? '◎' : '○');
      const nodeLine = nodes.map((n) => `${stateIcon(n.state)}[${n.label ?? n.id ?? '?'}]`).join(' ─ ');
      const edgeLines = edges.slice(0, Math.max(0, h - 1)).map((e) => `  ${e.from ?? '?'} ──▶ ${e.to ?? '?'}`);
      return normalizeRows([nodeLine, ...edgeLines], w, h);
    }

    case 'slot': {
      const slotName = typeof cfg.name === 'string' ? cfg.name : '';
      const filled = slots?.[slotName];
      if (!filled || filled.length === 0) return normalizeRows([`<slot:${slotName}>`], w, h);
      return renderPrimitiveNode({ type: 'column', children: filled }, { w, h }, slots);
    }

    case 'box': {
      const title = node.chrome?.title ?? (typeof cfg.title === 'string' ? cfg.title : '');
      if (w < 3 || h < 3) {
        const inner = node.children?.[0] ? renderPrimitiveNode(node.children[0], { w, h }, slots) : [title];
        return normalizeRows(inner, w, h);
      }
      const innerW = w - 2;
      const innerH = h - 2;
      const topTitle = title ? ` ${title} ` : '';
      const top = `┌${fitPlain(topTitle, Math.min(innerW, cellWidth(topTitle)))}${'─'.repeat(Math.max(0, innerW - cellWidth(topTitle)))}┐`;
      const bottom = `└${'─'.repeat(innerW)}┘`;
      const children = node.children ?? [];
      const body = children.length === 0
        ? normalizeRows([], innerW, innerH)
        : children.length === 1
          ? renderPrimitiveNode(children[0]!, { w: innerW, h: innerH }, slots)
          : renderPrimitiveNode({ type: 'column', children }, { w: innerW, h: innerH }, slots);
      return normalizeRows([top, ...body.map((row) => `│${fitPlain(row, innerW)}│`), bottom], w, h);
    }

    case 'row': {
      const children = node.children ?? [];
      if (children.length === 0) return normalizeRows([], w, h);
      const flex = Array.isArray(cfg.flex) ? (cfg.flex as number[]) : undefined;
      const widths = splitSizes(w, children.length, flex);
      const blocks = children.map((child, i) => renderPrimitiveNode(child, { w: Math.max(1, widths[i]!), h }, slots));
      const combined: string[] = [];
      for (let r = 0; r < h; r += 1) {
        combined.push(blocks.map((b) => b[r] ?? '').join(''));
      }
      return normalizeRows(combined, w, h);
    }

    case 'column': {
      const children = node.children ?? [];
      if (children.length === 0) return normalizeRows([], w, h);
      const flex = Array.isArray(cfg.flex) ? (cfg.flex as number[]) : undefined;
      const heights = splitSizes(h, children.length, flex);
      const out: string[] = [];
      children.forEach((child, i) => {
        const ch = heights[i]!;
        if (ch > 0) out.push(...renderPrimitiveNode(child, { w, h: ch }, slots));
      });
      return normalizeRows(out, w, h);
    }

    case 'stack': {
      const children = node.children ?? [];
      if (children.length === 0) return normalizeRows([], w, h);
      let canvas = normalizeRows([], w, h);
      for (const child of children) {
        const layer = renderPrimitiveNode(child, { w, h }, slots);
        canvas = canvas.map((baseRow, r) => {
          const topRow = layer[r] ?? '';
          return topRow.trim().length > 0 ? topRow : baseRow;
        });
      }
      return normalizeRows(canvas, w, h);
    }
  }
}
