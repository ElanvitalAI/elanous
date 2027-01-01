import { existsSync, readFileSync, realpathSync } from 'node:fs';
import { dirname, isAbsolute, join, relative, resolve } from 'node:path';
import { parse as parseYaml } from 'yaml';
import { loadPluginManifestFromDir, type PluginManifest } from '../plugins/core/manifest.js';
import { parseGraphTemplateYaml, type GraphTemplateSpec } from '../self-implement/graph-yaml.js';
import { graphInternalReferenceIssues, lowerGraphV2 } from '../graph-v2/lower.js';
import { createGraphUnitResolver } from '../self-implement/graph-unit-resolver.js';
import { inOurGraphs } from './open-parts.js';
import { shippedGraphFile } from './shipped-graph.js';
import type { GraphManifestForbidDeclaration } from '../graph-v2/policy-manifest.js';
import { debug } from '../debug/log.js';
import { effectiveInstanceRoot } from '../instance/resolve.js';
import { getUserConfig } from '../user-config.js';
import {
  freezeGraphCapabilityVocabularyEntries,
  graphCapabilityVocabularyDigest,
  parseGraphCapabilityVocabularyEntries,
  type GraphCapabilityVocabularyEntry,
} from './capabilities.js';

export interface GraphManifestDeclaration {
  graphId: string;
  purpose: string;
  allow: {
    recipes: string[];
    skills: string[];
    domainPacks: string[];
    capabilities?: string[];
    mcp?: string[];
    maxSideEffects?: 'none' | 'write' | 'spawn';
  };
  forbid?: GraphManifestForbidDeclaration;
  policy?: Record<string, unknown>;
  hitl: string[];
  observe?: { categories: string[] };
  disclaimers?: string[];
  /** Reviewed capability vocabulary pinned to one edition; gates `requires` when declared. */
  capabilityVocabulary?: { entries: readonly GraphCapabilityVocabularyEntry[]; digest: string };
  [key: string]: unknown;
}

const EDGE_KEYS = new Set(['from', 'to', 'on', 'map', 'branches', 'join', 'warning_branches', 'fallback', 'observed', 'when']);
const POLICY_TYPES = new Set(['string', 'enum', 'enum[]', 'int', 'number', 'boolean', 'glob[]', 'versions', 'accept-item[]', 'ref']);

function stringList(value: unknown, label: string): string[] {
  if (!Array.isArray(value) || !value.every(item => typeof item === 'string' && item.trim().length > 0)) {
    throw new Error(`${label} must be a string array`);
  }
  if (new Set(value).size !== value.length) throw new Error(`${label} must not contain duplicates`);
  return value as string[];
}

function policyDefaultMatches(type: string, value: unknown, definition: Record<string, unknown>): boolean {
  const choices = Array.isArray(definition.values) ? definition.values : definition.bounds;
  switch (type) {
    case 'string': case 'ref': return typeof value === 'string';
    case 'enum': return typeof value === 'string' && Array.isArray(choices) && choices.includes(value);
    case 'enum[]': return Array.isArray(value) && value.every(item => typeof item === 'string') &&
      Array.isArray(choices) && value.every(item => choices.includes(item));
    case 'int': case 'versions':
      return typeof value === 'number' && Number.isSafeInteger(value) &&
        (!Array.isArray(definition.bounds) || (typeof definition.bounds[0] === 'number' && typeof definition.bounds[1] === 'number' &&
          value >= definition.bounds[0] && value <= definition.bounds[1]));
    case 'number':
      return typeof value === 'number' && Number.isFinite(value) &&
        (!Array.isArray(definition.bounds) || (typeof definition.bounds[0] === 'number' && typeof definition.bounds[1] === 'number' &&
          value >= definition.bounds[0] && value <= definition.bounds[1]));
    case 'boolean': return typeof value === 'boolean';
    case 'glob[]': return Array.isArray(value) && value.every(item => typeof item === 'string');
    case 'accept-item[]': return Array.isArray(value) && value.every(item => item !== null && typeof item === 'object' && !Array.isArray(item));
    default: return false;
  }
}

function validatePolicy(policyValue: unknown, graphId: string): Record<string, unknown> {
  const policy = policyValue === undefined ? {} : record(policyValue, `graphManifests.${graphId}.policy`);
  for (const [key, value] of Object.entries(policy)) {
    const definition = record(value, `graphManifests.${graphId}.policy.${key}`);
    const type = definition.type;
    if (typeof type !== 'string' || !POLICY_TYPES.has(type)) throw new Error(`graphManifests.${graphId}.policy.${key}.type is unsupported`);
    if (!Object.hasOwn(definition, 'default') || !policyDefaultMatches(type, definition.default, definition)) {
      throw new Error(`graphManifests.${graphId}.policy.${key}.default does not match ${type}`);
    }
    if (definition.bounds !== undefined && !Array.isArray(definition.bounds) &&
      (definition.bounds === null || typeof definition.bounds !== 'object')) {
      throw new Error(`graphManifests.${graphId}.policy.${key}.bounds must be an array or object`);
    }
  }
  return policy;
}

function collectPolicyReferences(value: unknown, out: Set<string>): void {
  if (typeof value === 'string') {
    for (const match of value.matchAll(/\$policy\.([A-Za-z0-9_.-]+)/g)) out.add(match[1]!);
  } else if (Array.isArray(value)) {
    for (const item of value) collectPolicyReferences(item, out);
  } else if (value && typeof value === 'object') {
    for (const item of Object.values(value)) collectPolicyReferences(item, out);
  }
}

function validateEdgeVocabulary(rawGraph: unknown, graphId: string): void {
  const document = record(rawGraph, `graph ${graphId}`);
  if (!Array.isArray(document.edges)) throw new Error(`graph ${graphId}.edges must be an array`);
  for (const [index, rawEdge] of document.edges.entries()) {
    const edge = record(rawEdge, `graph ${graphId}.edges[${index}]`);
    for (const key of Object.keys(edge)) {
      if (!EDGE_KEYS.has(key)) throw new Error(`graph ${graphId}.edges[${index}] uses unsupported edge vocabulary: ${key}`);
    }
  }
}

function skillPatternMatches(pattern: string, skill: string): boolean {
  if (pattern === skill || pattern === '*') return true;
  if (pattern.endsWith('/*')) {
    const prefix = pattern.slice(0, -1);
    return skill.startsWith(prefix);
  }
  return false;
}

/** Enforce manifest allow/forbid skill boundaries (deny overrides allow). */
export function assertGraphManifestSkillAllowed(manifest: GraphManifestDeclaration, skill: string): void {
  const forbiddenSkills = manifest.forbid?.skills ?? [];
  if (forbiddenSkills.some(pattern => skillPatternMatches(pattern, skill))) {
    throw new Error(`graph.manifest-denied: skill ${skill} is forbidden`);
  }
  if (manifest.allow.skills.length > 0 && !manifest.allow.skills.some(pattern => skillPatternMatches(pattern, skill))) {
    throw new Error(`graph.manifest-denied: skill ${skill}`);
  }
}

/** Use the same check for initial nodes and nodes appended while a run is active. */
export function assertGraphManifestRecipeAllowed(manifest: GraphManifestDeclaration, recipe: string,
  recipeIds: ReadonlySet<string> = new Set(), requires?: string,
  node?: Pick<GraphTemplateSpec['nodes'][number], 'nodeId' | 'kind'>): void {
  const forbiddenCapabilities = manifest.forbid?.capabilities ?? [];
  const forbiddenRecipes = manifest.forbid?.recipes ?? [];
  if (requires && (forbiddenCapabilities.includes(requires) || forbiddenCapabilities.includes(requires.split('.')[0]!))) {
    throw new Error(`graph.manifest-denied: capability ${requires} is forbidden`);
  }
  if (recipe.startsWith('cap:') && forbiddenCapabilities.includes(recipe.slice(4))) {
    throw new Error(`graph.manifest-denied: capability ${recipe.slice(4)} is forbidden`);
  }
  if (forbiddenRecipes.includes(recipe) || (recipe.startsWith('cmd:') && forbiddenRecipes.includes(recipe.slice(4)))) {
    throw new Error(`graph.manifest-denied: recipe ${recipe} is forbidden`);
  }
  if (requires && manifest.capabilityVocabulary) {
    // GRAPH-VOCAB-DYNAMIC: a pinned, reviewed vocabulary replaces the plain name list
    // for contract nodes — the exact contract id must be approved in the pinned edition.
    const entry = manifest.capabilityVocabulary.entries.find((item) => item.id === requires);
    if (!entry) throw new Error(`graph.manifest-denied: capability ${requires} is outside the pinned capability vocabulary`);
    if (entry.status !== 'approved') throw new Error(`graph.manifest-denied: capability ${requires} is ${entry.status}, not approved`);
  } else if (requires && !manifest.allow.capabilities?.includes(requires.split('.')[0]!)) {
    throw new Error(`graph.manifest-denied: capability ${requires}`);
  }
  if (recipe.startsWith('hitl:')) {
    if (node?.kind === 'hitl' && manifest.hitl.includes(node.nodeId) && /^hitl:[a-z][a-z0-9-]*$/.test(recipe)) return;
    throw new Error(`graph.manifest-denied: HITL binding needs a declared node: ${recipe}`);
  }
  if (recipe.startsWith('cap:')) {
    if (manifest.allow.capabilities?.includes(recipe.slice(4))) return;
    throw new Error(`graph.manifest-denied: capability ${recipe.slice(4)}`);
  }
  if (recipe === 'none' || recipe.startsWith('approval:')) return;
  if (manifest.allow.recipes.includes(recipe)) return;
  if (recipe.startsWith('cmd:') && manifest.allow.recipes.includes(recipe.slice(4))) return;
  if (recipe.startsWith('cmd:') && manifest.allow.recipes.includes('cmd:*@./recipes.yaml') && recipeIds.has(recipe.slice(4))) return;
  throw new Error(`graph.manifest-denied: recipe ${recipe}`);
}

/** Validate the graph that will execute, not only the file used to discover its manifest. */
export function assertGraphManifestTemplate(manifest: GraphManifestDeclaration, template: GraphTemplateSpec): void {
  if (template.graphId !== manifest.graphId) throw new Error(`graph.manifest-denied: graph_id ${template.graphId}`);
  const hitlNodes = template.nodes.filter(node => node.kind === 'hitl').map(node => node.nodeId);
  if (hitlNodes.length !== manifest.hitl.length || hitlNodes.some(node => !manifest.hitl.includes(node))) {
    throw new Error(`graphManifests.${manifest.graphId}.hitl differs from executable graph hitl nodes`);
  }
  for (const node of template.nodes) {
    const inputObj = node.input && typeof node.input === 'object' && !Array.isArray(node.input)
      ? (node.input as Record<string, unknown>)
      : undefined;
    if (typeof inputObj?.skill === 'string' && inputObj.skill.trim().length > 0) {
      assertGraphManifestSkillAllowed(manifest, inputObj.skill);
    }
  }
}

function graphRecipeIds(root: string, file: string): Set<string> {
  const recipeFile = graphFile(root, relative(root, join(dirname(file), 'recipes.yaml')));
  const recipes = parseYaml(readFileSync(recipeFile, 'utf8')) as unknown;
  if (!recipes || typeof recipes !== 'object' || Array.isArray(recipes)) throw new Error(`invalid recipes for ${file}`);
  return new Set(Object.keys(recipes));
}

export interface LoadedGraphPlugin {
  plugin: PluginManifest;
  graphs: Record<string, { file: string; template: GraphTemplateSpec; manifest: GraphManifestDeclaration }>;
}

function record(value: unknown, label: string): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error(`${label} must be an object`);
  return value as Record<string, unknown>;
}

/** Resolve a graph asset inside its plugin root, including symlink targets. */
function graphFile(root: string, asset: string): string {
  if (isAbsolute(asset)) throw new Error(`graph asset escapes plugin root: ${asset}`);
  const candidate = resolve(root, asset);
  const lexical = relative(root, candidate);
  if (lexical === '..' || lexical.startsWith('../') || isAbsolute(lexical)) {
    throw new Error(`graph asset escapes plugin root: ${asset}`);
  }
  const file = realpathSync(candidate);
  const actual = relative(realpathSync(root), file);
  if (actual === '..' || actual.startsWith('../') || isAbsolute(actual)) {
    throw new Error(`graph asset escapes plugin root through symlink: ${asset}`);
  }
  return file;
}

const CAPABILITY_VOCABULARY_FILE = 'capability-vocabulary.json';

/**
 * The reviewed vocabulary catalog is host-owned: `graph.vocabularyCatalog` in the host config, else
 * <state>/graph/capability-vocabulary.json. A plugin manifest can only pin a digest; it can never name
 * or place the catalog, and nothing is discovered by walking up from the plugin root.
 */
function graphVocabularyCatalogPath(): string {
  return getUserConfig().graph?.vocabularyCatalog ?? join(effectiveInstanceRoot(), 'graph', CAPABILITY_VOCABULARY_FILE);
}

function loadPinnedCapabilityVocabulary(
  pluginRoot: string,
  pinnedDigest: string,
): { entries: readonly GraphCapabilityVocabularyEntry[]; digest: string } {
  const file = graphVocabularyCatalogPath();
  const refuse = (reason: string, message: string): never => {
    debug.log('graph.manifest', 'vocabulary-refused', { reason, plugin: pluginRoot, catalog: file }, { level: 'warn' });
    throw new Error(message);
  };
  let real = '';
  try { real = realpathSync(file); }
  catch { refuse('catalog-missing', `graph.manifest-denied: the host capability vocabulary catalog is missing: ${file}`); }
  const inside = relative(pluginRoot, real);
  if (!inside.startsWith('..') && !isAbsolute(inside))
    refuse('catalog-inside-plugin', 'graph.manifest-denied: the host capability vocabulary catalog must not live inside a plugin');
  let catalog: Record<string, unknown> = {};
  try { catalog = record(JSON.parse(readFileSync(real, 'utf8')), file); }
  catch { refuse('catalog-unreadable', `graph.manifest-denied: the host capability vocabulary catalog is unreadable: ${file}`); }
  for (const key of Object.keys(catalog)) {
    if (key !== 'entries' && key !== 'digest') refuse('catalog-shape', `${CAPABILITY_VOCABULARY_FILE} uses unsupported key: ${key}`);
  }
  const entries = parseGraphCapabilityVocabularyEntries(catalog.entries, `${CAPABILITY_VOCABULARY_FILE} entries`);
  if (typeof catalog.digest !== 'string' || !/^[0-9a-f]{64}$/.test(catalog.digest))
    refuse('catalog-shape', `${CAPABILITY_VOCABULARY_FILE} digest must be a sha256 hex digest`);
  if (graphCapabilityVocabularyDigest(entries) !== catalog.digest)
    refuse('catalog-tampered', 'graph.manifest-denied: capability vocabulary edition digest does not match its entries');
  if (catalog.digest !== pinnedDigest)
    refuse('edition-mismatch', `graph.manifest-denied: plugin pins capability vocabulary edition ${pinnedDigest.slice(0, 12)} but the host catalog edition is ${String(catalog.digest).slice(0, 12)}`);
  return { entries: freezeGraphCapabilityVocabularyEntries(entries), digest: catalog.digest as string };
}

/** Load any declared graph plugin; graph IDs come from YAML, not filenames or a release-only registry. */
export function loadGraphPluginFromDir(pluginDir: string, options: { readonly beforePublish?: boolean } = {}): LoadedGraphPlugin {
  const root = realpathSync(pluginDir);
  const manifestPath = graphFile(root, 'plugin.json');
  const raw = record(JSON.parse(readFileSync(manifestPath, 'utf8')), manifestPath);
  const plugin = loadPluginManifestFromDir(root, {
    id: typeof raw.name === 'string' ? raw.name : 'graph-plugin',
  }).manifest;
  const extension = record(record(raw.extensions, 'extensions')['ai.elanous'], 'extensions["ai.elanous"]');
  const capabilities = stringList(extension.capabilities ?? [], 'extensions["ai.elanous"].capabilities');
  // GRAPH-VOCAB-DYNAMIC: a plugin may only PIN a review-owned edition digest. Vocabulary
  // entries (approvals, reviewers, contracts) are never plugin-authorable — they resolve
  // only from the host-configured catalog, so a plugin cannot self-approve a name.
  const capabilityVocabulary = extension.capabilityVocabulary === undefined ? undefined : (() => {
    const declaration = record(extension.capabilityVocabulary, 'extensions["ai.elanous"].capabilityVocabulary');
    for (const key of Object.keys(declaration)) {
      if (key !== 'digest') throw new Error('extensions["ai.elanous"].capabilityVocabulary must pin an edition digest; entries are review-owned');
    }
    if (typeof declaration.digest !== 'string' || !/^[0-9a-f]{64}$/.test(declaration.digest))
      throw new Error('extensions["ai.elanous"].capabilityVocabulary.digest must be a sha256 hex digest');
    return loadPinnedCapabilityVocabulary(root, declaration.digest);
  })();
  const declarations = extension.graphManifests === undefined || extension.graphManifests === null
    ? {}
    : record(extension.graphManifests, 'extensions["ai.elanous"].graphManifests');
  const assets = plugin.contributes.graphs ?? [];
  if (assets.length === 0) throw new Error(`graph plugin declares no graphs: ${manifestPath}`);
  const graphs: LoadedGraphPlugin['graphs'] = Object.create(null) as LoadedGraphPlugin['graphs'];
  for (const asset of assets) {
    const file = graphFile(root, asset);
    const source = readFileSync(file, 'utf8');
    const rawGraph = parseYaml(source) as unknown;
    const v2 = rawGraph && typeof rawGraph === 'object' && !Array.isArray(rawGraph)
      && (rawGraph as Record<string, unknown>).apiVersion === 'elanous.dev/graph/v2';
    const v2Lowered = v2 ? lowerGraphV2(source, { ...savedOrOurs(file, source), warnUnknownWords: !options.beforePublish }) : undefined;
    const executable = v2Lowered ?? parseGraphTemplateYaml(source, file);
    if (v2 && executable.template && !savedOrOurs(file, source).trustedRecipes) assertUntrustedUnitReferences(executable.template, file);
    if (!executable.template || executable.errors.length > 0) {
      throw new Error(`invalid graph ${file}: ${executable.errors.map(issue => `${issue.path}: ${issue.message}`).join('; ')}`);
    }
    const template = executable.template;
    const id = template.graphId;
    if (graphs[id]) throw new Error(`duplicate graph_id '${id}' in ${manifestPath}`);
    const loweredManifest = v2Lowered?.manifest;
    let graphManifest: GraphManifestDeclaration;
    if (declarations[id] === undefined && loweredManifest) {
      const effectiveCapabilities = loweredManifest.allow.capabilities
        ? (capabilities.length > 0
            ? loweredManifest.allow.capabilities.filter(cap => capabilities.includes(cap))
            : loweredManifest.allow.capabilities)
        : capabilities;
      const policy = validatePolicy(loweredManifest.policy, id);
      graphManifest = {
        graphId: id,
        purpose: loweredManifest.purpose,
        allow: {
          recipes: loweredManifest.allow.recipes,
          skills: loweredManifest.allow.skills,
          domainPacks: loweredManifest.allow.domainPacks,
          capabilities: effectiveCapabilities,
          ...(loweredManifest.allow.mcp ? { mcp: loweredManifest.allow.mcp } : {}),
          ...(loweredManifest.allow.maxSideEffects ? { maxSideEffects: loweredManifest.allow.maxSideEffects } : {}),
        },
        ...(loweredManifest.forbid ? { forbid: loweredManifest.forbid } : {}),
        policy,
        hitl: loweredManifest.hitl,
        ...(loweredManifest.observe ? { observe: loweredManifest.observe } : {}),
        ...(loweredManifest.disclaimers ? { disclaimers: loweredManifest.disclaimers } : {}),
        ...(capabilityVocabulary ? { capabilityVocabulary } : {}),
      };
    } else {
      const declaration = record(declarations[id], `graphManifests.${id}`);
      if (typeof declaration.purpose !== 'string' || !declaration.purpose.trim()) {
        throw new Error(`graphManifests.${id}.purpose must be a nonempty string`);
      }
      const allow = record(declaration.allow, `graphManifests.${id}.allow`);
      const recipes = stringList(allow.recipes, `graphManifests.${id}.allow.recipes`);
      const skills = stringList(allow.skills ?? [], `graphManifests.${id}.allow.skills`);
      const domainPacks = stringList(allow.domainPacks ?? [], `graphManifests.${id}.allow.domainPacks`);
      const maxSideEffects = allow.maxSideEffects;
      if (maxSideEffects !== undefined && !['none', 'write', 'spawn'].includes(String(maxSideEffects))) {
        throw new Error(`graphManifests.${id}.allow.maxSideEffects is unsupported`);
      }
      const hitl = stringList(declaration.hitl, `graphManifests.${id}.hitl`);
      const mergedRawPolicy = loweredManifest
        ? { ...loweredManifest.policy, ...(declaration.policy ? record(declaration.policy, `graphManifests.${id}.policy`) : {}) }
        : declaration.policy;
      const policy = validatePolicy(mergedRawPolicy, id);
      const observe = declaration.observe === undefined ? undefined : record(declaration.observe, `graphManifests.${id}.observe`);
      const categories = observe === undefined ? undefined : stringList(observe.categories, `graphManifests.${id}.observe.categories`);
      const declForbid = declaration.forbid === undefined ? undefined : record(declaration.forbid, `graphManifests.${id}.forbid`);
      const forbidRecipes = [...new Set([
        ...(declForbid?.recipes ? stringList(declForbid.recipes, `graphManifests.${id}.forbid.recipes`) : []),
        ...(loweredManifest?.forbid?.recipes ?? []),
      ])];
      const forbidSkills = [...new Set([
        ...(declForbid?.skills ? stringList(declForbid.skills, `graphManifests.${id}.forbid.skills`) : []),
        ...(loweredManifest?.forbid?.skills ?? []),
      ])];
      const forbidCapabilities = [...new Set([
        ...(declForbid?.capabilities ? stringList(declForbid.capabilities, `graphManifests.${id}.forbid.capabilities`) : []),
        ...(loweredManifest?.forbid?.capabilities ?? []),
      ])];
      const mergedForbid: GraphManifestForbidDeclaration | undefined =
        forbidRecipes.length > 0 || forbidSkills.length > 0 || forbidCapabilities.length > 0
          ? {
              ...(forbidRecipes.length > 0 ? { recipes: forbidRecipes } : {}),
              ...(forbidSkills.length > 0 ? { skills: forbidSkills } : {}),
              ...(forbidCapabilities.length > 0 ? { capabilities: forbidCapabilities } : {}),
            }
          : undefined;
      graphManifest = {
        ...declaration,
        graphId: id,
        purpose: declaration.purpose,
        allow: { recipes, skills, domainPacks, capabilities, ...(maxSideEffects ? { maxSideEffects: maxSideEffects as 'none' | 'write' | 'spawn' } : {}) },
        ...(mergedForbid ? { forbid: mergedForbid } : {}),
        policy,
        hitl,
        ...(categories ? { observe: { categories } } : {}),
        ...(capabilityVocabulary ? { capabilityVocabulary } : {}),
      };
    }
    if (!v2) validateEdgeVocabulary(rawGraph, id);
    const policy = graphManifest.policy ?? {};
    const hitl = graphManifest.hitl;
    const recipes = graphManifest.allow.recipes;
    const policyRefs = new Set<string>();
    collectPolicyReferences(rawGraph, policyRefs);
    for (const reference of policyRefs) {
      if (!Object.hasOwn(policy, reference)) throw new Error(`graph ${id} references undeclared policy key: ${reference}`);
    }
    const hitlNodes = template.nodes.filter(node => node.kind === 'hitl').map(node => node.nodeId);
    if (new Set(hitl).size !== hitl.length ||
      hitlNodes.length !== hitl.length || hitlNodes.some(node => !hitl.includes(node))) {
      throw new Error(`graphManifests.${id}.hitl differs from graph hitl nodes`);
    }
    assertGraphManifestTemplate(graphManifest, template);
    const recipeIds = recipes.includes('cmd:*@./recipes.yaml') ? graphRecipeIds(root, file) : new Set<string>();
    for (const node of template.nodes) assertGraphManifestRecipeAllowed(graphManifest, node.recipe, recipeIds, node.requires, node);
    graphs[id] = { file, template, manifest: graphManifest };
  }
  for (const id of Object.keys(declarations)) {
    if (!graphs[id]) throw new Error(`graphManifests.${id} has no declared graph asset`);
  }
  return { plugin, graphs };
}

/** This loader only reads the limits of a graph; it runs nothing. In our graphs/ recipes are known words. Elsewhere an old saved
 *  graph with an unknown word keeps its limits and goes on running. Whether a recipe may RUN is decided by the runner alone. */
function savedOrOurs(file: string, source: string): { label: string; trustedRecipes: boolean; warnUnknownWords: boolean } {
  const ours = shippedGraphFile(file, source) !== undefined;
  return { label: file, trustedRecipes: ours, warnUnknownWords: !ours };
}

/** Check the same recursively resolved unit tree the runner will use, before any node executes. */
export function assertUntrustedUnitReferences(template: GraphTemplateSpec, file: string): void {
  const resolveUnit = createGraphUnitResolver();
  const visited = new Set<string>();
  const visit = (graph: GraphTemplateSpec, path: string): void => {
    for (const node of graph.nodes) {
      if (node.kind !== 'subgraph' || !node.call) continue;
      if (node.call.startsWith('organ:') || node.call.startsWith('elan:') || node.call.startsWith('union:')) continue;
      const unit = resolveUnit(node.call, path);
      if ('organ' in unit || 'elan' in unit) continue;
      const identity = `${unit.path}\0${unit.hash}`;
      if (visited.has(identity)) continue;
      visited.add(identity);
      if (!inOurGraphs(unit.path)) {
        const source = unit.source ?? readFileSync(unit.path, 'utf8');
        const issues = graphInternalReferenceIssues(parseYaml(source), unit.path);
        if (issues.length) throw new Error(`invalid graph unit: ${issues.map(issue => `${issue.path}: ${issue.message}`).join('; ')}`);
      }
      visit(unit.template, unit.path);
    }
  };
  visit(template, file);
}

/** Existing graphs without a graph manifest remain valid during the 0.3.8 transition. */
/** `releaseGraph`: the runner found this very file and text to be the release commit's graph in the release checkout (releaseCheckoutFile). */
export function loadGraphManifestForFile(graphPath: string, graphId: string, missingSnapshotSource?: string, releaseGraph = false): GraphManifestDeclaration | undefined {
  const file = missingSnapshotSource !== undefined && !existsSync(graphPath) ? resolve(graphPath) : realpathSync(graphPath);
  let root = dirname(file);
  while (true) {
    const path = join(root, 'plugin.json');
    if (existsSync(path)) {
      const raw = record(JSON.parse(readFileSync(path, 'utf8')), path);
      const extensionsValue = raw.extensions;
      // The nearest plugin.json establishes ownership. A legacy/null declaration
      // stays on the transition path and must not inherit an ancestor plugin's policy.
      if (extensionsValue === undefined || extensionsValue === null) return undefined;
      const extensions = record(extensionsValue, 'extensions');
      const extensionValue = extensions['ai.elanous'];
      if (extensionValue === undefined || extensionValue === null) return undefined;
      const extension = record(extensionValue, 'extensions["ai.elanous"]');
      const declarations = extension.graphManifests;
      if (declarations === undefined || declarations === null) break;
      const loaded = loadGraphPluginFromDir(root);
      const declared = Object.values(loaded.graphs).find(graph => graph.file === file);
      if (!declared) throw new Error(`graph.manifest-denied: undeclared graph asset ${file}`);
      if (declared.template.graphId !== graphId) throw new Error(`graph.manifest-denied: graph_id ${graphId}`);
      return declared.manifest;
    }
    const parent = dirname(root);
    if (parent === root) break;
    root = parent;
  }
  const source = missingSnapshotSource !== undefined && !existsSync(file) ? missingSnapshotSource : readFileSync(file, 'utf8');
  const rawGraph = parseYaml(source) as unknown;
  const v2 = rawGraph && typeof rawGraph === 'object' && !Array.isArray(rawGraph)
    && (rawGraph as Record<string, unknown>).apiVersion === 'elanous.dev/graph/v2';
  if (v2) {
    const lowered = lowerGraphV2(source, releaseGraph ? { label: file, trustedRecipes: true, warnUnknownWords: false } : savedOrOurs(file, source));
    if (lowered.errors.length > 0 || !lowered.template) {
      throw new Error(`invalid graph ${file}: ${lowered.errors.map(issue => `${issue.path}: ${issue.message}`).join('; ')}`);
    }
    if (!savedOrOurs(file, source).trustedRecipes) assertUntrustedUnitReferences(lowered.template, file);
    if (lowered.manifest) {
      if (lowered.template.graphId !== graphId) throw new Error(`graph.manifest-denied: graph_id ${graphId}`);
      return lowered.manifest;
    }
  }
  return undefined;
}
