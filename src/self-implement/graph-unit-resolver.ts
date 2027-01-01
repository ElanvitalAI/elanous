import { createHash } from 'node:crypto';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parse as parseYaml, stringify as stringifyYaml } from 'yaml';
import { getElanousConfigDir } from '../elanous-config-dir.js';
import { parseGraphTemplateYaml, type GraphParseResult, type GraphTemplateSpec } from './graph-yaml.js';
import { flattenGraphUnits, type StaticGraphUnit } from './graph-unit-flatten.js';

export type ResolvedGraphUnit = StaticGraphUnit & {
  readonly hash: string;
  readonly source?: string;
  readonly definition?: 'standalone' | 'component';
};

export class UnitNotFoundError extends Error {
  constructor(call: string) {
    super(`unit not found: ${call}`);
    this.name = 'UnitNotFoundError';
  }
}

type UnitCandidate = (ResolvedGraphUnit & { readonly priority: 'standalone' | 'component' }) |
  { readonly path: string; readonly version: unknown; readonly error: string; readonly priority: 'standalone' | 'component' };
type UnitIndex = Map<string, UnitCandidate[]>;
type IndexCache = Map<string, UnitIndex>;

type ParsedUnitFile = { source: string; result: GraphParseResult };
type IndexedDirectory = { files: Map<string, string>; index: UnitIndex };
const parsedUnitFileCache = new Map<string, ParsedUnitFile>();
const indexedDirectoryCache = new Map<string, IndexedDirectory>();

function parseUnitFile(path: string, source: string): GraphParseResult {
  const cached = parsedUnitFileCache.get(path);
  if (cached?.source === source) return cached.result;
  const result = parseGraphTemplateYaml(source, path);
  if (parsedUnitFileCache.size >= 2000) parsedUnitFileCache.clear();
  parsedUnitFileCache.set(path, { source, result });
  return result;
}

function looseTopLevelScalar(source: string, key: string): unknown {
  const match = source.match(new RegExp(`^${key}:\\s*(.*?)\\s*(?:#.*)?$`, 'm'));
  if (!match) return undefined;
  try { return (parseYaml(`value: ${match[1] ?? ''}`) as { value?: unknown }).value; }
  catch { return match[1]?.trim(); }
}

/** A runner snapshot (`<run>.json.graph`) holds a copy of a graph that already ran. It is not a unit root: indexing it
 *  would let that copy win over the shipped unit beside the caller (a Play resume keeps parent and child snapshots in one state dir). */
function isRunSnapshotDir(name: string): boolean {
  return name.endsWith('.json.graph');
}

function indexUnits(dir: string): UnitIndex {
  const byId: UnitIndex = new Map();
  const yamlFiles = (root: string): string[] => readdirSync(root, { withFileTypes: true }).flatMap(entry => {
    const path = join(root, entry.name);
    // Neither run state nor its graph snapshots are unit definitions for callers.
    if (entry.isDirectory()) return entry.name === 'graph-runs' || isRunSnapshotDir(entry.name) ? [] : yamlFiles(path);
    return entry.isFile() && /\.ya?ml$/.test(entry.name) && entry.name !== 'recipes.yaml' && entry.name !== 'recipes.yml' ? [path] : [];
  });
  const paths = yamlFiles(dir);
  const sources = new Map<string, string>();
  const cachedDirectory = indexedDirectoryCache.get(dir);
  let unchanged = cachedDirectory?.files.size === paths.length;
  for (const path of paths) {
    const source = readFileSync(path, 'utf8');
    sources.set(path, source);
    if (cachedDirectory?.files.get(path) !== source) unchanged = false;
  }
  if (unchanged && cachedDirectory) return cachedDirectory.index;
  for (const path of paths) {
    const source = sources.get(path)!;
    let header: unknown;
    try {
      header = parseYaml(source);
      if (source.includes('elanous.dev/graph/v2')) header = (require('../graph-v2/graph-document.js') as typeof import('../graph-v2/graph-document.js')).graphDocument(source, path);
    }
    catch (error) {
      // A malformed YAML document can still explicitly declare a graph ID and
      // unit header. Keep that broken declaration visible to block fallback.
      const id = looseTopLevelScalar(source, 'graph_id');
      if (typeof id !== 'string') continue;
      const fileName = basename(path);
      const dedicated = fileName === `${id}.unit.yaml` || fileName === `${id}.unit.yml`;
      if (!dedicated && !/^unit\s*:/m.test(source)) continue;
      const candidates = byId.get(id) ?? [];
      candidates.push({
        path,
        version: looseTopLevelScalar(source, 'version'),
        error: `YAML parsing failed: ${error instanceof Error ? error.message : String(error)}`,
        priority: dedicated ? 'component' : 'standalone',
      });
      byId.set(id, candidates);
      continue;
    }
    if (!header || typeof header !== 'object' || Array.isArray(header)) continue;
    const document = header as Record<string, unknown>;
    const id = document.graph_id;
    if (typeof id !== 'string') continue;
    const version: unknown = document.version;
    const fileName = basename(path);
    const dedicated = fileName === `${id}.unit.yaml` || fileName === `${id}.unit.yml`;
    const profiles = document.profiles;
    const hasUnitProfile = profiles !== undefined && profiles !== null && typeof profiles === 'object' && !Array.isArray(profiles) &&
      Object.hasOwn(profiles, 'unit');
    const priority = dedicated || hasUnitProfile ? 'component' : 'standalone';
    let candidateSource = source;
    let profileError: string | undefined;
    if (profiles !== undefined) {
      if (!profiles || typeof profiles !== 'object' || Array.isArray(profiles) || Object.keys(profiles).some((key) => key !== 'unit')) {
        profileError = 'profiles 는 unit 부품 정의만 포함할 수 있다';
      } else if (!Object.hasOwn(profiles, 'unit')) {
        profileError = 'profiles 에 unit 정의가 없다';
      } else {
        const profile = (profiles as Record<string, unknown>).unit;
        const supported = ['entry_node', 'terminal_nodes', 'nodes', 'edges', 'unit', 'max_parallel_nodes', 'allowance'];
        if (!profile || typeof profile !== 'object' || Array.isArray(profile) ||
            Object.keys(profile).some((key) => !supported.includes(key)) ||
            !Object.hasOwn(profile, 'nodes') || !Object.hasOwn(profile, 'edges')) {
          profileError = 'profiles.unit 은 nodes·edges 를 가진 부품 그래프 덮어쓰기여야 한다';
        } else {
          const merged = { ...document, ...(profile as Record<string, unknown>) };
          delete merged.profiles;
          candidateSource = stringifyYaml(merged);
        }
      }
    }
    if (!profileError && !Object.hasOwn(document, 'unit') && !dedicated && !hasUnitProfile) continue;
    const parsed: GraphParseResult = profileError
      ? { errors: [{ path, message: profileError }], warnings: [] }
      : parseUnitFile(path, candidateSource);
    if (parsed.errors.length) {
      if (!Object.hasOwn(document, 'unit') && !dedicated && !hasUnitProfile) continue;
      const candidates = byId.get(id) ?? [];
      candidates.push({ path, version, priority, error: parsed.errors.map((issue) => issue.message).join('; ') || 'unit header missing' });
      byId.set(id, candidates);
      continue;
    }
    if (!parsed.template?.unit) {
      if (!dedicated && !hasUnitProfile) continue;
      const candidates = byId.get(id) ?? [];
      candidates.push({ path, version, priority, error: 'component graph unit contract missing' });
      byId.set(id, candidates);
      continue;
    }
    const candidates = byId.get(id) ?? [];
    candidates.push({ path, template: parsed.template, source: candidateSource, definition: priority,
      priority, hash: createHash('sha256').update(candidateSource).digest('hex') });
    byId.set(id, candidates);
  }
  indexedDirectoryCache.set(dir, { files: sources, index: byId });
  return byId;
}

/** Resolve unit calls with the runner's existing precedence and version contract. */
export function resolveGraphUnit(call: string, callerPath: string, cache?: IndexCache): ResolvedGraphUnit {
  // WEAVE-ORGAN-NODE: `organ:<id>@^1` is the organ branch (graph-runner/runner/organ-unit.ts · a one-node component unit from
  // graphs/loop-agents/_organs/organ-unit-frame.yaml) — loaded lazily so this module keeps no static edge to the runner
  if (call.startsWith('organ:')) {
    const { resolveOrganUnit } = require('../graph-runner/runner/organ-unit.js') as typeof import('../graph-runner/runner/organ-unit.js');
    return resolveOrganUnit(call, callerPath);
  }
  // WEAVE-ELAN-NODE: `elan:<template>@^1` is the Elan cell branch (graph-runner/runner/elan-unit.ts)
  if (call.startsWith('elan:')) {
    const { resolveElanUnit } = require('../graph-runner/runner/elan-unit.js') as typeof import('../graph-runner/runner/elan-unit.js');
    return resolveElanUnit(call, callerPath);
  }
  // Keep Union execution out of browser and desktop bundles until a Union call is resolved.
  if (call.startsWith('union:')) {
    const module = require(['..', 'graph-runner', 'runner', 'union-unit.js'].join('/')) as typeof import('../graph-runner/runner/union-unit.js');
    return module.resolveUnionUnit(call, callerPath);
  }
  const [id, requested] = call.split('@');
  const repo = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
  const directories = [join(dirname(callerPath), 'units'), dirname(callerPath), join(repo, 'graphs', 'units'), join(getElanousConfigDir(), 'graphs', 'units')];
  for (const dir of directories) {
    if (!existsSync(dir)) continue;
    const byId = cache?.get(dir) ?? indexUnits(dir);
    if (cache && !cache.has(dir)) cache.set(dir, byId);
    const matches = (byId.get(id!) ?? []).filter((candidate) => {
      const version = 'template' in candidate ? candidate.template.version : candidate.version;
      if (!('template' in candidate) && (typeof version !== 'number' || !Number.isFinite(version))) return true;
      return requested === String(version) || requested === `^${version}`;
    });
    const bestPriority = matches.some((candidate) => candidate.priority === 'component') ? 'component' : 'standalone';
    const preferred = matches.filter((candidate) => candidate.priority === bestPriority);
    if (preferred.length > 1) throw new Error(`ambiguous unit: ${call}`);
    if (preferred.length) {
      const match = preferred[0]!;
      if (!('template' in match)) throw new Error(`invalid graph unit: ${call} at ${match.path}: ${match.error}`);
      return match;
    }
  }
  throw new UnitNotFoundError(call);
}

export function createGraphUnitResolver(): (call: string, callerPath: string) => ResolvedGraphUnit {
  const cache: IndexCache = new Map();
  return (call, callerPath) => resolveGraphUnit(call, callerPath, cache);
}

/** Shared server-side static view used by PWA, anatomy, and runner verification. */
export function flattenGraphTemplate(graph: GraphTemplateSpec, graphPath: string): GraphTemplateSpec {
  return flattenGraphUnits(graph, graphPath, createGraphUnitResolver());
}
