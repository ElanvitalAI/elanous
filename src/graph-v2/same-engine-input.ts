import { isOldFormLiteralInput } from './input-bindings.js';
import { canonicalGraphJson, parseGraphTemplateYaml } from '../self-implement/graph-yaml.js';
import { lowerGraphV2 } from './lower.js';
import { parse, stringify } from 'yaml';
import { graphV2DataObserveMode } from './data-observe.js';

export interface EngineInputDifference {
  readonly path: string;
  readonly oldValue?: unknown;
  readonly weaveValue?: unknown;
  readonly message?: string;
}

/** The runner reads a node without `recipe` as `recipe: none` (runner.ts). The comparison reads the old form in the same way.
 *  A text that is already Weave is lowered by the same lowerer as the moved text, so both sides are the template the engine gets. */
export function parseOldForm(text: string, label: string, options: { readonly trustedRecipes?: boolean } = {}): ReturnType<typeof parseGraphTemplateYaml> {
  let doc: unknown;
  try { doc = parse(text); } catch { return parseGraphTemplateYaml(text, label); }
  if (doc && typeof doc === 'object' && (doc as { apiVersion?: unknown }).apiVersion === 'elanous.dev/graph/v2' && options.trustedRecipes)
    return lowerGraphV2(text, { label, warnUnknownWords: true, trustedRecipes: true });
  const nodes = doc && typeof doc === 'object' ? (doc as { nodes?: unknown }).nodes : undefined;
  if (!Array.isArray(nodes)) return parseGraphTemplateYaml(text, label);
  return parseGraphTemplateYaml(stringify({ ...(doc as object), nodes: nodes.map(node =>
    node && typeof node === 'object' && !Array.isArray(node) && !('recipe' in node) ? { ...node, recipe: 'none' } : node) }), label);
}

// v2 is a source declaration, not runner input. The numeric IR version is still compared.
// lowerGraphV2 injects nodes[].input.type for its source type; a legacy-declared type is never ignored.
export function sameEngineInput(oldText: string, weaveText: string, options: { readonly trustedRecipes?: boolean; readonly ignoreValidationErrors?: boolean } = {}): EngineInputDifference[] {
  const old = parseOldForm(oldText, '<old>', { trustedRecipes: options.trustedRecipes });
  // A word the engine does not carry is a difference like any other here, so the rest is still compared. A graph that is written is refused for it.
  const loweredWeave = lowerGraphV2(weaveText, { label: '<weave>', warnUnknownWords: true, trustedRecipes: options.trustedRecipes });
  // Operations graphs may intentionally carry recipes/policies that are checked by a
  // separate gate. Their engine-input proof still needs the parsed document.
  const weave = options.ignoreValidationErrors && !loweredWeave.template && loweredWeave.oldForm
    ? parseOldForm(stringify(loweredWeave.oldForm), '<weave>', { trustedRecipes: options.trustedRecipes })
    : loweredWeave;
  const errors: EngineInputDifference[] = options.ignoreValidationErrors ? [] : [
    ...old.errors.map(issue => ({ path: issue.path, message: issue.message })),
    ...weave.errors.map(issue => ({ path: issue.path, message: issue.message })),
  ];
  if (!old.template || !weave.template) {
    // No raw YAML comparison stands in for the engine input: a side with no template is a difference.
    const missing = [...(old.template ? [] : ['old']), ...(weave.template ? [] : ['weave'])].join('+');
    return errors.length ? errors : [{ path: '<root>', message: `no engine input could be built (${missing})` }];
  }
  const differences: EngineInputDifference[] = [...errors];
  const walk = (a: unknown, b: unknown, path: string): void => {
    if (Object.is(a, b)) return;
    if (path === 'v2') return;
    if ((Array.isArray(a) || a === undefined) && (Array.isArray(b) || b === undefined) && (Array.isArray(a) || Array.isArray(b))) {
      const left = Array.isArray(a) ? a : [];
      const right = Array.isArray(b) ? b : [];
      if (!left.length && !right.length && (a === undefined || b === undefined))   // an empty list is not the same as none
        differences.push({ path, oldValue: a, weaveValue: b });
      for (let i = 0; i < Math.max(left.length, right.length); i++) walk(left[i], right[i], `${path}[${i}]`);
      return;
    }
    const object = (v: unknown): v is Record<string, unknown> => v !== null && typeof v === 'object' && !Array.isArray(v);
    if ((object(a) || a === undefined) && (object(b) || b === undefined) && (object(a) || object(b))) {
      const left = object(a) ? a : {};
      const right = object(b) ? b : {};
      const keys = new Set([...Object.keys(left), ...Object.keys(right)]);
      if (keys.size === 0) {
        if (a === undefined || b === undefined) differences.push({ path, oldValue: a, weaveValue: b });
        return;
      }
      for (const key of keys) {
        if (/^nodes\[\d+\]\.input$/.test(path) && !options.trustedRecipes && key === 'type' && !Object.hasOwn(left, key)) continue;
        walk(left[key], right[key], path ? `${path}.${key}` : key);
      }
      return;
    }
    differences.push({ path, oldValue: a, weaveValue: b });
  };
  walk(old.template, weave.template, '');
  if (options.trustedRecipes && !differences.length) {
    // v2 is a source declaration, not runner input; numeric IR version stays in template.version.
    const stripV2 = (template: NonNullable<typeof old.template>) => {
      const { v2: _v2, ...rest } = template;
      return rest;
    };
    if (canonicalGraphJson(stripV2(old.template)) !== canonicalGraphJson(stripV2(weave.template))) {
      differences.push({ path: '<canonical>', message: 'canonical engine JSON bytes differ' });
    }
  }
  // Where the runner itself treats a Weave graph in another way, the same template is not yet the same run.
  if (weave.template.v2?.cap !== 'L3') differences.push({ path: 'v2.cap', message: 'an old graph has no upper limit of its own: say cap: L3' });
  const bound = (value: unknown): boolean => typeof value === 'string' ? value.startsWith('$')
    : !!value && typeof value === 'object' && Object.values(value).some(bound);
  old.template.nodes.forEach((node, i) => {
    // Only a handler or a command gets its input unbound in the old form. A child call, a capability and a kit step bind it in both forms.
    if (node.recipe !== 'none' && node.kind !== 'capability' && node.call === undefined && bound(node.input) && !isOldFormLiteralInput(weave.template!.nodes[i]?.input)) differences.push({ path: `nodes[${i}].input`, message: 'the runner replaces a value that begins with $ in Weave only' });
    if (node.kind === 'memory') differences.push({ path: `nodes[${i}].memory`, message: 'Weave keeps the memory of a node under another version' });
    if (node.kind === 'observe' && node.recipe === 'none' && graphV2DataObserveMode(node.input)) differences.push({ path: `nodes[${i}].kind`, message: 'Weave runs this observe step as a data step' });
  });
  return differences;
}
