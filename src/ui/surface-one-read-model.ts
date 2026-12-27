/**
 * SURFACE-ONE-READ-MODEL — shared YAML UI template model, closed primitive vocabulary,
 * read-only binding lint, act-human `decide` guard, and canonical read-model builder
 * consumed identically by both `els` (terminal) and `PWA` (web).
 *
 * Pure TypeScript + `yaml` only (browser-safe, zero `src/dashboard` imports, zero Node fs).
 * Spec: 내부 문서 `ELS-UI-YAML` (§3, §4, §5, §7, §8).
 */
import { parse as parseYaml } from 'yaml';

export const SURFACE_ONE_READ_MODEL_SCHEMA = 'surface-one-read-model@1' as const;

/** Closed vocabulary of the 12 primitive families (17 concrete YAML node tags) from ELS-UI-YAML §3. */
export const ELS_UI_PRIMITIVE_FAMILIES = [
  'text',
  'layout',
  'table',
  'list',
  'chart',
  'gauge',
  'badge',
  'button',
  'input',
  'canvas',
  'log',
  'slot',
] as const;

export type ElsUiPrimitiveFamily = (typeof ELS_UI_PRIMITIVE_FAMILIES)[number];

export const ELS_UI_PRIMITIVE_TAGS = [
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

export type ElsUiPrimitiveTag = (typeof ELS_UI_PRIMITIVE_TAGS)[number];

const PRIMITIVE_TAG_SET: ReadonlySet<string> = new Set(ELS_UI_PRIMITIVE_TAGS);

export function primitiveFamilyOf(tag: ElsUiPrimitiveTag): ElsUiPrimitiveFamily {
  if (tag === 'box' || tag === 'row' || tag === 'column' || tag === 'stack') return 'layout';
  if (tag === 'sparkline' || tag === 'bar' || tag === 'chart') return 'chart';
  return tag;
}

/** Closed set of the 6 read-only structured binding sources from ELS-UI-YAML §5. */
export const ELS_UI_BINDING_SOURCES = [
  'bus',
  'ledger',
  'run',
  'kg',
  'ind',
  'hitl',
] as const;

export type ElsUiBindingSource = (typeof ELS_UI_BINDING_SOURCES)[number];

const BINDING_SOURCE_SET: ReadonlySet<string> = new Set(ELS_UI_BINDING_SOURCES);

/** Structural lint / load failure codes (fail-closed). */
export type UiLintErrorCode =
  | 'empty-ui-input'
  | 'invalid-yaml'
  | 'unknown-primitive-type'
  | 'undeclared-binding'
  | 'decide-bypass'
  | 'invalid-template-structure'
  | 'template-read-failed';

export interface UiLintIssue {
  readonly code: UiLintErrorCode;
  readonly path: string;
  readonly message: string;
}

export class UiTemplateLintError extends Error {
  readonly code: UiLintErrorCode;
  readonly issues: readonly UiLintIssue[];

  constructor(issues: readonly UiLintIssue[]) {
    const primary = issues[0] ?? {
      code: 'invalid-template-structure' as const,
      path: '$',
      message: 'UI template validation failed',
    };
    super(`[${primary.code}] ${primary.path}: ${primary.message}`);
    this.name = 'UiTemplateLintError';
    this.code = primary.code;
    this.issues = issues;
  }
}

export interface UiNodeSpec {
  readonly type: string;
  readonly id?: string;
  readonly config: Readonly<Record<string, unknown>>;
  readonly chrome?: Readonly<Record<string, unknown>>;
  readonly motion?: Readonly<Record<string, unknown>>;
  readonly interactions?: Readonly<Record<string, unknown>>;
  readonly children: readonly UiNodeSpec[];
}

export interface UiPropDef {
  readonly type: string;
  readonly required?: boolean;
  readonly default?: unknown;
}

export interface ParsedComponentTemplate {
  readonly id: string;
  readonly name: string;
  readonly version: string;
  readonly props: Readonly<Record<string, UiPropDef>>;
  readonly slots: readonly string[];
  readonly defaults?: Readonly<Record<string, unknown>>;
  readonly body: readonly UiNodeSpec[];
  readonly bindings: readonly string[];
  readonly primitives: readonly ElsUiPrimitiveTag[];
}

export interface ScreenLayoutSpec {
  readonly cols: readonly number[];
  readonly rows: readonly number[];
  readonly z: readonly string[];
}

export interface ScreenAreaSpec {
  readonly at?: readonly [number, number];
  readonly span?: readonly [number, number];
  readonly z?: string;
  readonly use: string;
  readonly props: Readonly<Record<string, unknown>>;
  readonly map?: Readonly<Record<string, readonly unknown[]>>;
  readonly when?: string;
}

export interface ParsedScreenTemplate {
  readonly id: string;
  readonly name: string;
  readonly version: string;
  readonly uses: readonly string[];
  readonly layout: ScreenLayoutSpec;
  readonly areas: readonly ScreenAreaSpec[];
}

export interface ResolvedScreenArea {
  readonly key: string;
  readonly use: string;
  readonly componentId: string;
  readonly at?: readonly [number, number];
  readonly span?: readonly [number, number];
  readonly z: string;
  readonly props: Readonly<Record<string, unknown>>;
  readonly when?: string;
  readonly visible: boolean;
  readonly tree: readonly UiNodeSpec[];
  readonly bindings: readonly string[];
}

export interface SurfaceReadEvent {
  readonly seq: number;
  readonly source: ElsUiBindingSource;
  readonly path: string;
  readonly ts: string;
}

export interface SurfaceOneReadModel {
  readonly schemaVersion: typeof SURFACE_ONE_READ_MODEL_SCHEMA;
  readonly templateId: string;
  readonly templateHash: string;
  readonly pluginId?: string;
  readonly screen: ParsedScreenTemplate;
  readonly components: Readonly<Record<string, ParsedComponentTemplate>>;
  readonly layout: ScreenLayoutSpec;
  readonly areas: readonly ResolvedScreenArea[];
  readonly bindings: readonly string[];
  readonly primitives: readonly ElsUiPrimitiveTag[];
  readonly snapshot: Readonly<Record<string, unknown>>;
  readonly events: readonly SurfaceReadEvent[];
}

export interface UiTemplateBundleInput {
  readonly pluginId?: string;
  readonly screenYaml: string;
  readonly componentYamls: Readonly<Record<string, string>>;
  readonly declaredBindings?: readonly string[];
  readonly snapshot?: Readonly<Record<string, unknown>>;
  readonly events?: readonly SurfaceReadEvent[];
}

export type SurfaceKind = 'els' | 'pwa';

export interface SurfaceReadFailure {
  readonly ok: false;
  readonly surface: SurfaceKind;
  readonly code: UiLintErrorCode;
  readonly templateId: string;
  readonly error: string;
  readonly issues: readonly UiLintIssue[];
}

export interface TemplateReadSource {
  readonly templateId: string;
  readonly load: () => UiTemplateBundleInput;
}

type Dict = Record<string, unknown>;

function isDict(value: unknown): value is Dict {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

const VERSIONED_ID_RE = /^([a-z][a-z0-9-]*)@(\d+)$/;
const BIND_SCHEME_RE = /^([a-z][a-z0-9_-]*):(.*)$/i;
const PLACEHOLDER_RE = /\{([A-Za-z_][A-Za-z0-9_]*)\}/g;

const NON_HUMAN_TRIGGER_KEYS = new Set([
  'onload',
  'onopen',
  'onmount',
  'onhover',
  'onfocus',
  'onblur',
  'oninit',
  'ontick',
  'autoemit',
  'auto',
  'trigger',
  'schedule',
  'mcp',
  'tool',
  'external',
]);

const NON_HUMAN_ACTORS = new Set([
  'agent',
  'llm',
  'mcp',
  'tool',
  'auto',
  'system',
  'bot',
  'cron',
  'external',
  'graph',
]);

const FORBIDDEN_BYPASS_EMITS = new Set([
  'decide.bypass',
  'decide_bypass',
  'auto-decide',
  'auto_decide',
  'order.execute',
  'bypass-human',
]);

/** Deterministic 64-bit hex digest (pure JS, identical in Bun/Node and browsers). */
export function canonicalTemplateHash(payload: unknown): string {
  const text = stableStringify(payload);
  let h1 = 0x811c9dc5;
  let h2 = 0x811c9dc5 ^ 0x9e3779b9;
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i);
    h1 ^= code;
    h1 = Math.imul(h1, 0x01000193) >>> 0;
    h2 ^= code + (i & 0xff);
    h2 = Math.imul(h2, 0x01000193) >>> 0;
  }
  return `fnv1a64:${h1.toString(16).padStart(8, '0')}${h2.toString(16).padStart(8, '0')}`;
}

function stableStringify(value: unknown): string {
  if (value === null || typeof value !== 'object') return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(stableStringify).join(',')}]`;
  const entries = Object.entries(value as Dict)
    .filter(([, v]) => v !== undefined)
    .sort(([a], [b]) => a.localeCompare(b));
  return `{${entries.map(([k, v]) => `${JSON.stringify(k)}:${stableStringify(v)}`).join(',')}}`;
}

function splitVersionedId(raw: unknown, label: string, issues: UiLintIssue[]): { id: string; name: string; version: string } | null {
  if (typeof raw !== 'string' || !raw.trim()) {
    issues.push({ code: 'invalid-template-structure', path: label, message: `${label} must be a non-empty <name>@<version> string` });
    return null;
  }
  const match = VERSIONED_ID_RE.exec(raw.trim());
  if (!match) {
    issues.push({ code: 'invalid-template-structure', path: label, message: `${label} must match <name>@<int>: ${raw}` });
    return null;
  }
  return { id: match[0], name: match[1]!, version: match[2]! };
}

function parseYamlObject(source: string, path: string, issues: UiLintIssue[]): Dict | null {
  if (typeof source !== 'string' || !source.trim()) {
    issues.push({ code: 'empty-ui-input', path, message: 'UI YAML input must not be empty' });
    return null;
  }
  let parsed: unknown;
  try {
    parsed = parseYaml(source);
  } catch (error) {
    issues.push({
      code: 'invalid-yaml',
      path,
      message: error instanceof Error ? error.message : String(error),
    });
    return null;
  }
  if (!isDict(parsed) || Object.keys(parsed).length === 0) {
    issues.push({ code: 'empty-ui-input', path, message: 'UI YAML document must be a non-empty object' });
    return null;
  }
  return parsed;
}

function normalizeNode(raw: unknown, path: string, issues: UiLintIssue[]): UiNodeSpec | null {
  if (!isDict(raw)) {
    issues.push({ code: 'invalid-template-structure', path, message: 'UI node must be an object' });
    return null;
  }

  let type: string;
  let id: string | undefined;
  let config: Dict = {};
  let chrome: Dict | undefined;
  let motion: Dict | undefined;
  let interactions: Dict | undefined;
  let rawChildren: unknown[] = [];

  if (typeof raw.type === 'string') {
    type = raw.type.trim();
    id = typeof raw.id === 'string' ? raw.id : undefined;
    config = isDict(raw.config) ? { ...raw.config } : {};
    for (const [key, value] of Object.entries(raw)) {
      if (['type', 'id', 'config', 'chrome', 'motion', 'interactions', 'children'].includes(key)) continue;
      config[key] = value;
    }
    if (isDict(raw.chrome)) chrome = raw.chrome;
    if (isDict(raw.motion)) motion = raw.motion;
    if (isDict(raw.interactions)) interactions = raw.interactions;
    if (Array.isArray(raw.children)) rawChildren = raw.children;
  } else {
    const keys = Object.keys(raw);
    if (keys.length !== 1) {
      issues.push({
        code: 'invalid-template-structure',
        path,
        message: 'Shorthand UI node must have exactly one primitive/component key',
      });
      return null;
    }
    type = keys[0]!.trim();
    const payload = raw[type];
    if (Array.isArray(payload)) {
      rawChildren = payload;
    } else if (typeof payload === 'string' || typeof payload === 'number' || typeof payload === 'boolean') {
      config = { value: payload };
    } else if (isDict(payload)) {
      id = typeof payload.id === 'string' ? payload.id : undefined;
      if (isDict(payload.chrome)) chrome = payload.chrome;
      if (isDict(payload.motion)) motion = payload.motion;
      if (isDict(payload.interactions)) interactions = payload.interactions;
      if (Array.isArray(payload.children)) rawChildren = payload.children;
      for (const [key, value] of Object.entries(payload)) {
        if (['id', 'chrome', 'motion', 'interactions', 'children'].includes(key)) continue;
        config[key] = value;
      }
    } else if (payload !== undefined && payload !== null) {
      issues.push({ code: 'invalid-template-structure', path, message: `Invalid payload for node '${type}'` });
      return null;
    }
  }

  if (!type) {
    issues.push({ code: 'unknown-primitive-type', path, message: 'UI node type must be non-empty' });
    return null;
  }

  const children: UiNodeSpec[] = [];
  for (let i = 0; i < rawChildren.length; i++) {
    const child = normalizeNode(rawChildren[i], `${path}.children[${i}]`, issues);
    if (child) children.push(child);
  }

  return {
    type,
    ...(id ? { id } : {}),
    config,
    ...(chrome ? { chrome } : {}),
    ...(motion ? { motion } : {}),
    ...(interactions ? { interactions } : {}),
    children,
  };
}

function normalizeDeclaredBindingSet(declaredBindings?: readonly string[]): ReadonlySet<ElsUiBindingSource> {
  if (!declaredBindings) return new Set(ELS_UI_BINDING_SOURCES);
  const allowed = new Set<ElsUiBindingSource>();
  for (const raw of declaredBindings) {
    const cleaned = raw.trim().replace(/:$/, '').toLowerCase();
    if (BINDING_SOURCE_SET.has(cleaned)) {
      allowed.add(cleaned as ElsUiBindingSource);
    }
  }
  return allowed;
}

function validateBindingExpr(
  expr: string,
  path: string,
  allowedSources: ReadonlySet<ElsUiBindingSource>,
  declaredProps: ReadonlySet<string>,
  collected: Set<string>,
  issues: UiLintIssue[],
): void {
  const trimmed = expr.trim();
  if (!trimmed) {
    issues.push({ code: 'undeclared-binding', path, message: 'Binding expression must not be empty' });
    return;
  }

  // Allow prop-rooted binding templates like "{request}/title" when the prop is declared.
  if (trimmed.startsWith('{')) {
    const propMatch = /^\{([A-Za-z_][A-Za-z0-9_]*)\}(?:\/.*)?$/.exec(trimmed);
    if (!propMatch || !declaredProps.has(propMatch[1]!)) {
      issues.push({
        code: 'undeclared-binding',
        path,
        message: `Binding references undeclared prop: ${trimmed}`,
      });
      return;
    }
    collected.add(trimmed);
    return;
  }

  const schemeMatch = BIND_SCHEME_RE.exec(trimmed);
  if (!schemeMatch) {
    issues.push({
      code: 'undeclared-binding',
      path,
      message: `Binding must use a declared <source>:<path> prefix: ${trimmed}`,
    });
    return;
  }

  const source = schemeMatch[1]!.toLowerCase();
  const remainder = schemeMatch[2]!.trim();
  if (!BINDING_SOURCE_SET.has(source)) {
    issues.push({
      code: 'undeclared-binding',
      path,
      message: `Unknown binding source '${source}:' (allowed: ${ELS_UI_BINDING_SOURCES.join(', ')})`,
    });
    return;
  }
  if (!allowedSources.has(source as ElsUiBindingSource)) {
    issues.push({
      code: 'undeclared-binding',
      path,
      message: `Binding source '${source}:' is not declared in plugin ui.bindings`,
    });
    return;
  }
  if (!remainder) {
    issues.push({
      code: 'undeclared-binding',
      path,
      message: `Binding '${trimmed}' must include a structured path after '${source}:'`,
    });
    return;
  }

  // Verify any `{prop}` placeholders inside the binding path are declared props.
  for (const match of trimmed.matchAll(PLACEHOLDER_RE)) {
    const propName = match[1]!;
    if (!declaredProps.has(propName)) {
      issues.push({
        code: 'undeclared-binding',
        path,
        message: `Binding '${trimmed}' references undeclared prop '{${propName}}'`,
      });
      return;
    }
  }

  collected.add(trimmed);
}

function isDecideVerb(value: unknown): boolean {
  if (typeof value !== 'string') return false;
  const norm = value.trim().toLowerCase();
  return norm === 'decide' || norm.startsWith('decide.') || norm.startsWith('decide:') || FORBIDDEN_BYPASS_EMITS.has(norm);
}

function inspectActionForDecideBypass(
  action: unknown,
  nodeType: string,
  eventKey: string,
  path: string,
  issues: UiLintIssue[],
): void {
  if (Array.isArray(action)) {
    for (let i = 0; i < action.length; i++) {
      inspectActionForDecideBypass(action[i], nodeType, eventKey, `${path}[${i}]`, issues);
    }
    return;
  }

  if (typeof action === 'string') {
    if (isDecideVerb(action)) {
      const allowedButtonClick = nodeType === 'button' && (eventKey === 'onClick' || eventKey === 'click') && action.trim().toLowerCase() === 'decide';
      if (!allowedButtonClick) {
        issues.push({
          code: 'decide-bypass',
          path,
          message: `act-human 'decide' cannot be invoked via ${nodeType}.${eventKey} (${action})`,
        });
      }
    }
    return;
  }

  if (!isDict(action)) return;

  const verb = action.emit ?? action.action ?? action.op ?? action.command ?? action.effect;
  const normEvent = eventKey.toLowerCase();
  const bypassFlag = action.bypass === true || action.bypassHuman === true || action.skipApproval === true || action.actHuman === false || action.autoApprove === true;
  const actor = typeof action.actor === 'string' ? action.actor.trim().toLowerCase() : undefined;
  const surface = typeof action.surface === 'string' ? action.surface.trim().toLowerCase() : undefined;
  const verbStr = typeof verb === 'string' ? verb.trim().toLowerCase() : '';

  if (bypassFlag) {
    issues.push({
      code: 'decide-bypass',
      path,
      message: `act-human bypass flag is forbidden in declarative UI (${nodeType}.${eventKey})`,
    });
    return;
  }

  if (isDecideVerb(verb)) {
    if (FORBIDDEN_BYPASS_EMITS.has(verbStr) || verbStr !== 'decide') {
      issues.push({
        code: 'decide-bypass',
        path,
        message: `Forbidden decide bypass verb '${String(verb)}'`,
      });
      return;
    }
    if (nodeType !== 'button') {
      issues.push({
        code: 'decide-bypass',
        path,
        message: `emit: decide is only allowed on human-clicked button primitives, not '${nodeType}'`,
      });
      return;
    }
    if (NON_HUMAN_TRIGGER_KEYS.has(normEvent) || (normEvent !== 'onclick' && normEvent !== 'click')) {
      issues.push({
        code: 'decide-bypass',
        path,
        message: `emit: decide cannot fire from non-click trigger '${eventKey}'`,
      });
      return;
    }
    if (actor && NON_HUMAN_ACTORS.has(actor)) {
      issues.push({
        code: 'decide-bypass',
        path,
        message: `emit: decide cannot delegate to non-human actor '${actor}'`,
      });
      return;
    }
    if (surface && NON_HUMAN_ACTORS.has(surface)) {
      issues.push({
        code: 'decide-bypass',
        path,
        message: `emit: decide cannot execute via non-human surface '${surface}'`,
      });
      return;
    }
  }
}

function lintNodeTree(
  node: UiNodeSpec,
  path: string,
  allowedComponents: ReadonlySet<string>,
  allowedSources: ReadonlySet<ElsUiBindingSource>,
  declaredProps: ReadonlySet<string>,
  collectedBindings: Set<string>,
  collectedPrimitives: Set<ElsUiPrimitiveTag>,
  issues: UiLintIssue[],
): void {
  const isPrimitive = PRIMITIVE_TAG_SET.has(node.type);
  const isKnownComponent = allowedComponents.has(node.type);
  if (!isPrimitive && !isKnownComponent) {
    issues.push({
      code: 'unknown-primitive-type',
      path: `${path}.type`,
      message: `Node type '${node.type}' is outside the closed primitive vocabulary (${ELS_UI_PRIMITIVE_TAGS.join(', ')})`,
    });
  } else if (isPrimitive) {
    collectedPrimitives.add(node.type as ElsUiPrimitiveTag);
  }

  // Inspect config for bindings & decide bypasses.
  for (const [key, value] of Object.entries(node.config)) {
    const fieldPath = `${path}.${key}`;
    const lowerKey = key.toLowerCase();
    if (key === 'bind' || key === 'when') {
      if (typeof value !== 'string') {
        issues.push({ code: 'undeclared-binding', path: fieldPath, message: `${key} must be a binding string` });
      } else {
        validateBindingExpr(value, fieldPath, allowedSources, declaredProps, collectedBindings, issues);
      }
      continue;
    }
    if (lowerKey.startsWith('on') || NON_HUMAN_TRIGGER_KEYS.has(lowerKey) || key === 'emit' || key === 'action') {
      inspectActionForDecideBypass(value, node.type, key, fieldPath, issues);
    }
    inspectNestedBindAndAction(value, node.type, key, fieldPath, allowedSources, declaredProps, collectedBindings, issues);
  }

  if (node.chrome) {
    for (const [key, value] of Object.entries(node.chrome)) {
      inspectNestedBindAndAction(value, node.type, `chrome.${key}`, `${path}.chrome.${key}`, allowedSources, declaredProps, collectedBindings, issues);
    }
  }
  if (node.motion) {
    inspectActionForDecideBypass(node.motion, node.type, 'motion', `${path}.motion`, issues);
  }
  if (node.interactions) {
    for (const [eventKey, handler] of Object.entries(node.interactions)) {
      inspectActionForDecideBypass(handler, node.type, eventKey, `${path}.interactions.${eventKey}`, issues);
      inspectNestedBindAndAction(handler, node.type, eventKey, `${path}.interactions.${eventKey}`, allowedSources, declaredProps, collectedBindings, issues);
    }
  }

  for (let i = 0; i < node.children.length; i++) {
    lintNodeTree(
      node.children[i]!,
      `${path}.children[${i}]`,
      allowedComponents,
      allowedSources,
      declaredProps,
      collectedBindings,
      collectedPrimitives,
      issues,
    );
  }
}

function inspectNestedBindAndAction(
  value: unknown,
  nodeType: string,
  eventKey: string,
  path: string,
  allowedSources: ReadonlySet<ElsUiBindingSource>,
  declaredProps: ReadonlySet<string>,
  collectedBindings: Set<string>,
  issues: UiLintIssue[],
): void {
  if (Array.isArray(value)) {
    for (let i = 0; i < value.length; i++) {
      inspectNestedBindAndAction(value[i], nodeType, eventKey, `${path}[${i}]`, allowedSources, declaredProps, collectedBindings, issues);
    }
    return;
  }
  if (!isDict(value)) return;
  if (typeof value.bind === 'string') {
    validateBindingExpr(value.bind, `${path}.bind`, allowedSources, declaredProps, collectedBindings, issues);
  }
  if (value.emit !== undefined || value.action !== undefined || value.bypass === true || value.bypassHuman === true || value.autoApprove === true || value.actHuman === false) {
    inspectActionForDecideBypass(value, nodeType, eventKey, path, issues);
  }
  for (const [k, nested] of Object.entries(value)) {
    if (k === 'bind') continue;
    const lower = k.toLowerCase();
    const nextEventKey = lower.startsWith('on') || NON_HUMAN_TRIGGER_KEYS.has(lower) ? k : eventKey;
    inspectNestedBindAndAction(nested, nodeType, nextEventKey, `${path}.${k}`, allowedSources, declaredProps, collectedBindings, issues);
  }
}

export function parseAndLintComponentYaml(
  source: string,
  options: {
    readonly path?: string;
    readonly declaredBindings?: readonly string[];
    readonly knownComponents?: readonly string[];
  } = {},
): ParsedComponentTemplate {
  const path = options.path ?? 'component';
  const issues: UiLintIssue[] = [];
  const raw = parseYamlObject(source, path, issues);
  if (!raw) throw new UiTemplateLintError(issues);

  const idInfo = splitVersionedId(raw.component, `${path}.component`, issues);
  const propsRaw = raw.props === undefined ? {} : raw.props;
  if (!isDict(propsRaw)) {
    issues.push({ code: 'invalid-template-structure', path: `${path}.props`, message: 'component.props must be an object' });
  }
  const props: Record<string, UiPropDef> = {};
  if (isDict(propsRaw)) {
    for (const [propName, def] of Object.entries(propsRaw)) {
      if (isDict(def) && typeof def.type === 'string') {
        props[propName] = {
          type: def.type,
          ...(def.required === true ? { required: true } : {}),
          ...(def.default !== undefined ? { default: def.default } : {}),
        };
      } else {
        issues.push({ code: 'invalid-template-structure', path: `${path}.props.${propName}`, message: 'prop definition requires a string type' });
      }
    }
  }

  const slots: string[] = [];
  if (raw.slots !== undefined) {
    if (!Array.isArray(raw.slots) || !raw.slots.every(s => typeof s === 'string' && s.trim())) {
      issues.push({ code: 'invalid-template-structure', path: `${path}.slots`, message: 'component.slots must be a string array' });
    } else {
      slots.push(...(raw.slots as string[]));
    }
  }

  if (!Array.isArray(raw.body) || raw.body.length === 0) {
    issues.push({ code: 'empty-ui-input', path: `${path}.body`, message: 'component.body must be a non-empty array of nodes' });
  }

  const body: UiNodeSpec[] = [];
  if (Array.isArray(raw.body)) {
    for (let i = 0; i < raw.body.length; i++) {
      const node = normalizeNode(raw.body[i], `${path}.body[${i}]`, issues);
      if (node) body.push(node);
    }
  }

  const allowedSources = normalizeDeclaredBindingSet(options.declaredBindings);
  const declaredPropSet = new Set(Object.keys(props));
  const allowedComponentSet = new Set(options.knownComponents ?? []);
  const collectedBindings = new Set<string>();
  const collectedPrimitives = new Set<ElsUiPrimitiveTag>();

  for (let i = 0; i < body.length; i++) {
    lintNodeTree(
      body[i]!,
      `${path}.body[${i}]`,
      allowedComponentSet,
      allowedSources,
      declaredPropSet,
      collectedBindings,
      collectedPrimitives,
      issues,
    );
  }

  if (issues.length > 0 || !idInfo) {
    throw new UiTemplateLintError(issues);
  }

  return {
    id: idInfo.id,
    name: idInfo.name,
    version: idInfo.version,
    props,
    slots,
    ...(isDict(raw.defaults) ? { defaults: raw.defaults } : {}),
    body,
    bindings: [...collectedBindings].sort(),
    primitives: [...collectedPrimitives].sort(),
  };
}

function parsePositiveNumberArray(value: unknown, path: string, issues: UiLintIssue[]): number[] {
  if (!Array.isArray(value) || value.length === 0 || !value.every(n => typeof n === 'number' && Number.isFinite(n) && n > 0)) {
    issues.push({ code: 'invalid-template-structure', path, message: `${path} must be a non-empty array of positive numbers` });
    return [];
  }
  return value as number[];
}

export function parseAndLintScreenYaml(
  source: string,
  options: {
    readonly path?: string;
    readonly components?: Readonly<Record<string, ParsedComponentTemplate>>;
    readonly declaredBindings?: readonly string[];
  } = {},
): ParsedScreenTemplate {
  const path = options.path ?? 'screen';
  const issues: UiLintIssue[] = [];
  const raw = parseYamlObject(source, path, issues);
  if (!raw) throw new UiTemplateLintError(issues);

  const idInfo = splitVersionedId(raw.screen, `${path}.screen`, issues);
  const uses: string[] = [];
  if (raw.uses !== undefined) {
    if (!Array.isArray(raw.uses) || !raw.uses.every(u => typeof u === 'string' && VERSIONED_ID_RE.test(u.trim()))) {
      issues.push({ code: 'invalid-template-structure', path: `${path}.uses`, message: 'screen.uses must be an array of <component>@<version> ids' });
    } else {
      uses.push(...(raw.uses as string[]).map(u => u.trim()));
    }
  }

  const layoutRaw = raw.layout;
  let cols: number[] = [];
  let rows: number[] = [];
  let z: string[] = ['base'];
  if (!isDict(layoutRaw)) {
    issues.push({ code: 'invalid-template-structure', path: `${path}.layout`, message: 'screen.layout must be an object with cols and rows' });
  } else {
    cols = parsePositiveNumberArray(layoutRaw.cols, `${path}.layout.cols`, issues);
    rows = parsePositiveNumberArray(layoutRaw.rows, `${path}.layout.rows`, issues);
    if (layoutRaw.z !== undefined) {
      if (!Array.isArray(layoutRaw.z) || layoutRaw.z.length === 0 || !layoutRaw.z.every(v => typeof v === 'string' && v.trim())) {
        issues.push({ code: 'invalid-template-structure', path: `${path}.layout.z`, message: 'screen.layout.z must be a non-empty string array' });
      } else {
        z = (layoutRaw.z as string[]).map(v => v.trim());
      }
    }
  }

  if (!Array.isArray(raw.areas) || raw.areas.length === 0) {
    issues.push({ code: 'empty-ui-input', path: `${path}.areas`, message: 'screen.areas must be a non-empty array' });
  }

  const allowedSources = normalizeDeclaredBindingSet(options.declaredBindings);
  const componentsByName = new Map<string, ParsedComponentTemplate>();
  const componentsById = new Map<string, ParsedComponentTemplate>();
  if (options.components) {
    for (const comp of Object.values(options.components)) {
      componentsByName.set(comp.name, comp);
      componentsById.set(comp.id, comp);
    }
  }

  const areas: ScreenAreaSpec[] = [];
  const screenBindings = new Set<string>();
  const emptyProps = new Set<string>();

  if (Array.isArray(raw.areas)) {
    for (let i = 0; i < raw.areas.length; i++) {
      const areaPath = `${path}.areas[${i}]`;
      const areaRaw = raw.areas[i];
      if (!isDict(areaRaw)) {
        issues.push({ code: 'invalid-template-structure', path: areaPath, message: 'screen area must be an object' });
        continue;
      }
      if (typeof areaRaw.use !== 'string' || !areaRaw.use.trim()) {
        issues.push({ code: 'unknown-primitive-type', path: `${areaPath}.use`, message: 'screen area requires a non-empty use target' });
        continue;
      }
      const use = areaRaw.use.trim();
      const targetComp = componentsById.get(use) ?? componentsByName.get(use);
      if (!targetComp && !PRIMITIVE_TAG_SET.has(use)) {
        issues.push({
          code: 'unknown-primitive-type',
          path: `${areaPath}.use`,
          message: `Area target '${use}' is neither a closed primitive nor a declared component`,
        });
      }

      if (areaRaw.emit !== undefined || areaRaw.onOpen !== undefined || areaRaw.autoEmit !== undefined || areaRaw.bypassHuman === true) {
        inspectActionForDecideBypass(areaRaw, use, 'onOpen', areaPath, issues);
      }

      const areaProps: Dict = isDict(areaRaw.props) ? { ...areaRaw.props } : {};
      for (const [pk, pv] of Object.entries(areaProps)) {
        if (typeof pv === 'string' && BIND_SCHEME_RE.test(pv.trim())) {
          validateBindingExpr(pv, `${areaPath}.props.${pk}`, allowedSources, emptyProps, screenBindings, issues);
        } else {
          inspectNestedBindAndAction(pv, use, pk, `${areaPath}.props.${pk}`, allowedSources, emptyProps, screenBindings, issues);
        }
      }

      let when: string | undefined;
      if (areaRaw.when !== undefined) {
        if (typeof areaRaw.when !== 'string' || !areaRaw.when.trim()) {
          issues.push({ code: 'undeclared-binding', path: `${areaPath}.when`, message: 'area.when must be a non-empty binding path' });
        } else {
          when = areaRaw.when.trim();
          validateBindingExpr(when, `${areaPath}.when`, allowedSources, emptyProps, screenBindings, issues);
        }
      }

      let mapSpec: Record<string, readonly unknown[]> | undefined;
      if (areaRaw.map !== undefined) {
        if (!isDict(areaRaw.map)) {
          issues.push({ code: 'invalid-template-structure', path: `${areaPath}.map`, message: 'area.map must be an object of prop -> array' });
        } else {
          mapSpec = {};
          for (const [mk, mv] of Object.entries(areaRaw.map)) {
            if (!Array.isArray(mv) || mv.length === 0) {
              issues.push({ code: 'invalid-template-structure', path: `${areaPath}.map.${mk}`, message: 'area.map values must be non-empty arrays' });
            } else {
              mapSpec[mk] = mv;
            }
          }
        }
      }

      const at = Array.isArray(areaRaw.at) && areaRaw.at.length === 2 && areaRaw.at.every(n => typeof n === 'number')
        ? [areaRaw.at[0] as number, areaRaw.at[1] as number] as const
        : undefined;
      const span = Array.isArray(areaRaw.span) && areaRaw.span.length === 2 && areaRaw.span.every(n => typeof n === 'number')
        ? [areaRaw.span[0] as number, areaRaw.span[1] as number] as const
        : undefined;
      const areaZ = typeof areaRaw.z === 'string' ? areaRaw.z.trim() : undefined;

      areas.push({
        ...(at ? { at } : {}),
        ...(span ? { span } : {}),
        ...(areaZ ? { z: areaZ } : {}),
        use,
        props: areaProps,
        ...(mapSpec ? { map: mapSpec } : {}),
        ...(when ? { when } : {}),
      });
    }
  }

  if (issues.length > 0 || !idInfo) {
    throw new UiTemplateLintError(issues);
  }

  return {
    id: idInfo.id,
    name: idInfo.name,
    version: idInfo.version,
    uses,
    layout: { cols, rows, z },
    areas,
  };
}

function substituteProps(value: unknown, props: Readonly<Record<string, unknown>>): unknown {
  if (typeof value === 'string') {
    return value.replace(PLACEHOLDER_RE, (full, key: string) => {
      if (!Object.hasOwn(props, key)) return full;
      const replacement = props[key];
      return replacement === undefined || replacement === null ? '' : String(replacement);
    });
  }
  if (Array.isArray(value)) return value.map(item => substituteProps(item, props));
  if (isDict(value)) {
    const next: Dict = {};
    for (const [k, v] of Object.entries(value)) {
      next[k] = substituteProps(v, props);
    }
    return next;
  }
  return value;
}

function collectResolvedBindings(node: UiNodeSpec, out: Set<string>): void {
  const inspect = (v: unknown): void => {
    if (typeof v === 'string' && BIND_SCHEME_RE.test(v.trim())) {
      const scheme = BIND_SCHEME_RE.exec(v.trim())![1]!.toLowerCase();
      if (BINDING_SOURCE_SET.has(scheme)) out.add(v.trim());
      return;
    }
    if (Array.isArray(v)) {
      for (const item of v) inspect(item);
      return;
    }
    if (isDict(v)) {
      if (typeof v.bind === 'string') inspect(v.bind);
      for (const nested of Object.values(v)) inspect(nested);
    }
  };
  inspect(node.config);
  if (node.chrome) inspect(node.chrome);
  if (node.interactions) inspect(node.interactions);
  for (const child of node.children) collectResolvedBindings(child, out);
}

function expandNodeWithProps(node: UiNodeSpec, props: Readonly<Record<string, unknown>>): UiNodeSpec {
  return {
    type: node.type,
    ...(node.id ? { id: String(substituteProps(node.id, props)) } : {}),
    config: substituteProps(node.config, props) as Readonly<Record<string, unknown>>,
    ...(node.chrome ? { chrome: substituteProps(node.chrome, props) as Readonly<Record<string, unknown>> } : {}),
    ...(node.motion ? { motion: substituteProps(node.motion, props) as Readonly<Record<string, unknown>> } : {}),
    ...(node.interactions ? { interactions: substituteProps(node.interactions, props) as Readonly<Record<string, unknown>> } : {}),
    children: node.children.map(child => expandNodeWithProps(child, props)),
  };
}

/**
 * Compile and validate a screen + component YAML bundle into the single canonical
 * `SurfaceOneReadModel` consumed by both `els` and `PWA`.
 */
export function buildSurfaceOneReadModel(bundle: UiTemplateBundleInput): SurfaceOneReadModel {
  if (!bundle || typeof bundle.screenYaml !== 'string' || !bundle.screenYaml.trim()) {
    throw new UiTemplateLintError([
      { code: 'empty-ui-input', path: 'ui.screen', message: 'Screen YAML template must not be empty' },
    ]);
  }

  const componentEntries = Object.entries(bundle.componentYamls ?? {}).sort(([a], [b]) => a.localeCompare(b));
  const components: Record<string, ParsedComponentTemplate> = {};
  const knownNames: string[] = [];

  // Two-pass parse: first collect component names so composite-in-composite references are recognized.
  for (const [key, yamlText] of componentEntries) {
    const parsed = parseAndLintComponentYaml(yamlText, {
      path: `components.${key}`,
      declaredBindings: bundle.declaredBindings,
      knownComponents: knownNames,
    });
    components[parsed.id] = parsed;
    knownNames.push(parsed.name, parsed.id);
  }

  const screen = parseAndLintScreenYaml(bundle.screenYaml, {
    path: `screens.${bundle.pluginId ?? 'default'}`,
    components,
    declaredBindings: bundle.declaredBindings,
  });

  const componentsByName = new Map<string, ParsedComponentTemplate>();
  const componentsById = new Map<string, ParsedComponentTemplate>();
  for (const comp of Object.values(components)) {
    componentsByName.set(comp.name, comp);
    componentsById.set(comp.id, comp);
  }

  const rawSnapshot = bundle.snapshot ?? {};
  const allBindings = new Set<string>();
  const allPrimitives = new Set<ElsUiPrimitiveTag>();
  const resolvedAreas: ResolvedScreenArea[] = [];

  for (let idx = 0; idx < screen.areas.length; idx++) {
    const area = screen.areas[idx]!;
    const comp = componentsById.get(area.use) ?? componentsByName.get(area.use);
    const mapEntries = area.map ? Object.entries(area.map) : [];
    const variants: Array<Record<string, unknown>> = [];

    if (mapEntries.length === 0) {
      variants.push({ ...area.props });
    } else {
      // Expand cartesian/single-key map (e.g. map: { symbol: [USDKRW, WTI, KOSPI] }).
      const [mapKey, mapValues] = mapEntries[0]!;
      for (const value of mapValues) {
        variants.push({ ...area.props, [mapKey]: value });
      }
    }

    for (let vIdx = 0; vIdx < variants.length; vIdx++) {
      const mergedProps: Record<string, unknown> = {};
      if (comp) {
        for (const [propName, propDef] of Object.entries(comp.props)) {
          if (propDef.default !== undefined) mergedProps[propName] = propDef.default;
        }
        for (const prim of comp.primitives) allPrimitives.add(prim);
      } else if (PRIMITIVE_TAG_SET.has(area.use)) {
        allPrimitives.add(area.use as ElsUiPrimitiveTag);
      }
      Object.assign(mergedProps, variants[vIdx]!);

      if (comp) {
        for (const [propName, propDef] of Object.entries(comp.props)) {
          if (propDef.required && (mergedProps[propName] === undefined || mergedProps[propName] === '')) {
            throw new UiTemplateLintError([{
              code: 'invalid-template-structure',
              path: `screen.areas[${idx}].props.${propName}`,
              message: `Component '${comp.id}' requires prop '${propName}'`,
            }]);
          }
        }
      }

      const tree: UiNodeSpec[] = comp
        ? comp.body.map(node => expandNodeWithProps(node, mergedProps))
        : [{ type: area.use, config: mergedProps, children: [] }];

      const areaBindings = new Set<string>();
      for (const node of tree) collectResolvedBindings(node, areaBindings);
      for (const value of Object.values(mergedProps)) {
        if (typeof value === 'string' && BIND_SCHEME_RE.test(value.trim())) {
          const scheme = BIND_SCHEME_RE.exec(value.trim())![1]!.toLowerCase();
          if (BINDING_SOURCE_SET.has(scheme)) areaBindings.add(value.trim());
        }
      }
      if (area.when) areaBindings.add(area.when);

      for (const b of areaBindings) allBindings.add(b);

      const visible = area.when ? rawSnapshot[area.when] !== undefined && rawSnapshot[area.when] !== null : true;
      resolvedAreas.push({
        key: variants.length > 1 ? `${area.use}#${idx}.${vIdx}` : `${area.use}#${idx}`,
        use: area.use,
        componentId: comp ? comp.id : area.use,
        ...(area.at ? { at: area.at } : {}),
        ...(area.span ? { span: area.span } : {}),
        z: area.z ?? screen.layout.z[0] ?? 'base',
        props: mergedProps,
        ...(area.when ? { when: area.when } : {}),
        visible,
        tree,
        bindings: [...areaBindings].sort(),
      });
    }
  }

  const sortedBindings = [...allBindings].sort();
  const snapshot: Record<string, unknown> = {};
  for (const path of sortedBindings) {
    // ELS-UI-YAML §5: missing binding source renders '—' rather than failing the entire screen.
    snapshot[path] = Object.hasOwn(rawSnapshot, path) && rawSnapshot[path] !== undefined ? rawSnapshot[path] : '—';
  }

  const templateHash = canonicalTemplateHash({
    schemaVersion: SURFACE_ONE_READ_MODEL_SCHEMA,
    screen,
    components,
  });

  return {
    schemaVersion: SURFACE_ONE_READ_MODEL_SCHEMA,
    templateId: screen.id,
    templateHash,
    ...(bundle.pluginId ? { pluginId: bundle.pluginId } : {}),
    screen,
    components,
    layout: screen.layout,
    areas: resolvedAreas,
    bindings: sortedBindings,
    primitives: [...allPrimitives].sort(),
    snapshot,
    events: bundle.events ? [...bundle.events] : [],
  };
}
