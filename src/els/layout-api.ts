// ELS-LAYOUT-API (0.4.8 P1 · UX):
// Declarative YAML/JSON layout tree (arbitrary horizontal/vertical splits + custom ratios + resizable/movable overlays),
// exact terminal cell geometry computation, synthetic PTY frame snapshot renderer, and external MCP layout tool controller.
import { parse as parseYaml } from 'yaml';

export type SplitDirection = 'horizontal' | 'vertical';

export interface LayoutPaneNode {
  readonly kind: 'pane';
  readonly id: string;
  readonly paneId: string;
  readonly title?: string;
}

export interface LayoutSplitNode {
  readonly kind: 'split';
  readonly id: string;
  readonly direction: SplitDirection;
  readonly ratios: readonly number[];
  readonly children: readonly LayoutNode[];
}

export type LayoutNode = LayoutPaneNode | LayoutSplitNode;

export interface LayoutOverlaySpec {
  readonly id: string;
  readonly title: string;
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
  readonly visible: boolean;
  readonly zIndex?: number;
}

export interface DeclarativeElsLayout {
  readonly version: 1;
  readonly root: LayoutNode;
  readonly overlays: readonly LayoutOverlaySpec[];
}

export interface TerminalViewport {
  readonly cols: number;
  readonly rows: number;
}

export interface ComputedPaneRect {
  readonly id: string;
  readonly paneId: string;
  readonly title: string;
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
}

export interface ComputedOverlayRect {
  readonly id: string;
  readonly title: string;
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
  readonly zIndex: number;
}

export interface ComputedLayoutGeometry {
  readonly viewport: TerminalViewport;
  readonly panes: readonly ComputedPaneRect[];
  readonly overlays: readonly ComputedOverlayRect[];
}

export type ElsLayoutMcpToolName =
  | 'els.layout.get'
  | 'els.layout.apply'
  | 'els.layout.resizeSplit'
  | 'els.layout.moveResizeOverlay'
  | 'els.layout.snapshot';

function normalizeRatios(ratios: readonly number[]): number[] {
  if (ratios.length === 0 || ratios.some((r) => !Number.isFinite(r) || r <= 0)) {
    throw new Error('layout split ratios must be positive finite numbers');
  }
  const sum = ratios.reduce((a, b) => a + b, 0);
  return ratios.map((r) => r / sum);
}

function validateNode(raw: unknown, seenIds: Set<string>): LayoutNode {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    throw new Error('layout node must be an object');
  }
  const n = raw as Record<string, unknown>;
  const id = typeof n.id === 'string' ? n.id.trim() : '';
  if (!id) throw new Error('layout node missing id');
  if (seenIds.has(id)) throw new Error(`duplicate layout node id '${id}'`);
  seenIds.add(id);

  if (n.kind === 'pane') {
    const paneId = typeof n.paneId === 'string' ? n.paneId.trim() : '';
    if (!paneId) throw new Error(`pane node '${id}' missing paneId`);
    return {
      kind: 'pane',
      id,
      paneId,
      ...(typeof n.title === 'string' && n.title.trim() ? { title: n.title.trim() } : {}),
    };
  }

  if (n.kind === 'split') {
    if (n.direction !== 'horizontal' && n.direction !== 'vertical') {
      throw new Error(`split node '${id}' direction must be horizontal or vertical`);
    }
    if (!Array.isArray(n.children) || n.children.length < 2) {
      throw new Error(`split node '${id}' requires at least 2 children`);
    }
    const rawRatios = Array.isArray(n.ratios)
      ? n.ratios.map(Number)
      : n.children.map(() => 1);
    if (rawRatios.length !== n.children.length) {
      throw new Error(`split node '${id}' ratios length must match children length`);
    }
    const ratios = normalizeRatios(rawRatios);
    const children = n.children.map((child) => validateNode(child, seenIds));
    return { kind: 'split', id, direction: n.direction, ratios, children };
  }

  throw new Error(`unsupported layout node kind '${String(n.kind)}'`);
}

function validateOverlay(raw: unknown, seenOverlayIds: Set<string>): LayoutOverlaySpec {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    throw new Error('overlay spec must be an object');
  }
  const o = raw as Record<string, unknown>;
  const id = typeof o.id === 'string' ? o.id.trim() : '';
  if (!id) throw new Error('overlay missing id');
  if (seenOverlayIds.has(id)) throw new Error(`duplicate overlay id '${id}'`);
  seenOverlayIds.add(id);
  const title = typeof o.title === 'string' && o.title.trim() ? o.title.trim() : id;
  const x = Math.trunc(Number(o.x ?? 0));
  const y = Math.trunc(Number(o.y ?? 0));
  const width = Math.trunc(Number(o.width ?? 0));
  const height = Math.trunc(Number(o.height ?? 0));
  if (!Number.isFinite(width) || width <= 0 || !Number.isFinite(height) || height <= 0) {
    throw new Error(`overlay '${id}' requires positive width and height`);
  }
  const zIndex = o.zIndex === undefined ? 1 : Math.trunc(Number(o.zIndex));
  return {
    id,
    title,
    x,
    y,
    width,
    height,
    visible: o.visible !== false,
    zIndex: Number.isFinite(zIndex) ? zIndex : 1,
  };
}

/** Parse and validate a declarative els layout from YAML text, JSON text, or an object. */
export function parseDeclarativeLayout(input: string | DeclarativeElsLayout): DeclarativeElsLayout {
  const raw = (typeof input === 'string' ? parseYaml(input) : input) as Record<string, unknown>;
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    throw new Error('declarative layout must be an object');
  }
  const seenNodes = new Set<string>();
  const root = validateNode(raw.root, seenNodes);
  const seenOverlays = new Set<string>();
  const overlaysRaw = Array.isArray(raw.overlays) ? raw.overlays : [];
  const overlays = overlaysRaw.map((o) => validateOverlay(o, seenOverlays));
  return { version: 1, root, overlays };
}

/** Integer spans for `ratios` over `total` cells (each ≥ 1, the last takes the rest) — shared with the in-tab split (pane-split.ts). */
export function allocateSpans(total: number, ratios: readonly number[]): number[] {
  const spans: number[] = [];
  let used = 0;
  for (let i = 0; i < ratios.length; i += 1) {
    if (i === ratios.length - 1) {
      spans.push(Math.max(1, total - used));
    } else {
      const remainingMin = ratios.length - 1 - i;
      const ideal = Math.max(1, Math.round(total * ratios[i]!));
      const clamped = Math.min(ideal, Math.max(1, total - used - remainingMin));
      spans.push(clamped);
      used += clamped;
    }
  }
  return spans;
}

/** Compute exact integer terminal cell coordinates for every pane and visible overlay. */
export function computeLayoutGeometry(
  layout: DeclarativeElsLayout,
  viewport: TerminalViewport,
): ComputedLayoutGeometry {
  const cols = Math.max(4, Math.trunc(viewport.cols));
  const rows = Math.max(4, Math.trunc(viewport.rows));
  const panes: ComputedPaneRect[] = [];

  const visit = (node: LayoutNode, x: number, y: number, w: number, h: number): void => {
    if (node.kind === 'pane') {
      panes.push({
        id: node.id,
        paneId: node.paneId,
        title: node.title ?? node.paneId,
        x,
        y,
        width: w,
        height: h,
      });
      return;
    }
    const ratios = normalizeRatios(node.ratios);
    if (node.direction === 'horizontal') {
      const widths = allocateSpans(w, ratios);
      let cx = x;
      for (let i = 0; i < node.children.length; i += 1) {
        const cw = widths[i]!;
        visit(node.children[i]!, cx, y, cw, h);
        cx += cw;
      }
    } else {
      const heights = allocateSpans(h, ratios);
      let cy = y;
      for (let i = 0; i < node.children.length; i += 1) {
        const ch = heights[i]!;
        visit(node.children[i]!, x, cy, w, ch);
        cy += ch;
      }
    }
  };

  visit(layout.root, 0, 0, cols, rows);

  const overlays: ComputedOverlayRect[] = layout.overlays
    .filter((o) => o.visible)
    .map((o) => {
      const width = Math.min(cols, Math.max(4, o.width));
      const height = Math.min(rows, Math.max(3, o.height));
      const x = Math.min(Math.max(0, o.x), Math.max(0, cols - width));
      const y = Math.min(Math.max(0, o.y), Math.max(0, rows - height));
      return {
        id: o.id,
        title: o.title,
        x,
        y,
        width,
        height,
        zIndex: o.zIndex ?? 1,
      };
    })
    .sort((a, b) => a.zIndex - b.zIndex || a.id.localeCompare(b.id));

  return { viewport: { cols, rows }, panes, overlays };
}

function drawBox(
  grid: string[][],
  box: { readonly x: number; readonly y: number; readonly width: number; readonly height: number; readonly label: string; readonly bodyLines?: readonly string[]; readonly overlay?: boolean },
): void {
  const rows = grid.length;
  const cols = grid[0]?.length ?? 0;
  const x0 = box.x;
  const y0 = box.y;
  const x1 = Math.min(cols - 1, box.x + box.width - 1);
  const y1 = Math.min(rows - 1, box.y + box.height - 1);
  if (x1 <= x0 || y1 <= y0) return;

  const h = box.overlay ? '=' : '-';
  const v = box.overlay ? '#' : '|';
  const c = '+';

  for (let y = y0; y <= y1; y += 1) {
    for (let x = x0; x <= x1; x += 1) {
      if ((y === y0 || y === y1) && (x === x0 || x === x1)) grid[y]![x] = c;
      else if (y === y0 || y === y1) grid[y]![x] = h;
      else if (x === x0 || x === x1) grid[y]![x] = v;
      else grid[y]![x] = ' ';
    }
  }

  const header = ` ${box.label} (${box.width}x${box.height}) `;
  for (let i = 0; i < header.length && x0 + 1 + i < x1; i += 1) {
    grid[y0]![x0 + 1 + i] = header[i]!;
  }

  const lines = box.bodyLines ?? [];
  for (let rowIdx = 0; rowIdx < lines.length && y0 + 1 + rowIdx < y1; rowIdx += 1) {
    const line = lines[rowIdx]!;
    for (let i = 0; i < line.length && x0 + 2 + i < x1; i += 1) {
      grid[y0 + 1 + rowIdx]![x0 + 2 + i] = line[i]!;
    }
  }
}

/** Render a deterministic `rows x cols` synthetic PTY snapshot of the layout tree + floating overlays. */
export function renderLayoutSnapshot(
  layout: DeclarativeElsLayout,
  viewport: TerminalViewport,
  paneBodyById: Readonly<Record<string, readonly string[]>> = {},
): { readonly geometry: ComputedLayoutGeometry; readonly lines: readonly string[]; readonly text: string } {
  const geometry = computeLayoutGeometry(layout, viewport);
  const grid: string[][] = Array.from({ length: geometry.viewport.rows }, () =>
    Array.from({ length: geometry.viewport.cols }, () => ' '),
  );

  for (const pane of geometry.panes) {
    drawBox(grid, {
      x: pane.x,
      y: pane.y,
      width: pane.width,
      height: pane.height,
      label: pane.title,
      bodyLines: paneBodyById[pane.paneId] ?? paneBodyById[pane.id],
    });
  }
  for (const ov of geometry.overlays) {
    drawBox(grid, {
      x: ov.x,
      y: ov.y,
      width: ov.width,
      height: ov.height,
      label: `OVERLAY:${ov.title}`,
      bodyLines: [`pos=${ov.x},${ov.y} size=${ov.width}x${ov.height}`],
      overlay: true,
    });
  }

  const lines = grid.map((r) => r.join(''));
  return { geometry, lines, text: lines.join('\n') };
}

function updateSplitRatios(node: LayoutNode, splitId: string, ratios: readonly number[]): { readonly node: LayoutNode; readonly found: boolean } {
  if (node.kind === 'pane') return { node, found: false };
  if (node.id === splitId) {
    if (ratios.length !== node.children.length) {
      throw new Error(`split '${splitId}' expects ${node.children.length} ratios, got ${ratios.length}`);
    }
    return {
      node: { ...node, ratios: normalizeRatios(ratios) },
      found: true,
    };
  }
  let found = false;
  const children = node.children.map((child) => {
    const res = updateSplitRatios(child, splitId, ratios);
    if (res.found) found = true;
    return res.node;
  });
  return { node: { ...node, children }, found };
}

/** External MCP layout controller exposing declarative layout inspection, apply, split resize, overlay move/resize, and PTY snapshot. */
export function createElsLayoutMcpController(initial: DeclarativeElsLayout, viewport: TerminalViewport) {
  let layout = parseDeclarativeLayout(initial);
  let currentViewport: TerminalViewport = { cols: viewport.cols, rows: viewport.rows };

  const callTool = (tool: ElsLayoutMcpToolName, args: Record<string, unknown> = {}): Record<string, unknown> => {
    switch (tool) {
      case 'els.layout.get':
        return { ok: true, layout, geometry: computeLayoutGeometry(layout, currentViewport) };

      case 'els.layout.apply': {
        const spec = args.layout as string | DeclarativeElsLayout;
        layout = parseDeclarativeLayout(spec);
        if (typeof args.cols === 'number' && typeof args.rows === 'number') {
          currentViewport = { cols: Math.trunc(args.cols), rows: Math.trunc(args.rows) };
        }
        return { ok: true, layout, geometry: computeLayoutGeometry(layout, currentViewport) };
      }

      case 'els.layout.resizeSplit': {
        const splitId = String(args.splitId ?? '').trim();
        const ratios = Array.isArray(args.ratios) ? args.ratios.map(Number) : [];
        const updated = updateSplitRatios(layout.root, splitId, ratios);
        if (!updated.found) {
          return { ok: false, error: `split '${splitId}' not found` };
        }
        layout = { ...layout, root: updated.node };
        return { ok: true, layout, geometry: computeLayoutGeometry(layout, currentViewport) };
      }

      case 'els.layout.moveResizeOverlay': {
        const overlayId = String(args.overlayId ?? '').trim();
        const idx = layout.overlays.findIndex((o) => o.id === overlayId);
        if (idx < 0) return { ok: false, error: `overlay '${overlayId}' not found` };
        const prev = layout.overlays[idx]!;
        const next: LayoutOverlaySpec = {
          ...prev,
          x: typeof args.x === 'number' ? Math.trunc(args.x) : prev.x + Math.trunc(Number(args.dx ?? 0)),
          y: typeof args.y === 'number' ? Math.trunc(args.y) : prev.y + Math.trunc(Number(args.dy ?? 0)),
          width: typeof args.width === 'number' ? Math.trunc(args.width) : prev.width,
          height: typeof args.height === 'number' ? Math.trunc(args.height) : prev.height,
          visible: typeof args.visible === 'boolean' ? args.visible : prev.visible,
        };
        if (next.width <= 0 || next.height <= 0) {
          return { ok: false, error: 'overlay width and height must be positive' };
        }
        const overlays = layout.overlays.map((o, i) => (i === idx ? next : o));
        layout = { ...layout, overlays };
        return { ok: true, layout, geometry: computeLayoutGeometry(layout, currentViewport) };
      }

      case 'els.layout.snapshot': {
        const body = (args.paneBodyById && typeof args.paneBodyById === 'object'
          ? (args.paneBodyById as Record<string, readonly string[]>)
          : {}) as Record<string, readonly string[]>;
        const snap = renderLayoutSnapshot(layout, currentViewport, body);
        return { ok: true, ...snap };
      }
    }
  };

  return { callTool, getLayout: () => layout, getViewport: () => currentViewport };
}
