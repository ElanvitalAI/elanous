/**
 * ELS terminal surface reader for SURFACE-ONE-READ-MODEL (ELS-UI-YAML §2, §3, §7).
 *
 * Reads the exact same canonical `SurfaceOneReadModel` as the PWA reader, selects
 * frame via `chooseFrame` (`tile | popup | tab`), and renders the 12 closed
 * primitive families to terminal rows without per-screen TypeScript.
 */
import { chooseFrame, WIDE_COLS, type ElementFrame } from './elements/element.js';
import {
  buildSurfaceOneReadModel,
  primitiveFamilyOf,
  UiTemplateLintError,
  type ElsUiPrimitiveFamily,
  type ElsUiPrimitiveTag,
  type ResolvedScreenArea,
  type SurfaceOneReadModel,
  type SurfaceReadFailure,
  type TemplateReadSource,
  type UiNodeSpec,
} from '../ui/surface-one-read-model.js';

export interface ElsSurfaceReadSuccess {
  readonly ok: true;
  readonly surface: 'els';
  readonly templateId: string;
  readonly templateHash: string;
  readonly frame: ElementFrame;
  readonly readModel: SurfaceOneReadModel;
  readonly primitiveFamiliesUsed: readonly ElsUiPrimitiveFamily[];
  readonly renderedAreas: readonly {
    readonly key: string;
    readonly use: string;
    readonly z: string;
    readonly visible: boolean;
    readonly rows: readonly string[];
  }[];
}

export type ElsSurfaceReadResult = ElsSurfaceReadSuccess | SurfaceReadFailure;

export interface ElsSurfaceReadOptions {
  readonly view?: { readonly cols: number; readonly rows: number };
}

function resolveValue(expr: unknown, snapshot: Readonly<Record<string, unknown>>): string {
  if (typeof expr === 'string') {
    if (Object.hasOwn(snapshot, expr)) return String(snapshot[expr]);
    return expr;
  }
  if (expr && typeof expr === 'object' && !Array.isArray(expr)) {
    const rec = expr as Record<string, unknown>;
    if (typeof rec.bind === 'string') {
      return Object.hasOwn(snapshot, rec.bind) ? String(snapshot[rec.bind]) : '—';
    }
  }
  return expr === undefined || expr === null ? '—' : String(expr);
}

function renderElsNode(node: UiNodeSpec, snapshot: Readonly<Record<string, unknown>>, rows: string[], depth: number): void {
  const pad = '  '.repeat(depth);
  const tag = node.type as ElsUiPrimitiveTag;
  switch (tag) {
    case 'box': {
      const title = node.chrome?.title !== undefined ? resolveValue(node.chrome.title, snapshot) : '';
      const right = node.chrome?.titleRight !== undefined ? ` [${resolveValue(node.chrome.titleRight, snapshot)}]` : '';
      rows.push(`${pad}┌─ ${title}${right}`);
      for (const child of node.children) renderElsNode(child, snapshot, rows, depth + 1);
      rows.push(`${pad}└─`);
      return;
    }
    case 'row':
    case 'column':
    case 'stack': {
      rows.push(`${pad}<${tag}>`);
      for (const child of node.children) renderElsNode(child, snapshot, rows, depth + 1);
      return;
    }
    case 'text': {
      const val = node.config.bind !== undefined ? resolveValue(node.config.bind, snapshot) : resolveValue(node.config.value ?? '', snapshot);
      rows.push(`${pad}${val}`);
      return;
    }
    case 'badge': {
      const val = node.config.bind !== undefined ? resolveValue(node.config.bind, snapshot) : resolveValue(node.config.value ?? '', snapshot);
      rows.push(`${pad}[${val}]`);
      return;
    }
    case 'sparkline':
    case 'bar': {
      const val = node.config.bind !== undefined ? resolveValue(node.config.bind, snapshot) : '—';
      rows.push(`${pad}${tag}:${val}`);
      return;
    }
    case 'gauge': {
      const val = node.config.bind !== undefined ? resolveValue(node.config.bind, snapshot) : '—';
      rows.push(`${pad}gauge:${val}`);
      return;
    }
    case 'table': {
      const cols = Array.isArray(node.config.columns) ? (node.config.columns as unknown[]).map(String).join(' | ') : '';
      const val = node.config.bind !== undefined ? resolveValue(node.config.bind, snapshot) : '—';
      rows.push(`${pad}table(${cols}): ${val}`);
      return;
    }
    case 'list': {
      const val = node.config.bind !== undefined ? resolveValue(node.config.bind, snapshot) : '—';
      rows.push(`${pad}list: ${val}`);
      return;
    }
    case 'button': {
      const label = resolveValue(node.config.label ?? 'Action', snapshot);
      const key = typeof node.config.key === 'string' ? `(${node.config.key})` : '';
      rows.push(`${pad}[btn:${label}${key}]`);
      return;
    }
    case 'input': {
      const placeholder = resolveValue(node.config.placeholder ?? '', snapshot);
      rows.push(`${pad}[input:${placeholder}]`);
      return;
    }
    case 'canvas': {
      const val = node.config.bind !== undefined ? resolveValue(node.config.bind, snapshot) : 'graph';
      rows.push(`${pad}canvas:${val}`);
      return;
    }
    case 'log': {
      const val = node.config.bind !== undefined ? resolveValue(node.config.bind, snapshot) : '—';
      rows.push(`${pad}log:${val}`);
      return;
    }
    case 'slot': {
      rows.push(`${pad}<slot:${resolveValue(node.config.value ?? 'default', snapshot)}>`);
      return;
    }
  }
}

function renderElsArea(area: ResolvedScreenArea, snapshot: Readonly<Record<string, unknown>>): readonly string[] {
  if (!area.visible) return [];
  const rows: string[] = [];
  for (const node of area.tree) {
    renderElsNode(node, snapshot, rows, 0);
  }
  return rows;
}

/**
 * Read a YAML UI template for the `els` terminal surface through SURFACE-ONE-READ-MODEL.
 * Never swallows read or lint failures: returns `{ ok: false, surface: 'els', code, ... }`.
 */
export function readElsSurfaceTemplate(
  source: TemplateReadSource,
  options: ElsSurfaceReadOptions = {},
): ElsSurfaceReadResult {
  try {
    const bundle = source.load();
    const readModel = buildSurfaceOneReadModel(bundle);
    const view = options.view ?? { cols: WIDE_COLS, rows: 48 };
    const frame = chooseFrame({ frames: ['tile', 'popup', 'tab'] }, view);
    const families = [...new Set(readModel.primitives.map(primitiveFamilyOf))].sort();
    const renderedAreas = readModel.areas.map(area => ({
      key: area.key,
      use: area.use,
      z: area.z,
      visible: area.visible,
      rows: renderElsArea(area, readModel.snapshot),
    }));
    return {
      ok: true,
      surface: 'els',
      templateId: readModel.templateId,
      templateHash: readModel.templateHash,
      frame,
      readModel,
      primitiveFamiliesUsed: families,
      renderedAreas,
    };
  } catch (error) {
    if (error instanceof UiTemplateLintError) {
      return {
        ok: false,
        surface: 'els',
        code: error.code,
        templateId: source.templateId,
        error: error.message,
        issues: error.issues,
      };
    }
    const message = error instanceof Error ? error.message : String(error);
    return {
      ok: false,
      surface: 'els',
      code: 'template-read-failed',
      templateId: source.templateId,
      error: message,
      issues: [{ code: 'template-read-failed', path: `els:${source.templateId}`, message }],
    };
  }
}
