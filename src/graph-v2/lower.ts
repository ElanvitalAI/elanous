import { markOldFormLiteralInput } from './input-bindings.js';
import { parse as parseYaml, stringify as stringifyYaml } from 'yaml';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { dirname, isAbsolute, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseGraphTemplateYaml, type GraphExtensionMap, type GraphNodeSpec, type GraphTemplateSpec, type GraphV2Declaration } from '../self-implement/graph-yaml.js';
import { graphVersionHash } from '../self-implement/graph-yaml.js';
import { HARNESS_CORE_KINDS, getNodeKind } from '../graph-kinds/registry.js';
import { UnitNotFoundError, createGraphUnitResolver, type ResolvedGraphUnit } from '../self-implement/graph-unit-resolver.js';
import { inOurGraphs } from '../graph-runner/open-parts.js';
import { resolveHandRuntimeHandler } from './hand-runtime-selection.js';
import { validateGraphV2MapWhere, type GraphV2MapWhere } from './map-where.js';
import { parseBrowserPort, type BrowserPort } from './browser-profile-port.js';
import { loadGraphV2Schema, type OwnGraphFields } from './schema.js';
import { parseComputerPort, type ManagedPodPort } from './managed-pod-port.js';
import { parseTabUtilizationPolicy } from './tab-utilization-policy.js';
import {
  collectV2PolicyRefs,
  isPolicyDefaultValid,
  loadGraphV2PolicyLowerConfig,
  lowerV2PolicyKeysToManifest,
  type GraphManifestAllowDeclaration,
  type GraphManifestForbidDeclaration,
  type GraphV2PolicyLowerConfig,
  type LoweredGraphManifest,
} from './policy-manifest.js';
import {
  BUILTIN_CAPABILITIES,
  BUILTIN_OUTCOMES,
  BUILTIN_VERBS,
  GraphVocabRegistry,
  computePinnedVocabDigest,
  loadGraphVocabPolicy,
  lookupPinnedVocab,
  verifyGraphVocabProposal,
  verifyPinnedVocabSnapshot,
  type GraphVocabContract,
  type GraphVocabKind,
  type GraphVocabLedgerRow,
  type GraphVocabPolicy,
  type GraphVocabProposal,
  type GraphVocabProposer,
  type GraphVocabRegistrationResult,
  type GraphVocabRegistryDeps,
  type GraphVocabTestCase,
  type GraphVocabTestSummary,
  type PinnedGraphVocabSnapshot,
  type RegisteredGraphVocabEntry,
} from './vocab-registry.js';

export {
  BUILTIN_CAPABILITIES,
  BUILTIN_OUTCOMES,
  BUILTIN_VERBS,
  GraphVocabRegistry,
  computePinnedVocabDigest,
  loadGraphVocabPolicy,
  lookupPinnedVocab,
  verifyGraphVocabProposal,
  verifyPinnedVocabSnapshot,
  type GraphVocabContract,
  type GraphVocabKind,
  type GraphVocabLedgerRow,
  type GraphVocabPolicy,
  type GraphVocabProposal,
  type GraphVocabProposer,
  type GraphVocabRegistrationResult,
  type GraphVocabRegistryDeps,
  type GraphVocabTestCase,
  type GraphVocabTestSummary,
  type PinnedGraphVocabSnapshot,
  type RegisteredGraphVocabEntry,
};

export {
  collectV2PolicyRefs,
  isPolicyDefaultValid,
  loadGraphV2PolicyLowerConfig,
  lowerV2PolicyKeysToManifest,
  type GraphManifestAllowDeclaration,
  type GraphManifestForbidDeclaration,
  type GraphV2PolicyLowerConfig,
  type LoweredGraphManifest,
};

export interface GraphV2Issue { readonly path: string; readonly message: string }
export interface LowerGraphV2Options {
  readonly spaceLock?: import('./space-scope-lock.js').SpacePolicyLock;
  readonly label?: string;
  readonly bundleExt?: GraphExtensionMap;
  readonly sourceNamespace?: string;
  /** Reserved for a runner that has verified the source against a shipped graph file. */
  readonly trustedRecipes?: boolean;
  /** Read this one file only: the graphs that it calls are not looked up (for readers, never for a run). */
  readonly withoutUnits?: boolean;
  /** Compatibility mode for executing previously saved, non-shipped graphs. */
  readonly warnUnknownWords?: boolean;
  /** GRAPH-VOCAB-DYNAMIC-REGISTER: version-pinned dynamic vocabulary snapshot (capabilities · verbs · outcomes). */
  readonly vocabSnapshot?: PinnedGraphVocabSnapshot;
  /** Optional ledger sink to record honest `unregistered-read` failures when lowering rejects unknown vocabulary. */
  readonly vocabRegistry?: Pick<GraphVocabRegistry, 'recordUnregisteredRead'>;
  /** Enforce outcome names in edge.map against builtin ∪ pinned outcomes (auto-enabled when vocabSnapshot is supplied). */
  readonly enforceOutcomeVocab?: boolean;
}
export interface GraphV2ExtensionLedger { readonly bundle?: GraphExtensionMap; readonly graph?: GraphExtensionMap;
  readonly nodes: Readonly<Record<string, GraphExtensionMap>>;
  readonly edges: readonly { readonly index: number; readonly from: string; readonly ext?: GraphExtensionMap }[];
  readonly loop?: GraphExtensionMap; readonly policy?: GraphExtensionMap }
export interface LowerGraphV2Result { readonly template?: GraphTemplateSpec; readonly errors: readonly GraphV2Issue[];
  readonly warnings: readonly GraphV2Issue[]; readonly bundleExt?: GraphExtensionMap;
  readonly manifest?: LoweredGraphManifest;
  /** The same graph in the words of the old form, for tools that read a graph file and do not run it. */
  readonly oldForm?: Readonly<Record<string, unknown>>;
  readonly ledgerExtensions?: { readonly graphHash: string; readonly ext: GraphV2ExtensionLedger } }

export type GraphV2LoopStopWhenVerdict = 'stop' | 'continue' | 'unknown';
type GraphV2Condition = { path: string[]; op?: string; value?: string | number | boolean };
function parseGraphV2StopCondition(source: string): GraphV2Condition | undefined {
  const match = /^\s*([a-z_][a-z0-9_-]*(?:\.[a-z_][a-z0-9_-]*)*)(?:\s*(>=|<=|==|!=|>|<)\s*(-?\d+(?:\.\d+)?|true|false|[a-z_][a-z0-9_-]*))?\s*$/i.exec(source);
  if (!match) return undefined;
  const path = match[1]!.split('.');
  if (!match[2]) return { path };
  const raw = match[3]!;
  const value = raw === 'true' ? true : raw === 'false' ? false : Number.isFinite(Number(raw)) ? Number(raw) : raw;
  return { path, op: match[2], value };
}
function readPath(root: unknown, path: readonly string[]): { found: boolean; value?: unknown } {
  let current = root;
  for (const key of path) {
    if (!current || typeof current !== 'object' || !Object.hasOwn(current, key)) return { found: false };
    current = (current as Record<string, unknown>)[key];
  }
  return current === undefined ? { found: false } : { found: true, value: current };
}
/** Evaluate stop_when after a run against its result envelope and the loop ledger; this does not stop the current run. */
export function evaluateGraphV2LoopStopWhen(
  conditions: readonly string[],
  resultEnvelope: Readonly<Record<string, unknown>>,
  ledger: Readonly<Record<string, unknown>>,
): GraphV2LoopStopWhenVerdict {
  let unknown = false;
  for (const source of conditions) {
    const condition = parseGraphV2StopCondition(source);
    if (!condition) { unknown = true; continue; }
    const root = { result: resultEnvelope, budget: ledger };
    const read = readPath(root, condition.path);
    if (!read.found) { unknown = true; continue; }
    if (!condition.op) {
      if (read.value === true) return 'stop';
      if (read.value !== false) unknown = true;
      continue;
    }
    const actual = read.value;
    const expected = condition.value;
    let matched: boolean | undefined;
    if (typeof expected === 'number' && typeof actual === 'number' && Number.isFinite(actual)) {
      matched = condition.op === '>=' ? actual >= expected : condition.op === '>' ? actual > expected
        : condition.op === '<=' ? actual <= expected : condition.op === '<' ? actual < expected
        : condition.op === '==' ? actual === expected : condition.op === '!=' ? actual !== expected : undefined;
    } else if (condition.op === '==' || condition.op === '!=') {
      matched = condition.op === '==' ? actual === expected : actual !== expected;
    }
    if (matched === true) return 'stop';
    if (matched === undefined) unknown = true;
  }
  return unknown ? 'unknown' : 'continue';
}

// The runner indexes the caller's entire directory. Anchor only at unit roots, including
// the standalone graph families that publish units outside graphs/units.
const PACKAGE_ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const UNIT_ROOTS = ['units', 'hq/units', 'journey/units', 'review', 'self-implement', 'demo/kd-event-prep', 'demo/persona-teacher'];

function* unitRoots(): Generator<string> {
  for (const root of UNIT_ROOTS) yield join(PACKAGE_ROOT, 'graphs', root);
  const plugins = join(PACKAGE_ROOT, 'plugins');
  if (existsSync(plugins)) {
    for (const entry of readdirSync(plugins, { withFileTypes: true })) {
      if (entry.isDirectory() && existsSync(join(plugins, entry.name, 'plugin.json')))
        yield join(plugins, entry.name, 'graphs');
    }
  }
  // Load the installer only for calls not provided by the package.
  const { listInstalledPlugins } = require('../plugins/install/plugin-install.js') as typeof import('../plugins/install/plugin-install.js');
  for (const plugin of listInstalledPlugins()) yield join(plugin.path, 'graphs');
}

type LowerUnitResolver = (call: string) => ResolvedGraphUnit;

/** One resolver per lowering: each unit directory is indexed at most once while a graph is lowered. */
export function lowerUnitResolver(): LowerUnitResolver {
  const resolve = createGraphUnitResolver();
  return (call) => {
    let missing: unknown;
    for (const root of unitRoots()) {
      try { return resolve(call, join(root, 'graph-v2-lower.yaml')); }
      catch (error) { if (!(error instanceof UnitNotFoundError)) throw error; missing = error; }
    }
    throw missing;
  };
}

function inferredUnitStepLimit(call: string, resolveUnit: LowerUnitResolver): number | undefined {
  try {
    const unit = resolveUnit(call);
    if (unit.template.allowance?.innerSteps) return unit.template.allowance.innerSteps;
    const upperBound = unit.template.nodes.reduce((sum, node) => sum + node.maxVisits *
      (node.kind === 'subgraph' ? (node.budget?.innerSteps ?? 1) : 1), 0);
    return Number.isSafeInteger(upperBound) && upperBound > 0 ? upperBound : undefined;
  } catch { return undefined; }
}
function inferredCapabilityContract(type: string | undefined, withPayload: Record<string, unknown> | undefined): string | undefined {
  if (type === 'store') {
    const operation = withPayload?.op;
    if (operation === 'get' || operation === 'list' || operation === 'query' || operation === 'search' || operation === 'read') return 'store.read@1';
    if (operation === 'create' || operation === 'upsert' || operation === 'append' || operation === 'write') return 'store.write@1';
  }
  if (type === 'extract') return 'extract.item@1';
  if (type === 'notify') return 'notify.channel@1';
  if (type === 'app-publish') return 'app-publish.action@1';
  if (type === 'hand-mission') return 'hand.turn@1';
  if (type === 'hand-handoff') return 'hand.handoff@1';
  return undefined;
}
const EXT_KEY = /^[a-z][a-z0-9-]*\.[A-Za-z0-9][A-Za-z0-9._-]*$/;
const BLOCKED_EXT_SEGMENTS = ['cap', 'hitl', 'allow', 'gate', 'code', 'script', 'binary', 'buffer', 'base64', 'bytes', 'executable', 'command'];
function isBlockedExtKey(key: string): boolean {
  const normalized = key.toLowerCase().replace(/[^a-z0-9]/g, '');
  if (['cap', 'hitl', 'allow', 'gate'].some(segment => normalized.includes(segment))) return true;
  if (BLOCKED_EXT_SEGMENTS.slice(4).some(segment => normalized === segment || normalized.startsWith(segment))) return true;
  return ['skip', 'disable', 'bypass', 'override', 'no'].some(prefix => {
    const tail = normalized.startsWith(prefix) ? normalized.slice(prefix.length) : '';
    return tail.length > 0 && BLOCKED_EXT_SEGMENTS.slice(0, 4).some(segment => tail.includes(segment));
  });
}

function record(value: unknown): Record<string, unknown> | undefined {
  return value !== null && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : undefined;
}
function isJsonData(value: unknown, depth = 0): boolean {
  if (depth > 32) return false;
  if (typeof value === 'number') return Number.isFinite(value);
  if (value === null || typeof value === 'boolean') return true;
  if (typeof value === 'string') return !(/^\s*(?:cmd|handler|approval):\s*/i.test(value) || value.startsWith('#!') || value.includes('<script') || value.includes('=>') || value.includes('function') || value.includes('import ') || value.includes('export ') || value.includes('require(') || value.includes('eval(') || value.includes('exec(') || value.includes('process.') || value.includes('console.') || value.includes('child_process') || value.includes('const ') || value.includes('let ') || value.includes('var ') || value.startsWith('echo ') || value.startsWith('curl ') || value.startsWith('wget ') || value.startsWith('rm ') || value.startsWith('bash ') || value.startsWith('sh ') || value.startsWith('node ') || value.startsWith('bun ') || value.startsWith('python') || value.includes('\\n'));
  if (Array.isArray(value)) return value.every(item => isJsonData(item, depth + 1));
  const object = record(value);
  if (!object || ![Object.prototype, null].includes(Object.getPrototypeOf(object))) return false;
  return Object.entries(object).every(([key, item]) =>
    !isBlockedExtKey(key) && isJsonData(item, depth + 1));
}
function parseExt(value: unknown, path: string, errors: GraphV2Issue[]): GraphExtensionMap | undefined {
  if (value === undefined) return undefined;
  const ext = record(value);
  if (!ext) { errors.push({ path, message: 'ext 는 이름공간 맵이어야 한다' }); return undefined; }
  for (const [key, payload] of Object.entries(ext)) {
    if (!EXT_KEY.test(key)) errors.push({ path: `${path}/${key}`, message: 'ext 키는 <출처>.<이름> 이름공간이 필요하다' });
    const segments = key.split('.').slice(1);
    if (segments.some(isBlockedExtKey))
      errors.push({ path: `${path}/${key}`, message: 'ext 에서 cap·hitl·allow·gate 우회 또는 실행 코드 키는 금지된다' });
    if (!isJsonData(payload)) errors.push({ path: `${path}/${key}`, message: 'ext 값은 실행 코드·바이너리 없는 유한 JSON 데이터여야 한다' });
  }
  return { ...ext };
}
function list(value: unknown): string[] | undefined {
  return Array.isArray(value) && value.every(item => typeof item === 'string' && item.trim().length > 0) ? value as string[] : undefined;
}
function stringMap(value: unknown): Record<string, string> | undefined {
  const map = record(value);
  if (!map || !Object.values(map).every(item => typeof item === 'string')) return undefined;
  return map as Record<string, string>;
}
function mergeContextExt(bundle: GraphExtensionMap | undefined, graph: GraphExtensionMap | undefined, node: GraphExtensionMap | undefined,
  edges: GraphExtensionMap | undefined, loop: GraphExtensionMap | undefined, policy: GraphExtensionMap | undefined) {
  return { ...(bundle ? { bundle } : {}), ...(graph ? { graph } : {}), ...(node ? { node } : {}),
    ...(edges ? { edges } : {}), ...(loop ? { loop } : {}), ...(policy ? { policy } : {}) };
}
function mergeProviderContext(value: unknown, extensions: Readonly<Record<string, GraphExtensionMap>>, path: string, errors: GraphV2Issue[]): unknown {
  if (value !== undefined && !record(value) && Object.keys(extensions).length === 0) return value;
  const context = record(value) ?? (value === undefined ? {} : { value });
  const existingExt = record(context.ext);
  if (context.ext !== undefined && !existingExt) {
    errors.push({ path: `${path}/ext`, message: 'provider context.ext 는 이름공간 맵이어야 한다' });
    return context;
  }
  const merged: Record<string, unknown> = { ...(existingExt ?? {}) };
  for (const [scope, values] of Object.entries(extensions)) {
    const prior = record(merged[scope]);
    if (merged[scope] !== undefined && !prior) {
      errors.push({ path: `${path}/ext/${scope}`, message: 'provider context 확장 범위가 맵이 아니다' });
      continue;
    }
    const next: Record<string, unknown> = { ...(prior ?? {}) };
    for (const [key, payload] of Object.entries(values)) {
      if (Object.hasOwn(next, key) && JSON.stringify(next[key]) !== JSON.stringify(payload)) {
        errors.push({ path: `${path}/ext/${scope}/${key}`, message: 'provider context 확장 충돌 — 원본 값을 덮어쓰지 않는다' });
        continue;
      }
      next[key] = payload;
    }
    merged[scope] = next;
  }
  return Object.keys(merged).length ? { ...context, ext: merged } : context;
}

/** Retain source fields that have no v2 mapping under one namespaced, lossless payload. */
export function namespaceUnmappedExtensions(value: unknown, sourceNamespace: string, mappedKeys: readonly string[]): GraphExtensionMap {
  const source = record(value);
  if (!source || !/^[a-z][a-z0-9-]*$/.test(sourceNamespace)) return {};
  const mapped = new Set(mappedKeys);
  const unmapped = Object.fromEntries(Object.entries(source).filter(([key]) => !mapped.has(key)));
  return Object.keys(unmapped).length ? { [`${sourceNamespace}.unmapped`]: unmapped } : {};
}
const NO_OWN_FIELDS: OwnGraphFields = { graph: [], loop: [], node: [], edge: [] };
/** Words that go to the runner as they are written. The runner's own parser checks them, so there is one meaning and one refusal. */
function carried(source: Record<string, unknown> | undefined, words: readonly string[]): Record<string, unknown> {
  return Object.fromEntries(words.filter(word => source?.[word] !== undefined).map(word => [word, source![word]]));
}

function combineExt(path: string, errors: GraphV2Issue[], ...maps: (GraphExtensionMap | undefined)[]): GraphExtensionMap | undefined {
  const result: Record<string, unknown> = {};
  for (const map of maps) for (const [key, value] of Object.entries(map ?? {})) {
    if (Object.hasOwn(result, key)) { errors.push({ path: `${path}/${key}`, message: 'ext 키 충돌 — 원본 값을 덮어쓰지 않는다' }); continue; }
    result[key] = value;
  }
  return Object.keys(result).length ? result : undefined;
}

/** Parse v2 authoring syntax and lower its P0 surface into the existing graph runner IR. */
interface StaticMapSpec { readonly nodeId: string; readonly over: string; readonly as: string; readonly maxParallel: number; readonly partial?: string; readonly where?: GraphV2MapWhere }

function lowerStaticMaps(template: GraphTemplateSpec, specs: readonly StaticMapSpec[], errors: GraphV2Issue[], label: string): GraphTemplateSpec {
  let nodes = [...template.nodes];
  let edges = [...template.edges];
  let entryNode = template.entryNode;
  for (const spec of specs) {
    const index = nodes.findIndex(node => node.nodeId === spec.nodeId);
    const source = nodes[index];
    if (!source) { errors.push({ path: label + '/nodes/' + spec.nodeId + '/map', message: '정적 map 원본 노드를 찾을 수 없다' }); continue; }
    const forkId = spec.nodeId + '__map_fork';
    const branchIds = Array.from({ length: spec.maxParallel }, (_unused, slot) => spec.nodeId + '__map_' + slot);
    const reserved = new Set([forkId, ...branchIds]);
    if (nodes.some(node => reserved.has(node.nodeId))) {
      errors.push({ path: label + '/nodes/' + spec.nodeId + '/map', message: '정적 map 합성 노드 id 가 기존 노드와 충돌한다' });
      continue;
    }
    const rawInput = record(source.input) ?? {};
    if (Object.hasOwn(rawInput, '__graphV2MapItem')) { errors.push({ path: label + '/nodes/' + spec.nodeId + '/with/__graphV2MapItem', message: '정적 map 예약 키를 덮어써 안전 거부한다' }); continue; }
    const { map: _sourceMap, ...inputWithoutMap } = rawInput;
    const branchNodes: GraphNodeSpec[] = branchIds.map((nodeId, slot) => ({
      ...source, nodeId,
      input: { ...inputWithoutMap, __graphV2MapItem: { over: spec.over, as: spec.as, index: slot, maxParallel: spec.maxParallel, ...(spec.partial ? { partial: spec.partial } : {}), ...(spec.where ? { where: spec.where } : {}) } },
    }));
    const joinNode: GraphNodeSpec = { nodeId: spec.nodeId, kind: 'gate', recipe: 'none', maxVisits: source.maxVisits,
      input: { __graphV2MapJoin: { branchIds } } };
    const forkNode: GraphNodeSpec = { nodeId: forkId, kind: 'gate', recipe: 'none', maxVisits: source.maxVisits };
    nodes.splice(index, 1, joinNode, forkNode, ...branchNodes);
    if (entryNode === spec.nodeId) entryNode = forkId;
    const redirect = (target: string): string => target === spec.nodeId ? forkId : target;
    edges = edges.map(edge => ({
      ...edge,
      ...(edge.to === undefined ? {} : { to: redirect(edge.to) }),
      ...(edge.map === undefined ? {} : { map: Object.fromEntries(Object.entries(edge.map).map(([outcome, target]) => [outcome, redirect(target)])) }),
      ...(edge.branches === undefined ? {} : { branches: Object.fromEntries(Object.entries(edge.branches).map(([outcome, targets]) => [outcome, targets.map(redirect)])) }),
    }));
    edges.push({ from: forkId, on: 'outcome', branches: { ok: branchIds }, join: spec.nodeId });
  }
  return { ...template, entryNode, nodes, edges };
}

/** Find references anywhere in untrusted graph data, including mapping keys and YAML aliases. */
export function graphInternalReferenceIssues(value: unknown, label: string): GraphV2Issue[] {
  const errors: GraphV2Issue[] = [];
  const keyErrors: GraphV2Issue[] = [];
  const seen = new WeakSet<object>();
  const inspect = (item: unknown, path: string, depth: number): void => {
    if (typeof item === 'string') {
      if (/(?:^|[^a-zA-Z0-9_-])(?:handler|cmd):[ \t]*[^\s]+/i.test(item))
        errors.push({ path, message: 'handler and command references are only allowed in verified shipped graphs' });
    } else if (item && typeof item === 'object' && !seen.has(item)) {
      seen.add(item);
      for (const [key, child] of Object.entries(item)) {
        if ((key.trim().toLowerCase() === 'handler' || key.trim().toLowerCase() === 'cmd') && child !== undefined && child !== null)
          keyErrors.push({ path: `${path}/${key}`, message: 'handler and command references are only allowed in verified shipped graphs' });
        if (depth === 1 && key === 'recipes' && (path.endsWith('/allow') || path.endsWith('/forbid'))
          && Array.isArray(child) && child.every(entry => typeof entry === 'string')) continue;
        inspect(key, `${path}/${key}`, depth + 1);
        inspect(child, `${path}/${key}`, depth + 1);
      }
    }
  };
  inspect(value, label, 0);
  // Preserve established diagnostics when a literal reference already refuses the document.
  return errors.length ? errors : keyErrors;
}

function collectUntrustedUnitReferenceIssues(
  template: GraphTemplateSpec,
  file: string,
  resolveShippedUnit: LowerUnitResolver,
  errors: GraphV2Issue[],
): void {
  const hasLocalRoot = (existsSync(file) || (isAbsolute(file) && existsSync(dirname(file))))
    && resolve(dirname(file)) !== PACKAGE_ROOT;
  const resolveLocalUnit = hasLocalRoot ? createGraphUnitResolver() : undefined;
  const visited = new Set<string>();
  const visit = (graph: GraphTemplateSpec, path: string): void => {
    for (const node of graph.nodes) {
      if (node.kind !== 'subgraph' || !node.call) continue;
      if (node.call.startsWith('organ:') || node.call.startsWith('elan:') || node.call.startsWith('union:')) continue;
      let unit: ResolvedGraphUnit;
      try { unit = resolveLocalUnit ? resolveLocalUnit(node.call, path) : resolveShippedUnit(node.call); }
      catch { continue; }
      if ('organ' in unit || 'elan' in unit) continue;
      const identity = `${unit.path}\0${unit.hash}`;
      if (visited.has(identity)) continue;
      visited.add(identity);
      if (!inOurGraphs(unit.path)) {
        let parsedUnit: unknown;
        try {
          const source = unit.source ?? readFileSync(unit.path, 'utf8');
          parsedUnit = parseYaml(source);
        } catch (error) {
          errors.push({ path: unit.path, message: `unit read/parse failed: ${error instanceof Error ? error.message : String(error)}` });
          continue;
        }
        errors.push(...graphInternalReferenceIssues(parsedUnit, unit.path));
      }
      visit(unit.template, unit.path);
    }
  };
  visit(template, file);
}

export function lowerGraphV2(source: string, options: LowerGraphV2Options = {}): LowerGraphV2Result {
  const label = options.label ?? '<graph-v2>';
  const resolveUnit: LowerUnitResolver = options.withoutUnits ? () => { throw new UnitNotFoundError('units are not read here'); } : lowerUnitResolver();
  const errors: GraphV2Issue[] = [];
  const warnings: GraphV2Issue[] = [];
  const vocabSnapshot = options.vocabSnapshot;
  if (vocabSnapshot && !verifyPinnedVocabSnapshot(vocabSnapshot)) {
    return { errors: [{ path: `${label}/vocabSnapshot`, message: `판 고정 어휘 digest 불일치 (${vocabSnapshot.version})` }], warnings };
  }
  let raw: unknown;
  try { raw = parseYaml(source); }
  catch (error) { return { errors: [{ path: label, message: `YAML 파싱 실패: ${error instanceof Error ? error.message : String(error)}` }], warnings }; }
  const doc = record(raw);
  if (!doc) return { errors: [{ path: label, message: 'graph v2 최상위가 맵이 아니다' }], warnings };
  // Only a graph of our own may write these words; anywhere else they stay unknown words.
  const ours = options.trustedRecipes === true;
  if (!ours) errors.push(...graphInternalReferenceIssues(doc, label));
  const forRunner = ours ? loadGraphV2Schema().runnerFields : { ...NO_OWN_FIELDS, graph: ['unit'] }, forReaders = ours ? loadGraphV2Schema().readerFields : NO_OWN_FIELDS;
  const own = { graph: [...forRunner.graph, ...forReaders.graph], loop: [...forRunner.loop, ...forReaders.loop],
    node: [...forRunner.node, ...forReaders.node], edge: [...forRunner.edge, ...forReaders.edge] };
  {
    const schema = loadGraphV2Schema();
    const notCarried = new Set(['when', 'branches', 'emits', 'skip_when', 'decision', 'goal', 'failure', 'owner']);
    const distance = (a: string, b: string): number => {
      let row = Array.from({ length: b.length + 1 }, (_, i) => i);
      for (let i = 0; i < a.length; i++) {
        const next = [i + 1];
        for (let j = 0; j < b.length; j++) next.push(Math.min(next[j]! + 1, row[j + 1]! + 1, row[j]! + (a[i] === b[j] ? 0 : 1)));
        row = next;
      }
      return row[b.length]!;
    };
    const check = (value: unknown, path: string, known: readonly string[]) => {
      for (const key of Object.keys(record(value) ?? {})) {
        if (known.includes(key)) continue;
        const issuePath = `${path}/${key}`;
        // Saved, untrusted graphs retain their compatibility diagnostics; our graphs are strict.
        const compatibility = options.warnUnknownWords === true && !ours;
        if (notCarried.has(key)) {
          (compatibility ? warnings : errors).push({ path: issuePath, message: compatibility ? `word ignored '${key}'; not carried yet` : `${key}: not carried yet` });
          continue;
        }
        const nearest = [...known].sort((a, b) => distance(key, a) - distance(key, b) || a.localeCompare(b))[0];
        const issue = { path: issuePath, message: `${compatibility ? 'word ignored' : 'unknown word'} '${key}'; nearest known word: '${nearest}'` };
        (compatibility ? warnings : errors).push(issue);
      }
    };
    if (options.sourceNamespace === undefined) {
      check(doc, label, [...schema.topLevelFields.required, ...schema.topLevelFields.optional, ...own.graph]);
      check(doc.graph, `${label}/graph`, [...schema.graphFields.required, ...schema.graphFields.optional]);
      check(doc.loop, `${label}/loop`, [...schema.loopFields, ...own.loop]);
      if (Array.isArray(doc.nodes)) doc.nodes.forEach((node, i) => check(node, `${label}/nodes/${i}`, [...schema.nodeFields.required, ...schema.nodeFields.optional, ...own.node]));
      if (Array.isArray(doc.edges)) doc.edges.forEach((edge, i) => check(edge, `${label}/edges/${i}`, [...schema.edgeFields.required, ...schema.edgeFields.optional, ...own.edge]));
    }
    check(record(doc.loop)?.budget, `${label}/loop/budget`, ['runs_per_day', 'llm_calls', 'wall']);
    if (Array.isArray(doc.nodes)) doc.nodes.forEach((value, i) => {
      const node = record(value);
      if (!node) return;
      const path = `${label}/nodes/${i}`;
      check(node.budget, `${path}/budget`, ['inner_steps']);
      check(node.map, `${path}/map`, ['over', 'as', 'max_parallel', 'partial', 'where', 'child_runs', 'fail_fast']);
      check(record(node.map)?.where, `${path}/map/where`, ['left', 'op', 'right']);
      if (options.sourceNamespace === undefined || record(node.input)?.memoryScope !== undefined) check(node.input, `${path}/input`, ['memoryScope']);
      check(node.browser, `${path}/browser`, ['profile', 'session']);
      if (record(node.computer)?.kind === 'managed-pod') check(node.computer, `${path}/computer`, ['kind', 'gpu', 'ttl_min', 'budget_usd']);
      check(node.contract, `${path}/contract`, ['inputs', 'tools', 'outputs', 'input_schema', 'output_schema']);
      check(node.hitl, `${path}/hitl`, ['options']);
      const hitlOptions = record(node.hitl)?.options;
      if (Array.isArray(hitlOptions)) hitlOptions.forEach((option, j) => check(option, `${path}/hitl/options/${j}`, ['key', 'exit', 'default']));
    });
  }
  if (doc.apiVersion !== 'elanous.dev/graph/v2') errors.push({ path: `${label}/apiVersion`, message: 'apiVersion 은 elanous.dev/graph/v2 여야 한다' });
  const head = record(doc.graph);
  if (!head || typeof head.id !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(head.id))
    errors.push({ path: `${label}/graph/id`, message: 'graph.id 는 유효한 그래프 id 여야 한다' });
  const semver = typeof head?.version === 'string' ? head.version : '';
  if (!/^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?$/.test(semver))
    errors.push({ path: `${label}/graph/version`, message: 'graph.version 은 semver 여야 한다' });
  if (head?.layer !== 'flow' && head?.layer !== 'unit') errors.push({ path: `${label}/graph/layer`, message: 'graph.layer 는 flow|unit 이어야 한다' });
  if (typeof head?.purpose !== 'string' || !head.purpose.trim()) errors.push({ path: `${label}/graph/purpose`, message: 'graph.purpose 가 필요하다' });
  const sourceNamespace = options.sourceNamespace ?? 'elanous';
  if (!/^[a-z][a-z0-9-]*$/.test(sourceNamespace)) errors.push({ path: `${label}/sourceNamespace`, message: 'sourceNamespace 는 소문자 이름공간이어야 한다' });
  const graphExt = parseExt(combineExt(`${label}/graph/ext`, errors, parseExt(head?.ext, `${label}/graph/ext`, errors),
    namespaceUnmappedExtensions(head, sourceNamespace, ['id', 'version', 'layer', 'purpose', 'ext'])), `${label}/graph/ext`, errors);
  const docBundleExt = parseExt(doc.ext, `${label}/ext`, errors);
  const bundleExt = parseExt(combineExt(`${label}/bundle/ext`, errors, parseExt(options.bundleExt, `${label}/bundle/ext`, errors), docBundleExt,
    namespaceUnmappedExtensions(doc, sourceNamespace, ['apiVersion', 'graph', 'cap', 'loop', 'entry', 'nodes', 'edges', 'terminal', 'policy', 'allow', 'forbid', 'observe', 'packs', 'sims', 'supervisors', 'ext', ...own.graph])), `${label}/bundle/ext`, errors);
  const loopRaw = record(doc.loop);
  if (doc.loop !== undefined && !loopRaw) errors.push({ path: `${label}/loop`, message: 'loop 는 맵이어야 한다' });
  for (const key of ['root', 'parent', 'stage']) if (loopRaw?.[key] !== undefined && typeof loopRaw[key] !== 'string')
    errors.push({ path: `${label}/loop/${key}`, message: `${key} 는 문자열이어야 한다` });
  const loopScopeForReaders = typeof loopRaw?.scope === 'string' && ours;
  for (const key of ['scope', 'authority', 'budget', 'trigger', 'relations']) if (loopRaw?.[key] !== undefined && !record(loopRaw[key]) && !(key === 'scope' && loopScopeForReaders))
    errors.push({ path: `${label}/loop/${key}`, message: `${key} 는 맵이어야 한다` });
  const loopBudget = record(loopRaw?.budget);
  if (loopBudget && Object.keys(loopBudget).some(key => !['runs_per_day', 'llm_calls', 'wall'].includes(key)))
    errors.push({ path: `${label}/loop/budget`, message: 'loop budget 은 runs_per_day·llm_calls 양의 정수와 wall 시간량만 허용한다(inner_steps 는 유닛 call 전용)' });
  for (const key of ['runs_per_day', 'llm_calls'] as const) {
    const value = loopBudget?.[key];
    if (value !== undefined && (!Number.isSafeInteger(value) || (value as number) < 1))
      errors.push({ path: `${label}/loop/budget/${key}`, message: `${key} 는 1 이상의 안전한 정수여야 한다` });
  }
  if (loopBudget?.wall !== undefined && (typeof loopBudget.wall !== 'string' || !/^[1-9]\d*(?:ms|s|m|h|d)$/.test(loopBudget.wall)))
    errors.push({ path: `${label}/loop/budget/wall`, message: 'wall 은 0보다 큰 양의 시간량 문자열이어야 한다' });
  const stopWhen = loopRaw?.stop_when === undefined ? undefined
    : typeof loopRaw.stop_when === 'string' ? [loopRaw.stop_when]
    : Array.isArray(loopRaw.stop_when) && loopRaw.stop_when.every(item => typeof item === 'string') ? loopRaw.stop_when as string[] : undefined;
  if (loopRaw?.stop_when !== undefined && (!stopWhen || stopWhen.length === 0 || stopWhen.some(condition => !parseGraphV2StopCondition(condition))))
    errors.push({ path: `${label}/loop/stop_when`, message: 'stop_when 은 result/budget 경로의 불리언 또는 비교식 목록이어야 한다' });
  const loopAuthority = record(loopRaw?.authority);
  if (loopAuthority && Object.keys(loopAuthority).length > 0)
    errors.push({ path: `${label}/loop/authority`, message: 'loop authority cap·hitl 은 실행 경계에서 강제되지 않아 안전 거부한다' });
  const loopExt = parseExt(combineExt(`${label}/loop/ext`, errors, parseExt(loopRaw?.ext, `${label}/loop/ext`, errors),
    namespaceUnmappedExtensions(loopRaw, sourceNamespace, ['root', 'parent', 'stage', 'trigger', 'relations', 'scope', 'authority', 'budget', 'stop_when', 'ext', ...own.loop])), `${label}/loop/ext`, errors);
  if (doc.cap !== undefined && !['L0', 'L1', 'L2', 'L3'].includes(String(doc.cap)))
    errors.push({ path: `${label}/cap`, message: 'cap 은 L0·L1·L2·L3 중 하나여야 한다' });
  // GRAPH-CAP-ENFORCE — 상한은 더 이상 안전거부하지 않는다: 선언은 그대로 v2 판에 실리고
  // 실행 상한은 graph-runner/cap-inherit.ts 가 런 시작·재개·적용 경계에서 집행한다.
  // GRAPH-V2-LOWER-POLICY-KEYS — allow·forbid·policy 키는 lowerV2PolicyKeysToManifest 로 검증해
  // v1 graphManifests 형식으로 낮추고 v1 집행기(graph-manifest-loader.ts)가 그대로 집행한다.
  const allowRaw = record(doc.allow);
  const forbidRaw = record(doc.forbid);
  if (doc.packs !== undefined && !list(doc.packs)) errors.push({ path: `${label}/packs`, message: 'packs 는 문자열 목록이어야 한다' });
  if (doc.sims !== undefined && !list(doc.sims)) errors.push({ path: `${label}/sims`, message: 'sims 는 문자열 목록이어야 한다' });
  if (doc.observe !== undefined && !record(doc.observe)) errors.push({ path: `${label}/observe`, message: 'observe 는 맵이어야 한다' });
  const policyRaw = record(doc.policy);
  const policyExt = parseExt(policyRaw?.ext, label + '/policy/ext', errors);
  const policyHitl = list(policyRaw?.hitl);
  const nodesRaw = Array.isArray(doc.nodes) ? doc.nodes : undefined;
  if (!nodesRaw || nodesRaw.length === 0) errors.push({ path: `${label}/nodes`, message: 'nodes 는 비어 있지 않은 목록이어야 한다' });
  const entry = typeof doc.entry === 'string' ? doc.entry : undefined;
  if (!entry) errors.push({ path: `${label}/entry`, message: 'entry 가 필요하다' });
  const terminal = list(doc.terminal) ?? [];
  const v1Nodes: Record<string, unknown>[] = [];
  const nodeExtById = new Map<string, GraphExtensionMap | undefined>();
  const nodePostById = new Map<string, readonly string[] | undefined>();
  const maxParallel: number[] = [];
  const staticMapSpecs: StaticMapSpec[] = [];
  const seenNodeIds = new Set<string>();
  for (const [index, value] of (nodesRaw ?? []).entries()) {
    const path = `${label}/nodes/${index}`;
    const node = record(value);
    if (!node || typeof node.id !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(node.id)) {
      errors.push({ path: `${path}/id`, message: 'node.id 는 유효한 id 여야 한다' }); continue;
    }
    if (node.legacy_literal_input !== undefined && (!ours || node.legacy_literal_input !== true || node.with === undefined || typeof node.recipe !== 'string' || node.call !== undefined || node.type === 'capability'))
      errors.push({ path: `${path}/legacy_literal_input`, message: 'literal old-form input is only allowed on a trusted recipe node with input' });
    const ext = parseExt(combineExt(`${path}/ext`, errors, parseExt(node.ext, `${path}/ext`, errors),
      namespaceUnmappedExtensions(node, sourceNamespace, ['id', 'type', 'recipe', 'handler', 'call', 'call_entry', 'cap', 'requires', 'skill', 'uses', 'with', 'memory', 'packs', 'map', 'post', 'contract', 'budget', 'max_visits', 'hitl', 'secrets', 'connectors', 'browser', 'computer', 'ext', ...own.node,
        ...(node.type === 'verify' && node.gate === 'same-head' ? ['gate'] : []),
        ...(record(node.input)?.memoryScope === undefined ? [] : ['input'])])), `${path}/ext`, errors);
    nodeExtById.set(node.id, ext);
    const map = record(node.map);
    const isObserveFilterMap = node.type === 'observe' && !!map && map.where !== undefined
      && map.max_parallel === undefined && map.partial === undefined && map.child_runs === undefined && map.fail_fast === undefined;
    const isSubgraphMapNode = typeof node.call === 'string' || (typeof node.type === 'string' && BUILTIN_VERBS.has(node.type));
    const isChildRunsMap = !!map && !isObserveFilterMap && (map.child_runs === true || isSubgraphMapNode);
    const mapWhere = map && map.where !== undefined
      ? validateGraphV2MapWhere(map.where, typeof map.as === 'string' ? map.as : '') : undefined;
    if (map && map.where !== undefined && !mapWhere) {
      errors.push({ path: path + '/map/where', message: 'map.where 는 두 항 비교({ left, op, right })만 허용한다' });
    }
    if (node.map !== undefined && (!map
      || Object.keys(map).some(key => !['over', 'as', 'max_parallel', 'partial', 'where', 'child_runs', 'fail_fast'].includes(key))
      || (map.child_runs !== undefined && typeof map.child_runs !== 'boolean')
      // GRAPH-MAP-GENERAL — fail_fast (stop launching after the first failed child) is a dynamic child-run map option only.
      || (map.fail_fast !== undefined && (typeof map.fail_fast !== 'boolean' || !isChildRunsMap))
      || typeof map.as !== 'string'
      || (isObserveFilterMap
        ? (typeof map.over !== 'string' && !Array.isArray(map.over))
        : isChildRunsMap
          ? (typeof map.over !== 'string'
            || (map.max_parallel !== undefined && (!Number.isSafeInteger(map.max_parallel) || (map.max_parallel as number) < 1))
            || (map.partial !== undefined && map.partial !== 'accept-with-gaps'))
          : (typeof map.over !== 'string' || !Number.isSafeInteger(map.max_parallel) ||
            (map.max_parallel as number) < 2 || (map.max_parallel as number) > 32 ||
            (map.partial !== undefined && map.partial !== 'accept-with-gaps')))))
      errors.push({ path: path + '/map', message: 'P0 map 은 이전 노드 result.items·as·정적 2..32 또는 동적 child_runs max_parallel·선택적 accept-with-gaps 및 두 항 where 만 지원한다' });
    const shapedCall = ours ? record(node.call) : undefined;
    if (node.call !== undefined && typeof node.call !== 'string' && typeof shapedCall?.unit !== 'string') errors.push({ path: `${path}/call`, message: 'call 은 문자열이어야 한다' });
    if (node.call_entry !== undefined && (typeof node.call_entry !== 'string' || !node.call_entry.trim()))
      errors.push({ path: `${path}/call_entry`, message: 'call_entry 는 비어 있지 않은 노드 id 여야 한다' });
    if (node.skill !== undefined && (typeof node.skill !== 'string' || !node.skill.trim())) errors.push({ path: `${path}/skill`, message: 'skill 은 비어 있지 않은 문자열이어야 한다' });
    const nodeBudget = record(node.budget);
    if (node.budget !== undefined && (!nodeBudget || Object.keys(nodeBudget).some(key => key !== 'inner_steps') ||
      !Number.isSafeInteger(nodeBudget.inner_steps) || (nodeBudget.inner_steps as number) < 1))
      errors.push({ path: `${path}/budget`, message: 'budget 은 1 이상의 inner_steps 만 가져야 한다' });
    if (node.max_visits !== undefined && (!Number.isSafeInteger(node.max_visits) || (node.max_visits as number) < 1))
      errors.push({ path: `${path}/max_visits`, message: 'max_visits 는 1 이상의 안전한 정수여야 한다' });
    const post = node.post === undefined ? undefined : list(node.post);
    if (node.post !== undefined && !post) errors.push({ path: `${path}/post`, message: 'post 는 비어 있지 않은 조건 문자열 목록이어야 한다' });
    nodePostById.set(node.id, post);
    let connectorSecrets: Record<string, string> | undefined;
    if (node.connectors !== undefined) {
      if (!Array.isArray(node.connectors) || node.connectors.some(name => typeof name !== 'string' || !/^[a-z][a-z0-9_]*$/.test(name)) || node.secrets !== undefined) {
        errors.push({ path: `${path}/connectors`, message: 'connectors must contain only connector names and cannot be combined with secrets' });
      } else {
        connectorSecrets = Object.fromEntries(node.connectors.map((name: string) => [name, name]));
      }
    }
    const withPayload = record(node.with);
    if (node.with !== undefined && !withPayload) errors.push({ path: `${path}/with`, message: 'with 는 맵이어야 한다' });
    // CANVAS-PORT-BROWSER-PROFILE — the browser port names a profile (never the default box); it reaches the body as node input.
    let browserPort: BrowserPort | undefined;
    // Reserve with.browser on every node: only a validated node port may select a browser profile.
    if (withPayload && Object.hasOwn(withPayload, 'browser')) errors.push({ path: `${path}/browser`, message: "Use the node's browser port instead of with.browser" });
    else if (node.browser !== undefined) {
      const parsed = parseBrowserPort(node.browser);
      if (!parsed.port) errors.push({ path: `${path}/browser`, message: parsed.error ?? 'browser 포트가 올바르지 않다' });
      else browserPort = parsed.port;
    }
    const executeAction = node.type === 'execute' && (node.action === 'order' || node.action === 'land');
    if (options.sourceNamespace === undefined) {
      // Saved untrusted execute words remain ignored and visible; trusted graphs alone carry them.
      const carried = executeAction && options.trustedRecipes === true;
      const asBefore = options.warnUnknownWords || (executeAction && !carried);
      const say = (word: string, why: string) => { (asBefore ? warnings : errors).push({ path: `${path}/${word}`,
        message: asBefore ? `word ignored '${word}'; write it in with.${word}` : why }); };
      if (node.action !== undefined && (!carried || withPayload?.action !== undefined))
        say('action', 'action: not carried yet on the node; write it in with.action');
      if (node.auto !== undefined && (!carried || typeof node.auto !== 'boolean' || withPayload?.auto !== undefined))
        say('auto', 'auto: not carried yet; write it in with.auto');
    }
    const inputDeclaration = record(node.input);
    if (node.input !== undefined && inputDeclaration?.memoryScope === undefined && options.sourceNamespace === undefined) {
      const issue = { path: `${path}/input`, message: options.warnUnknownWords
        ? 'word ignored: input is not carried yet; use with for node inputs'
        : 'input: not carried yet; use with for node inputs' };
      (options.warnUnknownWords ? warnings : errors).push(issue);
    }
    if (inputDeclaration?.memoryScope !== undefined && (Object.keys(inputDeclaration).some(key => key !== 'memoryScope') ||
      !['instance', 'template', 'global'].includes(String(inputDeclaration?.memoryScope))))
      errors.push({ path: `${path}/input`, message: 'input 은 memoryScope: instance|template|global 만 허용한다' });
    if (withPayload && Object.hasOwn(withPayload, 'optional')) {
      const optional = record(withPayload.optional);
      if (!node.call || !optional || Object.keys(optional).length === 0 ||
          Object.entries(optional).some(([key, binding]) => !/^[A-Za-z][A-Za-z0-9_-]*$/.test(key)
            || typeof binding !== 'string' || !/^\$[A-Za-z0-9][A-Za-z0-9._-]*\.result\.[A-Za-z0-9._-]+$/.test(binding)))
        errors.push({ path: `${path}/with/optional`, message: 'optional 은 unit call 의 비어 있지 않은 선행 result 배열 참조 맵이어야 한다' });
    }
    let requires = typeof node.requires === 'string' && /^[a-z][a-z0-9-]*\.[a-z][a-z0-9-]*@[1-9]\d*$/.test(node.requires) ? node.requires : undefined;
    if (node.requires !== undefined && requires === undefined) errors.push({ path: `${path}/requires`, message: 'requires 는 <namespace>.<contract>@<positive version> 이어야 한다' });
    const uses = node.uses === undefined ? undefined : list(node.uses);
    if (node.uses !== undefined && !uses) errors.push({ path: `${path}/uses`, message: 'uses 는 문자열 목록이어야 한다' });
    const packs = node.packs === undefined ? undefined : list(node.packs);
    if (node.packs !== undefined && !packs) errors.push({ path: `${path}/packs`, message: 'packs 는 문자열 목록이어야 한다' });
    if (node.cap !== undefined && !['L0', 'L1', 'L2', 'L3'].includes(String(node.cap)))
      errors.push({ path: `${path}/cap`, message: 'node.cap 은 L0·L1·L2·L3 중 하나여야 한다' });
    // GRAPH-CAP-ENFORCE — 노드 선언도 함께 내려가 실행에서 min(런 상한, 노드 선언) 으로 집행된다.
    const type = typeof node.type === 'string' ? node.type : undefined;
    const memoryAction = type?.startsWith('memory.') ? type.slice('memory.'.length) : undefined;
    if (memoryAction && !['read', 'write', 'promote'].includes(memoryAction))
      errors.push({ path: `${path}/type`, message: 'memory 노드 동사는 read|write|promote 이어야 한다' });
    if (node.memory !== undefined && !record(node.memory)) errors.push({ path: `${path}/memory`, message: 'memory 는 맵이어야 한다' });
    if (inputDeclaration?.memoryScope !== undefined && type !== 'prompt') errors.push({ path: `${path}/input`, message: 'input.memoryScope 는 prompt 노드 전용이다' });
    if (type === 'hand-mission' && (withPayload?.runtime !== undefined || withPayload?.verb !== undefined)) {
      const { runtime, verb } = withPayload ?? {};
      if (typeof runtime !== 'string' || typeof verb !== 'string' || !runtime.trim() || !verb.trim()) {
        errors.push({ path: `${path}/with`, message: 'Hand mission selection requires both runtime and verb' });
      } else {
        try {
          const handler = resolveHandRuntimeHandler({ runtime, verb });
          if (requires !== undefined && requires !== handler) {
            errors.push({ path: `${path}/requires`, message: `Hand runtime selection requires ${handler}` });
          }
          requires = handler;
        } catch (error) {
          errors.push({ path: `${path}/with`, message: error instanceof Error ? error.message : String(error) });
        }
      }
    }
    if (requires === undefined && node.requires === undefined) requires = inferredCapabilityContract(type, withPayload);
    if (map && typeof map.as === 'string') {
      if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(map.as)) errors.push({ path: path + '/map/as', message: 'map.as 는 유효한 식별자여야 한다' });
      if (isObserveFilterMap || isChildRunsMap) {
        if (typeof map.over === 'string') {
          const isInputRef = /^\$input(?:\.[A-Za-z0-9_-]+)*$/.test(map.over);
          const resultRef = /^\$([A-Za-z0-9][A-Za-z0-9._-]*)\.result(?:\.[A-Za-z0-9._-]+)*$/.exec(map.over);
          const matchedPrior = resultRef
            ? [...seenNodeIds].some(id => map.over === `$${id}.result` || (map.over as string).startsWith(`$${id}.result.`))
            : false;
          if (!isInputRef && !matchedPrior) {
            errors.push({ path: path + '/map/over', message: 'map.over 는 $input·앞선 노드의 $<node>.result 경로여야 한다' });
          }
        }
      } else if (typeof map.over === 'string' && Number.isSafeInteger(map.max_parallel)) {
        const source = map.over.match(/^\$([A-Za-z0-9][A-Za-z0-9._-]*)\.result\.items$/);
        if (!source || !seenNodeIds.has(source[1]!)) errors.push({ path: path + '/map/over', message: 'map.over 는 앞선 노드의 $<node>.result.items 여야 한다' });
      }
    }
    const hitlDeclaration = record(node.hitl);
    if (node.hitl !== undefined && (!hitlDeclaration || !Array.isArray(hitlDeclaration.options)))
      errors.push({ path: `${path}/hitl`, message: 'hitl 은 options 목록이 필요하다' });
    if (node.hitl !== undefined && type !== 'hitl') errors.push({ path: `${path}/hitl`, message: 'hitl 옵션은 type: hitl 에서만 허용된다' });
    if (type === 'hitl') {
      const options = Array.isArray(hitlDeclaration?.options) ? hitlDeclaration.options.map(record) : [];
      const defaults = options.filter(option => option?.default === true).length;
      // Our own graphs say every choice the runner has; its parser checks them. A gate `approval:` brings its own two.
      if (ours) { /* checked by the runner's parser */ }
      else if (options.length !== 2 || defaults !== 1)
        errors.push({ path: `${path}/hitl/options`, message: '현재 러너 HITL 은 선택지 2개와 정확히 하나의 default:true 가 필요하다' });
      else if (options.find(option => option?.default === true)?.key !== 'N'
        || options.some(option => option?.key === 'y' && option.default === true)
        || !options.some(option => option?.key === 'y' && option.default !== true))
        errors.push({ path: `${path}/hitl/options`, message: '현재 HITL 계약은 y 승인과 기본 N 거절만 지원한다' });
    }
    const call = typeof node.call === 'string' ? node.call : typeof shapedCall?.unit === 'string' ? shapedCall.unit : undefined;
    const dynVerb = type !== undefined ? vocabSnapshot?.verbs[type] : undefined;
    const dynCap = type !== undefined ? vocabSnapshot?.capabilities[type] : undefined;
    const isVerb = type !== undefined && (BUILTIN_VERBS.has(type) || Boolean(dynVerb));
    const isCapability = type !== undefined && (BUILTIN_CAPABILITIES.has(type) || Boolean(dynCap));
    if (dynCap && requires === undefined && node.requires === undefined) {
      requires = dynCap.contract.contractId ?? `${dynCap.name}.run@1`;
    }
    const dynEntry = dynCap ?? dynVerb;
    if (dynEntry?.contract.postconditions.length) {
      const mergedPost = [...new Set([...(post ?? []), ...dynEntry.contract.postconditions])];
      nodePostById.set(node.id, mergedPost);
    }
    let kind: string;
    let recipe: string;
    let loweredCall = call;
    if (isCapability && call !== undefined) errors.push({ path: path + '/call', message: 'capability 노드는 call을 가질 수 없다' });
    if (isCapability && requires === undefined)
      errors.push({ path: `${path}/requires`, message: 'capability 노드는 계약 id requires 를 선언하거나 알려진 계약으로 추론 가능해야 한다' });
    if (call !== undefined || isVerb) { kind = 'subgraph'; recipe = 'none'; loweredCall ??= `verb-${type}@^1`; }
    else if (memoryAction && ['read', 'write', 'promote'].includes(memoryAction)) { kind = 'memory'; recipe = 'none'; }
    else if (isCapability) { kind = 'capability'; recipe = 'none'; }
    else if (type && (HARNESS_CORE_KINDS as readonly string[]).includes(type)) { kind = type; recipe = 'none'; }
    else if (type && getNodeKind('harness', type)?.run !== undefined) { kind = type; recipe = 'none'; }
    else {
      const message = `type 을 낮출 수 없다: ${String(type)}`;
      errors.push({ path: `${path}/type`, message });
      options.vocabRegistry?.recordUnregisteredRead({
        version: vocabSnapshot?.version ?? (semver || 'unpinned'),
        kind: 'capability',
        name: String(type ?? ''),
        source: `${path}/type`,
        reason: message,
      });
      continue;
    }
    if (map && !isObserveFilterMap) {
      if (isChildRunsMap) {
        if (kind !== 'subgraph' && !isCapability) {
          errors.push({ path: path + '/map', message: '동적 child_runs map 은 unit call(verb)·capability 노드에서만 허용된다' });
        }
        if (withPayload && Object.hasOwn(withPayload, '__graphV2MapChildRuns')) {
          errors.push({ path: path + '/with/__graphV2MapChildRuns', message: '동적 map 예약 키를 덮어써 안전 거부한다' });
        }
      } else {
        if (!isCapability) errors.push({ path: path + '/map', message: 'P0 정적 map 은 capability 노드에서만 허용된다' });
        if (typeof map.over === 'string' && typeof map.as === 'string' && Number.isSafeInteger(map.max_parallel)) {
          staticMapSpecs.push({ nodeId: node.id, over: map.over, as: map.as, maxParallel: map.max_parallel as number, ...(typeof map.partial === 'string' ? { partial: map.partial } : {}), ...(mapWhere ? { where: mapWhere } : {}) });
          maxParallel.push(map.max_parallel as number);
        }
      }
    }
    const mappedWithKeys = ['type', 'skill', 'uses', 'packs', 'map', 'post', 'hitl'];
    for (const key of mappedWithKeys) if (node[key] !== undefined && withPayload && Object.hasOwn(withPayload, key))
      errors.push({ path: `${path}/with/` + key, message: 'with.' + key + ' 와 node.' + key + ' 가 충돌해 안전 거부한다' });
    const childRunsMetadata = isChildRunsMap && typeof map?.over === 'string' && typeof map?.as === 'string'
      ? {
        over: map.over,
        as: map.as,
        ...(Number.isSafeInteger(map.max_parallel) ? { maxParallel: map.max_parallel as number } : {}),
        ...(typeof map.partial === 'string' ? { partial: map.partial } : {}),
        ...(mapWhere ? { where: mapWhere } : {}),
        ...(loweredCall ? { call: loweredCall } : {}),
        ...(typeof node.call_entry === 'string' ? { callEntry: node.call_entry } : {}),
        ...(map.fail_fast === true ? { failFast: true } : {}),
      }
      : undefined;
    // CANVAS-PORT-MANAGED-POD — `computer: managed-pod` reaches the capability boundary as node input (the lease wrapper reads it).
    let podPort: ManagedPodPort | undefined;
    if (withPayload && Object.hasOwn(withPayload, 'computer')) errors.push({ path: `${path}/computer`, message: 'computer 포트는 노드의 computer: 하나로만 쓴다 (with.computer 는 쓰지 않는다)' });
    else if (node.computer !== undefined) {
      const parsed = parseComputerPort(node.computer);
      if (parsed.error) errors.push({ path: `${path}/computer`, message: parsed.error });
      else if (parsed.port) podPort = parsed.port;
    }
    if (node.handler !== undefined) {
      if (typeof node.handler !== 'string' || !/^[a-z][a-z0-9-]*$/.test(node.handler)) errors.push({ path: `${path}/handler`, message: 'handler must be a registered handler name' });
      else if (!ours) errors.push({ path: `${path}/handler`, message: 'handlers are only allowed in verified shipped graphs' });
      else if (node.recipe !== undefined || loweredCall || isCapability || requires || kind !== 'agent') errors.push({ path: `${path}/handler`, message: 'handler requires an agent node without recipe, call, or capability' });
      else recipe = `handler:${node.handler}`;
    }
    if (node.recipe !== undefined) {
      if (typeof node.recipe !== 'string') errors.push({ path: `${path}/recipe`, message: 'recipe must be a string' });
      else if (!/^(handler|cmd|approval):\S+$/.test(node.recipe) && !(ours && /^\S+$/.test(node.recipe))) errors.push({ path: `${path}/recipe`, message: 'recipe must name a handler or declared command' });
      else if (!ours) errors.push({ path: `${path}/recipe`, message: 'handler, command and approval recipes are only allowed in verified shipped graphs' });
      else if (loweredCall) errors.push({ path: `${path}/recipe`, message: 'recipe cannot be combined with a unit call' });
      else if (isCapability || memoryAction) errors.push({ path: `${path}/recipe`, message: 'recipe cannot be combined with a capability or memory action' });
      else recipe = node.recipe;
    }
    const v1Input: Record<string, unknown> = {
      ...(node.type === 'verify' && node.gate === 'same-head' ? { gate: node.gate } : {}),
      ...(executeAction && options.sourceNamespace === undefined && options.trustedRecipes ? { action: node.action, ...(node.auto === undefined ? {} : { auto: node.auto }) } : {}),
      ...(withPayload ?? {}),
      ...(browserPort ? { browser: { ...browserPort } } : {}),
      ...(podPort ? { computer: { ...podPort } } : {}),
      ...(type && !(ours && (kind === type || node.recipe !== undefined || node.handler !== undefined)) ? { type } : {}), ...(typeof node.skill === 'string' ? { skill: node.skill } : {}),
      ...(uses ? { uses } : {}), ...(packs ? { packs } : {}),
      ...(inputDeclaration?.memoryScope ? { memoryScope: inputDeclaration.memoryScope } : {}),
      ...(map ? { map: { over: map.over, as: map.as, ...(map.max_parallel === undefined ? {} : { max_parallel: map.max_parallel }), ...(map.partial === undefined ? {} : { partial: map.partial }), ...(map.child_runs === undefined ? {} : { child_runs: map.child_runs }), ...(map.fail_fast === undefined ? {} : { fail_fast: map.fail_fast }), ...(mapWhere ? { where: mapWhere } : {}) } } : {}),
      ...(childRunsMetadata ? { __graphV2MapChildRuns: childRunsMetadata } : {}),
      ...(post ? { post } : {}),
      ...(withPayload?.context === undefined && !bundleExt && !graphExt && !ext && !loopExt && !policyExt
        ? {} : { context: mergeProviderContext(withPayload?.context, mergeContextExt(bundleExt, graphExt, ext, undefined, loopExt, policyExt), `${path}/with/context`, errors) }),
    };
    const maxVisits = Number.isSafeInteger(node.max_visits) && (node.max_visits as number) >= 1 ? node.max_visits as number : 1;
    const callStepLimit = loweredCall ? (nodeBudget?.inner_steps as number | undefined) ?? inferredUnitStepLimit(loweredCall, resolveUnit) : undefined;
    if (loweredCall && callStepLimit === undefined && !options.withoutUnits) errors.push({ path: `${path}/budget/inner_steps`, message: '해결할 수 없는 unit call 은 v2 budget.inner_steps 를 명시해야 한다' });
    const contract = record(node.contract);
    if (node.contract !== undefined && !contract) errors.push({ path: `${path}/contract`, message: 'contract 는 맵이어야 한다' });
    v1Nodes.push({ node_id: node.id, kind, recipe, max_visits: maxVisits, ...(requires ? { requires } : {}),
      ...(childRunsMetadata ? { fan_out: childRunsMetadata.over } : {}),
      ...((memoryAction || node.memory !== undefined) ? { memory: { ...(record(node.memory) ?? {}), ...(memoryAction || type === 'prompt' ? { action: memoryAction ?? 'read' } : {}) } } : {}),
      ...(typeof node.call_entry === 'string' ? { call_entry: node.call_entry } : {}),
      ...(node.hitl === undefined ? {} : { hitl: node.hitl }),
      ...(connectorSecrets ? { secrets: connectorSecrets } : node.secrets === undefined ? {} : { secrets: node.secrets }),
      ...(ours && contract && !loweredCall && !isCapability ? { contract } : {}),
      ...carried(node, forRunner.node),
      ...(loweredCall ? { call: shapedCall ?? loweredCall, budget: { inner_steps: callStepLimit ?? 1 },
        contract: contract ?? {
          inputs: dynVerb ? [...dynVerb.contract.inputs] : ['ask', 'context', 'prior'],
          tools: dynVerb?.contract.tools ?? 'read-only',
          outputs: dynVerb?.contract.outputs ? [...dynVerb.contract.outputs] : ['result', 'evidence'],
        } } : {}),
      ...(isCapability ? { contract: contract ?? {
        inputs: dynCap ? [...dynCap.contract.inputs] : ['input', 'nodeInput', 'outputs'],
        tools: dynCap?.contract.tools ?? 'read-only',
        outputs: dynCap?.contract.outputs ? [...dynCap.contract.outputs] : ['result', 'evidence'],
      } } : {}),
      ...(ours && !Object.keys(v1Input).length && node.with === undefined ? {} : { input: v1Input }) });
    seenNodeIds.add(node.id);
  }
  const nodeIds = new Set(v1Nodes.map(node => node.node_id as string));
  for (const id of terminal) if (!nodeIds.has(id)) v1Nodes.push({ node_id: id, kind: id === 'failed' ? 'observe' : 'gate', recipe: 'none', max_visits: 1 });
  const edgeValues = Array.isArray(doc.edges) ? doc.edges : undefined;
  if (!edgeValues || edgeValues.length === 0) errors.push({ path: `${label}/edges`, message: 'edges 는 비어 있지 않은 목록이어야 한다' });
  const edgeExtByIndex: Array<GraphExtensionMap | undefined> = [];
  const v1Edges: Record<string, unknown>[] = [];
  const hitlExitByNode = new Map<string, ReadonlySet<string>>();
  for (const value of nodesRaw ?? []) {
    const srcNode = record(value);
    if (srcNode?.type === 'hitl' && typeof srcNode.id === 'string' && record(srcNode.hitl)) {
      const opts = (srcNode.hitl as Record<string, unknown>).options;
      const exits = Array.isArray(opts) ? opts.map(o => record(o)?.exit).filter((e): e is string => typeof e === 'string') : [];
      hitlExitByNode.set(srcNode.id, new Set(exits));
    }
  }
  const checkOutcomeVocab = options.enforceOutcomeVocab === true || Boolean(vocabSnapshot);
  for (const [index, value] of (edgeValues ?? []).entries()) {
    const path = `${label}/edges/${index}`; const edge = record(value);
    if (!edge || typeof edge.from !== 'string') { errors.push({ path, message: 'edge.from 이 필요하다' }); continue; }
    const ext = parseExt(combineExt(`${path}/ext`, errors, parseExt(edge.ext, `${path}/ext`, errors),
      namespaceUnmappedExtensions(edge, sourceNamespace, ['from', 'to', 'on', 'map', 'ext', ...own.edge])), `${path}/ext`, errors);
    edgeExtByIndex.push(ext);
    const words = carried(edge, [...forRunner.edge, 'branches', 'join', 'warning_branches', 'when', 'fallback']);
    if (typeof edge.to === 'string') v1Edges.push({ from: edge.from, to: edge.to, ...words });
    else {
      // The runner also derives parallel branches from node needs when no map is declared.
      // Pass the declaration through so its parser can validate the derived join.
      const map = stringMap(edge.map) ?? (edge.map === undefined && (ours || edge.branches !== undefined) ? {} : undefined);
      if (!map) errors.push({ path: `${path}/map`, message: 'edge.map 은 문자열 목적지 맵이어야 한다' });
      else {
        const on = typeof edge.on === 'string' ? edge.on : 'outcome';
        if (checkOutcomeVocab && on === 'outcome') {
          const hitlExits = hitlExitByNode.get(edge.from);
          for (const outcomeName of Object.keys(map)) {
            if (hitlExits?.has(outcomeName) || BUILTIN_OUTCOMES.has(outcomeName) || vocabSnapshot?.outcomes[outcomeName]) continue;
            const message = `미등록 결과 어휘: ${outcomeName}`;
            errors.push({ path: `${path}/map/${outcomeName}`, message });
            options.vocabRegistry?.recordUnregisteredRead({
              version: vocabSnapshot?.version ?? (semver || 'unpinned'),
              kind: 'outcome',
              name: outcomeName,
              source: `${path}/map/${outcomeName}`,
              reason: message,
            });
          }
        }
        v1Edges.push({ from: edge.from, on, ...(edge.map === undefined ? {} : { map }), ...words });
      }
    }
  }
  const hitlNodeIds = (nodesRaw ?? []).flatMap(value => { const node = record(value); return node?.type === 'hitl' && typeof node.id === 'string' ? [node.id] : []; });
  // The legacy land unit has a distinct, non-manifest policy. Its original parser validates every field below.
  // Never grant this exception to member graphs, and never interpret it as an authority manifest.
  const landPolicy = ours && head?.id === 'land' && head.layer === 'unit' && doc.unit !== undefined;
  // Tab utilization's policy is consumed by its reader, not by the graph manifest.
  const tabPolicy = ours && head?.id === 'tab-utilization' && head.layer === 'flow';
  if (tabPolicy) {
    try { parseTabUtilizationPolicy(doc.policy); }
    catch (error) { errors.push({ path: `${label}/policy`, message: error instanceof Error ? error.message : String(error) }); }
  }
  const manifestDoc = landPolicy || tabPolicy ? Object.fromEntries(Object.entries(doc).filter(([key]) => key !== 'policy')) : doc;
  const loweredManifest = lowerV2PolicyKeysToManifest({
    label,
    graphId: typeof head?.id === 'string' ? head.id : '',
    purpose: typeof head?.purpose === 'string' ? head.purpose : '',
    doc: manifestDoc,
    hitlNodeIds,
    errors,
    spaceLock: options.spaceLock,
  });
  if (policyRaw?.hitl !== undefined && policyHitl && (policyHitl.length !== hitlNodeIds.length ||
      hitlNodeIds.some(id => !policyHitl.includes(id)) || policyHitl.some(id => !hitlNodeIds.includes(id))))
    errors.push({ path: label + '/policy/hitl', message: 'policy.hitl 과 type: hitl 노드 목록은 정확히 같아야 한다' });
  if (errors.length) return { errors, warnings, ...(bundleExt ? { bundleExt } : {}) };
  for (const [index, value] of (nodesRaw ?? []).entries()) {
    const sourceNode = record(value);
    if (ours || sourceNode?.type !== 'hitl' || !record(sourceNode.hitl)) continue;
    const rawOptions = (sourceNode.hitl as Record<string, unknown>).options;
    const exits = (Array.isArray(rawOptions) ? rawOptions.map(option => record(option)?.exit).filter((exit): exit is string => typeof exit === 'string') : []).sort();
    const nodeId = typeof sourceNode.id === 'string' ? sourceNode.id : '';
    const edge = (edgeValues ?? []).map(record).find(candidate => candidate?.from === nodeId && candidate.on === 'outcome');
    const edgeMap = stringMap(edge?.map);
    if (!edgeMap || JSON.stringify(Object.keys(edgeMap).sort()) !== JSON.stringify(exits))
      errors.push({ path: `${label}/nodes/${index}/hitl/options`, message: 'HITL 선택지 exit 는 outcome 간선 map 출구와 정확히 같아야 한다' });
  }
  if (errors.length) return { errors, warnings, ...(bundleExt ? { bundleExt } : {}) };
  const version = Number.parseInt(semver, 10);
  const legacyLoop: Record<string, unknown> = {
    ...(typeof loopRaw?.root === 'string' ? { root: loopRaw.root } : {}),
    ...(typeof loopRaw?.parent === 'string' ? { parent: loopRaw.parent } : {}),
    ...(typeof loopRaw?.stage === 'string' ? { stage: loopRaw.stage } : {}),
    ...(loopRaw?.trigger ? { trigger: loopRaw.trigger } : {}),
    ...(loopRaw?.relations ? { relations: loopRaw.relations } : {}),
    ...carried(loopRaw, forRunner.loop),
  };
  const legacy: Record<string, unknown> = { graph_id: head!.id, version, entry_node: entry, terminal_nodes: terminal,
    ...(maxParallel.length ? { max_parallel_nodes: Math.max(...maxParallel) } : {}),
    ...(Object.keys(legacyLoop).length ? { loop: legacyLoop } : {}),
    ...(doc.supervisors === undefined ? {} : { supervisors: doc.supervisors }), ...carried(doc, forRunner.graph),
    ...(landPolicy ? { policy: doc.policy } : {}), nodes: v1Nodes, edges: v1Edges };
  const legacySource = stringifyYaml(legacy);
  const oldLoop = { ...legacyLoop, ...carried(loopRaw, [...forReaders.loop, 'scope', 'authority', 'budget', 'stop_when']) };
  const oldForm = { ...legacy, ...carried(doc, forReaders.graph), ...(tabPolicy ? { policy: doc.policy } : {}), ...(Object.keys(oldLoop).length ? { loop: oldLoop } : {}),
    nodes: v1Nodes.map((node, index) => ({ ...node, ...carried(record(nodesRaw?.[index]), [...forReaders.node.filter(key => key !== 'legacy_literal_input'), 'cap']) })),
    edges: v1Edges.map((edge, index) => ({ ...edge, ...carried(record((doc.edges as unknown[])[index]), forReaders.edge) })) };
  const parsed = parseGraphTemplateYaml(legacySource, label);
  errors.push(...parsed.errors); warnings.push(...parsed.warnings);
  if (!parsed.template || errors.length) return { errors, warnings, ...(bundleExt ? { bundleExt } : {}) };
  const base = parsed.template;
  if (!options.withoutUnits) for (const node of base.nodes.filter(candidate => candidate.kind === 'subgraph' && candidate.call)) {
    try {
      const unit = resolveUnit(node.call!);
      const edge = base.edges.find(candidate => candidate.from === node.nodeId && candidate.on === 'outcome');
      const expectedExits = [...(unit.template.unit?.exits ?? [])].sort();
      const optional = node.input && typeof node.input === 'object' && !Array.isArray(node.input)
        && Object.hasOwn(node.input, 'optional');
      const mappedExits = Object.keys(edge?.map ?? {}).filter(exit => !(optional && exit === 'skip')).sort();
      if (!edge?.map || (optional && !edge.map.skip) || JSON.stringify(expectedExits) !== JSON.stringify(mappedExits))
        errors.push({ path: label + '/nodes/' + node.nodeId + '/exit-map', message: 'unit exits(done/rework/needs-human/failed 등)는 부모 outcome map에 모두 명시해야 한다' });
    } catch { /* unresolved calls require an explicit budget; their exit contract is checked by the runtime resolver */ }
  }
  if (!ours && !options.withoutUnits) collectUntrustedUnitReferenceIssues(base, label, resolveUnit, errors);
  if (errors.length) return { errors, warnings, ...(bundleExt ? { bundleExt } : {}) };
  const declaration: GraphV2Declaration = { apiVersion: 'elanous.dev/graph/v2', sourceVersion: semver,
    layer: head!.layer as 'flow' | 'unit', purpose: head!.purpose as string,
    ...(typeof doc.cap === 'string' ? { cap: doc.cap } : {}), ...(allowRaw ? { allow: allowRaw } : {}),
    ...(forbidRaw ? { forbid: forbidRaw } : {}),
    ...(list(doc.packs) ? { packs: list(doc.packs)! } : {}), ...(record(doc.observe) ? { observe: record(doc.observe)! } : {}),
    ...(list(doc.sims) ? { sims: list(doc.sims)! } : {}),
    ...(policyRaw ? { policy: { ...policyRaw, ...(policyExt ? { ext: policyExt } : {}) } } : {}),
    ...(loopRaw && (stopWhen || loopBudget) ? { loop: { ...(stopWhen ? { stopWhen } : {}), ...(loopBudget ? { budget: loopBudget } : {}) } } : {}),
  };
  const sourceTemplate: GraphTemplateSpec = { ...base, ...(graphExt ? { ext: graphExt } : {}), v2: declaration,
    ...(loopRaw ? { loop: { ...(base.loop ?? {}),
      ...(typeof loopRaw.root === 'string' ? { root: loopRaw.root } : {}), ...(typeof loopRaw.parent === 'string' ? { parent: loopRaw.parent } : {}),
      ...(typeof loopRaw.stage === 'string' ? { stage: loopRaw.stage } : {}),
      ...(record(loopRaw.scope) ? { scope: record(loopRaw.scope)! } : {}),
      ...(record(loopRaw.authority) ? { authority: record(loopRaw.authority)! } : {}),
      ...(record(loopRaw.budget) ? { budget: record(loopRaw.budget)! } : {}), ...(loopExt ? { ext: loopExt } : {}),
    } } : {}),
    nodes: base.nodes.map((node, index): GraphNodeSpec => {
      const original = v1Nodes[index];
      const ext = nodeExtById.get(node.nodeId);
      const v2Input = record(original?.input);
      const incomingExt = Object.fromEntries(base.edges.flatMap((edge, edgeIndex) => {
        const reaches = edge.to === node.nodeId || Object.values(edge.map ?? {}).includes(node.nodeId)
          || Object.values(edge.branches ?? {}).some(destinations => destinations.includes(node.nodeId));
        return reaches && edgeExtByIndex[edgeIndex] ? [[`edge-${edgeIndex}`, edgeExtByIndex[edgeIndex]!]] : [];
      }));
      const edgeScope = Object.keys(incomingExt).length ? incomingExt as GraphExtensionMap : undefined;
      return { ...node, ...(typeof record(nodesRaw?.[index])?.cap === 'string' ? { cap: record(nodesRaw?.[index])!.cap as string } : {}), ...(ext ? { ext } : {}), ...(nodePostById.get(node.nodeId) ? { postconditions: nodePostById.get(node.nodeId) } : {}),
        ...(v2Input ? { input: { ...v2Input, ...(v2Input.context === undefined && !bundleExt && !graphExt && !ext && !edgeScope && !loopExt && !policyExt
          ? {} : { context: mergeProviderContext(v2Input.context, mergeContextExt(bundleExt, graphExt, ext, edgeScope, loopExt, policyExt), `${label}/nodes/${index}/context`, errors) }) } } : {}),
        ...(ext || graphExt || bundleExt || edgeScope || loopExt || policyExt ? { context: { ext: mergeContextExt(bundleExt, graphExt, ext, edgeScope, loopExt, policyExt) } } : {}) };
    }),
    edges: base.edges.map((edge, index) => ({ ...edge, ...(edgeExtByIndex[index] ? { ext: edgeExtByIndex[index] } : {}) })),
  };
  if (errors.length) return { errors, warnings, ...(bundleExt ? { bundleExt } : {}) };
  const template = lowerStaticMaps(sourceTemplate, staticMapSpecs, errors, label);
  if (errors.length) return { errors, warnings, ...(bundleExt ? { bundleExt } : {}) };
  if (ours) for (const node of template.nodes) {
    const original = (nodesRaw ?? []).map(record).find(item => item?.id === node.nodeId);
    if (original?.legacy_literal_input === true) markOldFormLiteralInput(node.input);
  }
  const ledgerExtensions: NonNullable<LowerGraphV2Result['ledgerExtensions']> = { graphHash: graphVersionHash(template), ext: {
    ...(bundleExt ? { bundle: bundleExt } : {}), ...(graphExt ? { graph: graphExt } : {}),
    nodes: Object.fromEntries([...nodeExtById].filter((entry): entry is [string, GraphExtensionMap] => entry[1] !== undefined).map(([id, ext]) => [id, ext])),
    edges: base.edges.map((edge, index) => ({ index, from: edge.from, ...(edgeExtByIndex[index] ? { ext: edgeExtByIndex[index] } : {}) })),
    ...(loopExt ? { loop: loopExt } : {}), ...(policyExt ? { policy: policyExt } : {}),
  } };
  return {
    oldForm,
    template,
    errors,
    warnings,
    ...(bundleExt ? { bundleExt } : {}),
    ...(loweredManifest ? { manifest: loweredManifest } : {}),
    ledgerExtensions,
  };
}
