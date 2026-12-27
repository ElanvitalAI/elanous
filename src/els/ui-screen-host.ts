// ELAN-SIM-ELS-SURFACE — the ONE terminal host of a YAML screen (내부 문서 `ELS-UI-YAML` §0 · §11 · §12a).
// S: every ELS-UI-YAML piece landed 12-01~02 (read model · 12 primitive renderers · composites · binding hub) but none called
//    another: the `ui` element drew its own debug lines and no screen reached a person.
// C: a new screen (the Elan Sim side tab) must not be hand-written TS per widget.
// Q: what is the least code that turns «screen YAML ⊕ bound values» into rows and keys into effects?
// A: this file — parse/lint/hash = buildSurfaceOneReadModel (shared with the PWA) · values → primitive config by ONE structural
//    rule (bindNode) · rows = renderPrimitiveNode (the one terminal renderer) placed on the screen's ratio grid · keys → emit,
//    authorized against graphs/policies/els-ui-effects.yaml before the door runs. No per-screen or per-widget code.
//
// 세 얼굴: 관측 = state() (template hash · focus · last effect · refusals) / 판단 근거 = the screen YAML ⊕ els-ui-effects.yaml /
//          수복 = a template that does not lint renders its error lines (never a blank panel) · a missing source = «—» in that cell only ·
//          an unregistered verb = refused, named in the footer.
import { existsSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { parse } from 'yaml';
import type { WidgetSpec } from '../ui/declarative/spec.js';
import { buildSurfaceOneReadModel, UiTemplateLintError, type ResolvedScreenArea, type SurfaceOneReadModel, type UiNodeSpec } from '../ui/surface-one-read-model.js';
import { authorizeUiEmitEffect, MISSING_BIND_PLACEHOLDER, type UiEffectActor } from './ui-bind.js';
import { cellWidth, renderPrimitiveNode } from './ui-primitives.js';
import type { UiEffectVerb } from './ui-effects.js';

const REPO_ROOT = resolve(import.meta.dir, '../..');
export const UI_SCREENS_DIR = join(REPO_ROOT, 'graphs', 'ui', 'screens');
export const UI_COMPONENTS_DIR = join(REPO_ROOT, 'graphs', 'ui', 'components');

export type UiValues = Readonly<Record<string, unknown>>;
export interface UiScreenSource { readonly screenYaml: string; readonly componentYamls: Readonly<Record<string, string>> }

/** A screen file and the composites its `uses:` names (graphs/ui/components/<name>.yaml). Unknown file = thrown (named). */
export function loadScreenSource(screenId: string, screensDir = UI_SCREENS_DIR, componentsDir = UI_COMPONENTS_DIR): UiScreenSource {
  const file = join(screensDir, `${screenId}.yaml`);
  if (!existsSync(file)) throw new Error(`ui screen ${screenId}: no ${file}`);
  const screenYaml = readFileSync(file, 'utf8');
  const uses = (parse(screenYaml) as { uses?: unknown } | null)?.uses;
  const componentYamls: Record<string, string> = {};
  for (const use of Array.isArray(uses) ? uses : []) {
    const name = String(use).split('@')[0]!;
    const path = join(componentsDir, `${name}.yaml`);
    if (!existsSync(path)) throw new Error(`ui screen ${screenId}: uses ${String(use)} — no ${path}`);
    componentYamls[name] = readFileSync(path, 'utf8');
  }
  return { screenYaml, componentYamls };
}

// ── binding: value → primitive config (ELS-UI-YAML §11d · one structural rule) ──────────────────────────────────────────
/** A bound path's value: the exact key, else the longest published prefix dug by the remaining segments («{run}/status»). */
export function bindValue(uri: string, values: UiValues): unknown {
  if (Object.hasOwn(values, uri)) return values[uri];
  let best = '';
  for (const key of Object.keys(values)) if (uri.startsWith(`${key}/`) && key.length > best.length) best = key;
  if (!best) return MISSING_BIND_PLACEHOLDER;
  let at: unknown = values[best];
  for (const seg of uri.slice(best.length + 1).split('/')) {
    if (at && typeof at === 'object' && !Array.isArray(at) && Object.hasOwn(at, seg)) at = (at as Record<string, unknown>)[seg];
    else return MISSING_BIND_PLACEHOLDER;
  }
  return at;
}

const ARRAY_KEY: Readonly<Record<string, string>> = { list: 'items', table: 'rows', log: 'lines', sparkline: 'values', bar: 'values', chart: 'values' };

/** Arrays fill the primitive's data key · objects spread into its config · scalars are `value` · missing = «—» (empty data). */
export function applyBound(type: string, config: Readonly<Record<string, unknown>>, value: unknown): Record<string, unknown> {
  const { bind: _bind, ...rest } = config;
  const dataKey = ARRAY_KEY[type];
  if (value === MISSING_BIND_PLACEHOLDER || value === undefined || value === null) {
    return dataKey ? { ...rest, [dataKey]: dataKey === 'items' || dataKey === 'lines' ? [MISSING_BIND_PLACEHOLDER] : [] } : { ...rest, value: MISSING_BIND_PLACEHOLDER };
  }
  if (Array.isArray(value)) return dataKey ? { ...rest, [dataKey]: value } : { ...rest, value: value.map(String).join(' · ') };
  if (typeof value === 'object') return { ...rest, ...(value as Record<string, unknown>) };
  return { ...rest, value };
}

/** A read-model node with its `bind:` resolved, as the WidgetSpec the primitive renderer takes. */
export function bindNode(node: UiNodeSpec, values: UiValues): WidgetSpec {
  const config = typeof node.config.bind === 'string' ? applyBound(node.type, node.config, bindValue(node.config.bind, values)) : { ...node.config };
  const title = node.chrome && typeof node.chrome.title === 'string' ? node.chrome.title : undefined;
  return {
    type: node.type,
    ...(node.id ? { id: node.id } : {}),
    config,
    ...(title !== undefined ? { chrome: { title } as WidgetSpec['chrome'] } : {}),
    ...(node.children.length ? { children: node.children.map(child => bindNode(child, values)) } : {}),
  };
}

// ── layout: the screen's ratio grid (rows whose every area is hidden collapse) ─────────────────────────────────────────
function split(total: number, weights: readonly number[]): number[] {
  const sum = weights.reduce((a, b) => a + b, 0);
  if (sum <= 0) return weights.map(() => 0);
  const out: number[] = [];
  let given = 0;
  let acc = 0;
  for (const w of weights) { acc += w; const edge = Math.round((acc / sum) * total); out.push(edge - given); given = edge; }
  return out;
}

export interface UiPlacedArea { readonly area: ResolvedScreenArea; readonly x: number; readonly y: number; readonly w: number; readonly h: number }

/** Base-layer areas placed on `cols × rows` cells of a w × h box. */
export function placeAreas(model: SurfaceOneReadModel, size: { readonly w: number; readonly h: number }): UiPlacedArea[] {
  const base = model.areas.filter(a => a.z === (model.layout.z[0] ?? 'base') && a.visible);
  const rowWeights = model.layout.rows.map((weight, r) => base.some(a => (a.at?.[1] ?? 0) <= r && r < (a.at?.[1] ?? 0) + (a.span?.[1] ?? 1)) ? weight : 0);
  const heights = split(size.h, rowWeights);
  const widths = split(size.w, model.layout.cols);
  const offset = (sizes: readonly number[], i: number): number => sizes.slice(0, i).reduce((a, b) => a + b, 0);
  return base.map(area => {
    const [c, r] = area.at ?? [0, 0];
    const [sc, sr] = area.span ?? [1, 1];
    return { area, x: offset(widths, c), y: offset(heights, r), w: widths.slice(c, c + sc).reduce((a, b) => a + b, 0), h: heights.slice(r, r + sr).reduce((a, b) => a + b, 0) };
  }).filter(p => p.w > 0 && p.h > 0);
}

// ── focus & effects ──────────────────────────────────────────────────────────────────────────────────────────────────────
interface Emit { readonly emit: string; readonly args?: Readonly<Record<string, unknown>> }
const emitOf = (raw: unknown): Emit | undefined => {
  const r = raw as { emit?: unknown; args?: unknown } | undefined;
  return r && typeof r.emit === 'string' ? { emit: r.emit, ...(r.args && typeof r.args === 'object' ? { args: r.args as Record<string, unknown> } : {}) } : undefined;
};
interface Focusable { readonly id: string; readonly type: 'list' | 'table'; readonly count: number; readonly items: readonly unknown[]; readonly submit?: Emit }
interface KeyButton { readonly key: string; readonly label: string; readonly click: Emit }

function walk(nodes: readonly WidgetSpec[], visit: (node: WidgetSpec) => void): void {
  for (const node of nodes) { visit(node); if (node.children) walk(node.children, visit); }
}

export interface UiEffectRecord { readonly verb: string; readonly ok: boolean; readonly reason?: string; readonly args?: Readonly<Record<string, unknown>> }

export interface UiScreenHostDeps {
  readonly source: () => UiScreenSource;
  /** The published values of the screen's bindings (the door's store · `UiBindingHub` snapshot). */
  readonly values: () => UiValues;
  /** Registered verbs (graphs/policies/els-ui-effects.yaml). */
  readonly verbs: ReadonlyMap<string, UiEffectVerb>;
  /** Runs an AUTHORIZED effect (the door). Never called for a refused verb. */
  readonly run: (verb: string, args: Readonly<Record<string, unknown>>) => void;
}

export interface UiScreenHost {
  readonly render: (size: { readonly w: number; readonly h: number }, focused: boolean) => string[];
  /** One key from a person (actor human-key). 'pass' = not this screen's key (Esc). */
  readonly key: (bytes: string) => 'consumed' | 'pass';
  /** Fire an effect as a non-human actor (MCP · LLM · graph node) — the same authorization, so `decide`/act-human refuse. */
  readonly emitAs: (actor: UiEffectActor, verb: string, args?: Readonly<Record<string, unknown>>) => UiEffectRecord;
  readonly state: () => { readonly templateId?: string; readonly templateHash?: string; readonly focus?: string; readonly cursor: Readonly<Record<string, number>>; readonly effects: readonly UiEffectRecord[]; readonly errors: readonly string[] };
}

const KEY_UP = new Set(['\u001b[A', 'k']);
const KEY_DOWN = new Set(['\u001b[B', 'j']);

export function createUiScreenHost(deps: UiScreenHostDeps): UiScreenHost {
  const cursor: Record<string, number> = {};
  const effects: UiEffectRecord[] = [];
  let focus: string | undefined;
  let last: { model?: SurfaceOneReadModel; trees: WidgetSpec[]; errors: string[] } = { trees: [], errors: [] };

  const build = (): typeof last => {
    try {
      const src = deps.source();
      const values = deps.values();
      const model = buildSurfaceOneReadModel({ screenYaml: src.screenYaml, componentYamls: src.componentYamls, snapshot: values });
      const trees = model.areas.filter(a => a.visible).flatMap(a => a.tree.map(node => bindNode(node, values)));
      return { model, trees, errors: [] };
    } catch (e) {
      const errors = e instanceof UiTemplateLintError ? e.issues.map(i => `[${i.code}] ${i.path}: ${i.message}`) : [e instanceof Error ? e.message : String(e)];
      return { trees: [], errors };
    }
  };
  const focusables = (trees: readonly WidgetSpec[]): Focusable[] => {
    const out: Focusable[] = [];
    walk(trees, node => {
      if ((node.type === 'list' || node.type === 'table') && node.id) {
        const items = (node.type === 'list' ? node.config?.items : node.config?.rows) as unknown[] | undefined;
        const submit = emitOf(node.config?.onSubmit);
        out.push({ id: node.id, type: node.type, count: Array.isArray(items) ? items.length : 0, items: Array.isArray(items) ? items : [], ...(submit ? { submit } : {}) });
      }
    });
    return out;
  };
  const buttons = (trees: readonly WidgetSpec[]): KeyButton[] => {
    const out: KeyButton[] = [];
    walk(trees, node => {
      const click = emitOf(node.config?.onClick);
      if (node.type === 'button' && typeof node.config?.key === 'string' && click) out.push({ key: node.config.key, label: String(node.config.label ?? node.config.key), click });
    });
    return out;
  };
  const fire = (actor: UiEffectActor, verb: string, args: Readonly<Record<string, unknown>>): UiEffectRecord => {
    const verdict = authorizeUiEmitEffect({ verb, args, actor }, deps.verbs);
    const rec: UiEffectRecord = verdict.ok ? { verb, ok: true, args } : { verb, ok: false, reason: verdict.reason, args };
    effects.push(rec);
    if (effects.length > 20) effects.shift();
    if (verdict.ok) deps.run(verb, args);
    return rec;
  };

  const paint = (size: { readonly w: number; readonly h: number }, focused: boolean): string[] => {
    const w = Math.max(1, size.w);
    const h = Math.max(1, size.h);
    const canvas: string[] = Array.from({ length: h }, () => ' '.repeat(w));
    if (!last.model) {
      const lines = ['⚠ 화면을 열 수 없다', ...last.errors];
      return canvas.map((row, i) => renderPrimitiveNode({ type: 'text', config: { value: lines[i] ?? '' } }, { w, h: 1 })[0] ?? row);
    }
    const values = deps.values();
    const fs = focusables(last.trees);
    if (!focus || !fs.some(f => f.id === focus)) focus = fs[0]?.id;
    for (const f of fs) if ((cursor[f.id] ?? 0) > Math.max(0, f.count - 1)) cursor[f.id] = Math.max(0, f.count - 1);   // a shrunk list keeps a visible cursor
    for (const placed of placeAreas(last.model, { w, h })) {
      const nodes = placed.area.tree.map(node => withCursor(bindNode(node, values), cursor, focused ? focus : undefined));
      const block = renderPrimitiveNode(nodes.length === 1 ? nodes[0]! : { type: 'column', children: nodes }, { w: placed.w, h: placed.h });
      for (let r = 0; r < block.length && placed.y + r < h; r += 1) canvas[placed.y + r] = splice(canvas[placed.y + r]!, placed.x, block[r]!, w);
    }
    return canvas;
  };

  return {
    render: (size, focused) => { last = build(); return paint(size, focused); },
    key: (bytes) => {
      if (bytes === '\u001b') return 'pass';
      last = build();                                            // the values may have moved since the last paint (a push)
      const fs = focusables(last.trees);
      const at = fs.find(f => f.id === focus) ?? fs[0];
      if (bytes === '\t' && fs.length) { const i = fs.findIndex(f => f.id === at?.id); focus = fs[(i + 1) % fs.length]!.id; return 'consumed'; }
      if (at && (KEY_UP.has(bytes) || KEY_DOWN.has(bytes))) {
        const now = cursor[at.id] ?? 0;
        cursor[at.id] = Math.max(0, Math.min(Math.max(0, at.count - 1), now + (KEY_DOWN.has(bytes) ? 1 : -1)));
        return 'consumed';
      }
      if ((bytes === '\r' || bytes === '\n') && at?.submit) {
        const index = Math.min(cursor[at.id] ?? 0, Math.max(0, at.count - 1));
        fire('human-key', at.submit.emit, { ...(at.submit.args ?? {}), index, item: at.items[index] ?? null });
        return 'consumed';
      }
      const button = buttons(last.trees).find(b => b.key === bytes);
      if (button) { fire('human-key', button.click.emit, button.click.args ?? {}); return 'consumed'; }
      return 'consumed';                                         // every other key stays here: nothing a screen ignores reaches a pane
    },
    emitAs: (actor, verb, args = {}) => fire(actor, verb, args),
    state: () => ({
      ...(last.model ? { templateId: last.model.templateId, templateHash: last.model.templateHash } : {}),
      ...(focus ? { focus } : {}),
      cursor: { ...cursor },
      effects: [...effects],
      errors: [...last.errors],
    }),
  };
}

/** The person's cursor on a focusable list/table: list `selected` · table `highlightRow` (focus mark = ▸ on the focused one only). */
function withCursor(node: WidgetSpec, cursor: Readonly<Record<string, number>>, focus: string | undefined): WidgetSpec {
  const children = node.children?.map(child => withCursor(child, cursor, focus));
  if ((node.type === 'list' || node.type === 'table') && node.id) {
    const sel = node.id === focus ? (cursor[node.id] ?? 0) : -1;
    const config = node.type === 'list' ? { ...node.config, selected: sel } : { ...node.config, highlightRow: sel };
    return { ...node, config, ...(children ? { children } : {}) };
  }
  return children ? { ...node, children } : node;
}

/** `row` with `block` written over it at cell column `x` (both plain text; widths in terminal cells). */
function splice(row: string, x: number, block: string, w: number): string {
  const left = cut(row, x);
  const bw = cellWidth(block);
  const right = cutFrom(row, x + bw);
  const out = left + ' '.repeat(Math.max(0, x - cellWidth(left))) + block + right;
  const width = cellWidth(out);
  return width >= w ? cut(out, w) : out + ' '.repeat(w - width);
}
const GRAPHEMES = new Intl.Segmenter(undefined, { granularity: 'grapheme' });
function cut(text: string, cells: number): string {
  let out = '';
  let used = 0;
  for (const { segment } of GRAPHEMES.segment(text)) { const c = cellWidth(segment); if (used + c > cells) break; out += segment; used += c; }
  return out;
}
function cutFrom(text: string, cells: number): string {
  let used = 0;
  let out = '';
  for (const { segment } of GRAPHEMES.segment(text)) { if (used >= cells) out += segment; used += cellWidth(segment); }
  return out;
}
