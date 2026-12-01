// ELS-UI-COMPOSITE (0.4.8 P1 · OP · 내부 문서 `ELS-UI-YAML` §4 & §9):
// Pure-YAML composite component loader & expander (zero per-composite TS):
//   - `component: <name>@<version>` + `props` (type, default, required) + `slots` + `defaults` + `body`
//   - Only `{prop}` interpolation (zero arbitrary JS expression engine), `map:` iteration, and `when:` presence guard
//   - Shorthand `- box: {...}` / `- row: [...]` / `- text: {...}` expansion into `WidgetSpec[]`
//   - Ships 6 market composites under `graphs/ui/components/` (`price-tile`, `chain-graph-view`,
//     `event-ribbon`, `approval-card`, `screen-table`, `attractiveness-gauge`).
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { parse } from 'yaml';
import type { WidgetSpec } from '../ui/declarative/spec.js';
import type { ElementDefaults } from './elements/element.js';

const REPO_ROOT = resolve(import.meta.dir, '../..');
export const DEFAULT_COMPOSITE_DIR = join(REPO_ROOT, 'graphs', 'ui', 'components');

const COMP_HEADER_RE = /^([a-z][a-z0-9-]*)@(\d+)$/u;
const INTERP_RE = /\{([a-zA-Z_][a-zA-Z0-9_]*)\}/gu;
const FORBIDDEN_EXPR_RE = /\{\{|\$\{|\b(?:eval|Function|return)\b/u;

export interface CompositePropSchema {
  readonly type: 'string' | 'number' | 'boolean' | 'bind' | 'array';
  readonly required?: boolean;
  readonly default?: string | number | boolean;
}

export interface CompositeComponentDef {
  readonly name: string;
  readonly version: number;
  readonly id: string;
  readonly props: Readonly<Record<string, CompositePropSchema>>;
  readonly slots: readonly string[];
  readonly defaults?: Partial<ElementDefaults>;
  readonly body: readonly unknown[];
}

export interface CompositeExpandOptions {
  readonly slots?: Readonly<Record<string, readonly WidgetSpec[]>>;
  readonly bindings?: Readonly<Record<string, unknown>>;
  readonly registry?: ReadonlyMap<string, CompositeComponentDef>;
}

export type CompositeExpandResult =
  | {
    readonly ok: true;
    readonly componentId: string;
    readonly defaults?: Partial<ElementDefaults>;
    readonly resolvedProps: Readonly<Record<string, unknown>>;
    readonly specs: readonly WidgetSpec[];
  }
  | {
    readonly ok: false;
    readonly componentId: string;
    readonly errors: readonly string[];
  };

function isRecord(v: unknown): v is Record<string, unknown> {
  return Boolean(v) && typeof v === 'object' && !Array.isArray(v);
}

/** Parse one YAML composite component definition (`component: name@v`). */
export function parseCompositeComponent(yamlText: string): CompositeComponentDef {
  const raw = parse(yamlText) as unknown;
  if (!isRecord(raw)) throw new Error('composite YAML root must be an object');
  const header = typeof raw.component === 'string' ? raw.component.trim() : '';
  const m = COMP_HEADER_RE.exec(header);
  if (!m) throw new Error(`invalid component header "${header}" (expected <name>@<int>)`);
  const name = m[1]!;
  const version = Number.parseInt(m[2]!, 10);

  const props: Record<string, CompositePropSchema> = {};
  if (isRecord(raw.props)) {
    for (const [k, v] of Object.entries(raw.props)) {
      if (!isRecord(v)) throw new Error(`prop "${k}" schema must be an object`);
      const type = String(v.type ?? 'string') as CompositePropSchema['type'];
      props[k] = {
        type,
        ...(v.required === true ? { required: true } : {}),
        ...(v.default !== undefined ? { default: v.default as string | number | boolean } : {}),
      };
    }
  }

  const slots = Array.isArray(raw.slots)
    ? raw.slots.filter((s): s is string => typeof s === 'string' && s.trim().length > 0)
    : [];

  const defaults = isRecord(raw.defaults) ? (raw.defaults as Partial<ElementDefaults>) : undefined;
  const body = Array.isArray(raw.body) ? raw.body : [];
  if (body.length === 0) throw new Error(`component "${header}" body must be a non-empty array`);

  return {
    name,
    version,
    id: `${name}@${version}`,
    props,
    slots,
    ...(defaults ? { defaults } : {}),
    body,
  };
}

/** Load every composite component YAML under `dir`. Keyed by both `name@version` and `name`. */
export function loadCompositeRegistry(dir = DEFAULT_COMPOSITE_DIR): Map<string, CompositeComponentDef> {
  const map = new Map<string, CompositeComponentDef>();
  if (!existsSync(dir)) return map;
  for (const file of readdirSync(dir).sort()) {
    if (!file.endsWith('.yaml') && !file.endsWith('.yml')) continue;
    const def = parseCompositeComponent(readFileSync(join(dir, file), 'utf8'));
    map.set(def.id, def);
    map.set(def.name, def);
  }
  return map;
}

function interpolateString(text: string, scope: Readonly<Record<string, unknown>>, errors: string[]): string {
  if (FORBIDDEN_EXPR_RE.test(text)) {
    errors.push(`forbidden expression syntax in "${text}" — only {prop} interpolation is allowed`);
    return text;
  }
  return text.replace(INTERP_RE, (_match, key: string) => {
    const val = scope[key];
    return val === undefined || val === null ? '' : String(val);
  });
}

function interpolateValue(val: unknown, scope: Readonly<Record<string, unknown>>, errors: string[]): unknown {
  if (typeof val === 'string') return interpolateString(val, scope, errors);
  if (Array.isArray(val)) return val.map((item) => interpolateValue(item, scope, errors));
  if (isRecord(val)) {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(val)) {
      out[k] = interpolateValue(v, scope, errors);
    }
    return out;
  }
  return val;
}

function isTruthyBinding(path: string, bindings?: Readonly<Record<string, unknown>>): boolean {
  if (!bindings) return true;
  if (!Object.hasOwn(bindings, path)) return false;
  const v = bindings[path];
  return v !== undefined && v !== null && v !== false && v !== '';
}

function expandBodyNodes(
  nodes: readonly unknown[],
  scope: Readonly<Record<string, unknown>>,
  opts: CompositeExpandOptions,
  errors: string[],
): WidgetSpec[] {
  const out: WidgetSpec[] = [];

  for (const rawNode of nodes) {
    if (!isRecord(rawNode)) {
      errors.push('body item must be an object');
      continue;
    }

    // Handle shorthand `{ <type>: <payload>, when?: ..., map?: ... }`
    const keys = Object.keys(rawNode).filter((k) => k !== 'when' && k !== 'map');
    if (keys.length === 0) continue;

    // `when:` conditional visibility guard
    if (typeof rawNode.when === 'string') {
      const condPath = interpolateString(rawNode.when, scope, errors);
      if (!isTruthyBinding(condPath, opts.bindings)) continue;
    }

    // `map:` iteration over prop list (`map: { itemVar: [v1, v2] }`)
    if (isRecord(rawNode.map)) {
      const mapEntries = Object.entries(rawNode.map);
      if (mapEntries.length > 0) {
        const [iterKey, iterRaw] = mapEntries[0]!;
        const resolvedList = typeof iterRaw === 'string'
          ? scope[iterRaw.replace(/^\{|\}$/g, '')]
          : iterRaw;
        const list = Array.isArray(resolvedList) ? resolvedList : [];
        const rest: Record<string, unknown> = {};
        for (const k of keys) rest[k] = rawNode[k];
        for (const item of list) {
          out.push(...expandBodyNodes([rest], { ...scope, [iterKey]: item }, opts, errors));
        }
        continue;
      }
    }

    const typeKey = keys[0]!;
    const payload = rawNode[typeKey];

    // Slot substitution
    if (typeKey === 'slot') {
      const slotName = typeof payload === 'string'
        ? interpolateString(payload, scope, errors)
        : isRecord(payload) && typeof payload.name === 'string'
          ? interpolateString(payload.name, scope, errors)
          : '';
      const provided = opts.slots?.[slotName];
      if (provided && provided.length > 0) {
        out.push(...provided);
      } else {
        out.push({ type: 'slot', config: { name: slotName } });
      }
      continue;
    }

    // Nested composite reference via `use:` or registry lookup
    if (opts.registry?.has(typeKey) && isRecord(payload)) {
      const subProps = interpolateValue(payload, scope, errors) as Record<string, unknown>;
      const nested = expandComposite(opts.registry.get(typeKey)!, subProps, opts);
      if (!nested.ok) {
        errors.push(...nested.errors);
      } else {
        out.push(...nested.specs);
      }
      continue;
    }

    // Shorthand container array: `- row: [child1, child2]`
    if (Array.isArray(payload)) {
      out.push({
        type: typeKey,
        children: expandBodyNodes(payload, scope, opts, errors),
      });
      continue;
    }

    if (isRecord(payload)) {
      const { children, chrome, ...restCfg } = payload;
      const expandedCfg = interpolateValue(restCfg, scope, errors) as Record<string, unknown>;
      const expandedChrome = isRecord(chrome)
        ? (interpolateValue(chrome, scope, errors) as Record<string, unknown>)
        : undefined;
      const expandedChildren = Array.isArray(children)
        ? expandBodyNodes(children, scope, opts, errors)
        : undefined;

      out.push({
        type: typeKey,
        ...(Object.keys(expandedCfg).length > 0 ? { config: expandedCfg } : {}),
        ...(expandedChrome ? { chrome: expandedChrome as WidgetSpec['chrome'] } : {}),
        ...(expandedChildren ? { children: expandedChildren } : {}),
      });
      continue;
    }

    out.push({
      type: typeKey,
      config: { value: interpolateValue(payload, scope, errors) },
    });
  }

  return out;
}

/** Expand a composite YAML component definition with caller props into `WidgetSpec[]`. */
export function expandComposite(
  def: CompositeComponentDef,
  inputProps: Readonly<Record<string, unknown>> = {},
  opts: CompositeExpandOptions = {},
): CompositeExpandResult {
  const errors: string[] = [];
  const resolvedProps: Record<string, unknown> = {};

  for (const [name, schema] of Object.entries(def.props)) {
    const provided = inputProps[name];
    if (provided === undefined || provided === null || provided === '') {
      if (schema.default !== undefined) {
        resolvedProps[name] = schema.default;
      } else if (schema.required) {
        errors.push(`${def.id}: missing required prop "${name}"`);
      }
    } else {
      resolvedProps[name] = provided;
    }
  }
  for (const [k, v] of Object.entries(inputProps)) {
    if (!Object.hasOwn(resolvedProps, k)) resolvedProps[k] = v;
  }

  if (errors.length > 0) {
    return { ok: false, componentId: def.id, errors };
  }

  const specs = expandBodyNodes(def.body, resolvedProps, opts, errors);
  if (errors.length > 0) {
    return { ok: false, componentId: def.id, errors };
  }

  return {
    ok: true,
    componentId: def.id,
    ...(def.defaults ? { defaults: def.defaults } : {}),
    resolvedProps,
    specs,
  };
}
