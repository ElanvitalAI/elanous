/**
 * PWA web surface reader for SURFACE-ONE-READ-MODEL (ELS-UI-YAML §3, §7).
 *
 * Reads the EXACT same canonical `SurfaceOneReadModel` as `els` (`src/els/ui-template-reader.ts`)
 * and lowers the 12 closed primitive families into deterministic HTML/SVG view descriptors
 * without requiring per-screen TypeScript or a PWA rebuild when YAML templates change.
 */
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
} from '../../../../src/ui/surface-one-read-model';

export type PwaRenderElementTag =
  | 'section'
  | 'div'
  | 'span'
  | 'table'
  | 'ul'
  | 'svg'
  | 'button'
  | 'input'
  | 'pre'
  | 'slot';

export interface PwaRenderedNode {
  readonly primitive: ElsUiPrimitiveTag;
  readonly family: ElsUiPrimitiveFamily;
  readonly htmlTag: PwaRenderElementTag;
  readonly svg: boolean;
  readonly text?: string;
  readonly attrs: Readonly<Record<string, string>>;
  readonly children: readonly PwaRenderedNode[];
}

export interface PwaRenderedArea {
  readonly key: string;
  readonly use: string;
  readonly z: string;
  readonly visible: boolean;
  readonly gridColumn?: string;
  readonly gridRow?: string;
  readonly nodes: readonly PwaRenderedNode[];
}

export interface PwaSurfaceReadSuccess {
  readonly ok: true;
  readonly surface: 'pwa';
  readonly templateId: string;
  readonly templateHash: string;
  readonly readModel: SurfaceOneReadModel;
  readonly primitiveFamiliesUsed: readonly ElsUiPrimitiveFamily[];
  readonly gridTemplateColumns: string;
  readonly gridTemplateRows: string;
  readonly renderedAreas: readonly PwaRenderedArea[];
}

export type PwaSurfaceReadResult = PwaSurfaceReadSuccess | SurfaceReadFailure;

function resolveDisplay(expr: unknown, snapshot: Readonly<Record<string, unknown>>): string {
  if (typeof expr === 'string') {
    return Object.hasOwn(snapshot, expr) ? String(snapshot[expr]) : expr;
  }
  if (expr && typeof expr === 'object' && !Array.isArray(expr)) {
    const rec = expr as Record<string, unknown>;
    if (typeof rec.bind === 'string') {
      return Object.hasOwn(snapshot, rec.bind) ? String(snapshot[rec.bind]) : '—';
    }
  }
  return expr === undefined || expr === null ? '—' : String(expr);
}

function lowerNodeToPwa(node: UiNodeSpec, snapshot: Readonly<Record<string, unknown>>): PwaRenderedNode {
  const primitive = node.type as ElsUiPrimitiveTag;
  const family = primitiveFamilyOf(primitive);
  const children = node.children.map(child => lowerNodeToPwa(child, snapshot));

  switch (primitive) {
    case 'box': {
      const attrs: Record<string, string> = { 'data-primitive': 'box' };
      if (node.chrome?.family) attrs['data-chrome-family'] = String(node.chrome.family);
      if (node.chrome?.title !== undefined) attrs['data-title'] = resolveDisplay(node.chrome.title, snapshot);
      if (node.chrome?.titleRight !== undefined) attrs['data-title-right'] = resolveDisplay(node.chrome.titleRight, snapshot);
      return { primitive, family, htmlTag: 'section', svg: false, attrs, children };
    }
    case 'row':
    case 'column':
    case 'stack':
      return {
        primitive,
        family,
        htmlTag: 'div',
        svg: false,
        attrs: { 'data-primitive': primitive, 'data-layout': primitive },
        children,
      };
    case 'text':
      return {
        primitive,
        family,
        htmlTag: 'span',
        svg: false,
        text: node.config.bind !== undefined ? resolveDisplay(node.config.bind, snapshot) : resolveDisplay(node.config.value ?? '', snapshot),
        attrs: { 'data-primitive': 'text' },
        children: [],
      };
    case 'badge':
      return {
        primitive,
        family,
        htmlTag: 'span',
        svg: false,
        text: node.config.bind !== undefined ? resolveDisplay(node.config.bind, snapshot) : resolveDisplay(node.config.value ?? '', snapshot),
        attrs: { 'data-primitive': 'badge', role: 'status' },
        children: [],
      };
    case 'sparkline':
    case 'bar':
    case 'chart':
    case 'gauge':
    case 'canvas':
      return {
        primitive,
        family,
        htmlTag: 'svg',
        svg: true,
        text: node.config.bind !== undefined ? resolveDisplay(node.config.bind, snapshot) : undefined,
        attrs: { 'data-primitive': primitive, role: 'img' },
        children: [],
      };
    case 'table':
      return {
        primitive,
        family,
        htmlTag: 'table',
        svg: false,
        text: node.config.bind !== undefined ? resolveDisplay(node.config.bind, snapshot) : undefined,
        attrs: {
          'data-primitive': 'table',
          'data-columns': Array.isArray(node.config.columns) ? (node.config.columns as unknown[]).map(String).join(',') : '',
        },
        children: [],
      };
    case 'list':
      return {
        primitive,
        family,
        htmlTag: 'ul',
        svg: false,
        text: node.config.bind !== undefined ? resolveDisplay(node.config.bind, snapshot) : undefined,
        attrs: { 'data-primitive': 'list' },
        children: [],
      };
    case 'button':
      return {
        primitive,
        family,
        htmlTag: 'button',
        svg: false,
        text: resolveDisplay(node.config.label ?? 'Action', snapshot),
        attrs: {
          'data-primitive': 'button',
          type: 'button',
          ...(typeof node.config.key === 'string' ? { 'data-shortcut': node.config.key } : {}),
        },
        children: [],
      };
    case 'input':
      return {
        primitive,
        family,
        htmlTag: 'input',
        svg: false,
        attrs: {
          'data-primitive': 'input',
          placeholder: resolveDisplay(node.config.placeholder ?? '', snapshot),
        },
        children: [],
      };
    case 'log':
      return {
        primitive,
        family,
        htmlTag: 'pre',
        svg: false,
        text: node.config.bind !== undefined ? resolveDisplay(node.config.bind, snapshot) : undefined,
        attrs: { 'data-primitive': 'log' },
        children: [],
      };
    case 'slot':
      return {
        primitive,
        family,
        htmlTag: 'slot',
        svg: false,
        attrs: { 'data-primitive': 'slot', name: resolveDisplay(node.config.value ?? 'default', snapshot) },
        children: [],
      };
  }
}

function lowerAreaToPwa(area: ResolvedScreenArea, snapshot: Readonly<Record<string, unknown>>): PwaRenderedArea {
  const gridColumn = area.at ? `${area.at[0] + 1} / span ${area.span?.[0] ?? 1}` : undefined;
  const gridRow = area.at ? `${area.at[1] + 1} / span ${area.span?.[1] ?? 1}` : undefined;
  return {
    key: area.key,
    use: area.use,
    z: area.z,
    visible: area.visible,
    ...(gridColumn ? { gridColumn } : {}),
    ...(gridRow ? { gridRow } : {}),
    nodes: area.visible ? area.tree.map(node => lowerNodeToPwa(node, snapshot)) : [],
  };
}

/**
 * Read a YAML UI template for the `PWA` web surface through SURFACE-ONE-READ-MODEL.
 * Never swallows read or lint failures: returns `{ ok: false, surface: 'pwa', code, ... }`.
 */
export function readPwaSurfaceTemplate(source: TemplateReadSource): PwaSurfaceReadResult {
  try {
    const bundle = source.load();
    const readModel = buildSurfaceOneReadModel(bundle);
    const families = [...new Set(readModel.primitives.map(primitiveFamilyOf))].sort();
    const renderedAreas = readModel.areas.map(area => lowerAreaToPwa(area, readModel.snapshot));
    return {
      ok: true,
      surface: 'pwa',
      templateId: readModel.templateId,
      templateHash: readModel.templateHash,
      readModel,
      primitiveFamiliesUsed: families,
      gridTemplateColumns: readModel.layout.cols.map(c => `${c}fr`).join(' '),
      gridTemplateRows: readModel.layout.rows.map(r => `${r}fr`).join(' '),
      renderedAreas,
    };
  } catch (error) {
    if (error instanceof UiTemplateLintError) {
      return {
        ok: false,
        surface: 'pwa',
        code: error.code,
        templateId: source.templateId,
        error: error.message,
        issues: error.issues,
      };
    }
    const message = error instanceof Error ? error.message : String(error);
    return {
      ok: false,
      surface: 'pwa',
      code: 'template-read-failed',
      templateId: source.templateId,
      error: message,
      issues: [{ code: 'template-read-failed', path: `pwa:${source.templateId}`, message }],
    };
  }
}
