import { parseCapabilityDiscovery, parseCapabilityRequirements } from './capability-discovery.js';
import { compilePluginUiSection } from './plugin-ui.js';
import { existsSync, readFileSync, realpathSync } from 'node:fs';
import { isAbsolute, join, relative, resolve, sep } from 'node:path';
import { parse as parseYaml } from 'yaml';

type Dict = Record<string, unknown>;

function record(value: unknown, label: string): Dict {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error(`${label} must be an object`);
  return value as Dict;
}

function strings(value: unknown, label: string, defaultValue: string[] = []): string[] {
  const list = value === undefined ? defaultValue : value;
  if (!Array.isArray(list) || !list.every(item => typeof item === 'string' && item.trim())) {
    throw new Error(`${label} must be a string array`);
  }
  if (new Set(list).size !== list.length) throw new Error(`${label} must not contain duplicates`);
  return list as string[];
}

function graphPath(root: string, asset: string): string {
  if (!asset || asset.includes('\0') || isAbsolute(asset) || asset.split(/[\\/]/).includes('..')) {
    throw new Error(`unsafe graph asset: ${asset}`);
  }
  const path = resolve(root, asset);
  if (path !== root && !path.startsWith(`${root}${sep}`)) throw new Error(`unsafe graph asset: ${asset}`);
  if (!existsSync(path)) throw new Error(`graph asset not found: ${asset}`);
  const actual = realpathSync(path);
  const rel = relative(realpathSync(root), actual);
  if (rel === '..' || rel.startsWith(`..${sep}`) || isAbsolute(rel)) throw new Error(`graph asset escapes plugin root: ${asset}`);
  return actual;
}

/** LOOP-AGENTS-AS-PLUGINS P3: one loop agent package = one plugin. `loopAgent:` points at `…/graphs/loop-agents/<id>/agent.yaml`;
 *  the plugin's id · name · version · description are COMPILED from that agent.yaml manifest (never repeated in plugin.yaml),
 *  its trigger shim is `…/graphs/triggers/<wake.registered_as>.yaml`. Install bundles both into the package (graphs/…). */
export interface PluginLoopAgentRef { readonly id: string; readonly name: string; readonly version: string; readonly description: string; readonly agent: string; readonly trigger: string; readonly kpis: readonly string[] }
export function readLoopAgentRef(root: string, ref: unknown): PluginLoopAgentRef {
  if (typeof ref !== 'string' || !ref || ref.includes('\0') || isAbsolute(ref) || !ref.endsWith('/agent.yaml')) throw new Error('plugin.yaml loopAgent must be a relative path to …/graphs/loop-agents/<id>/agent.yaml');
  const parts = ref.split('/');
  const id = parts.at(-2) ?? '';
  if (parts.at(-3) !== 'loop-agents' || parts.at(-4) !== 'graphs' || !/^[a-z0-9][a-z0-9-]{1,39}$/.test(id)) throw new Error(`plugin.yaml loopAgent must point at graphs/loop-agents/<id>/agent.yaml: ${ref}`);
  // the source tree: the pointer (shared with the repo's graphs/) · an installed package: the bundled copy (graphs/ inside it)
  const pointed = resolve(root, ref); const bundled = join(root, 'graphs', 'loop-agents', id, 'agent.yaml');
  const path = existsSync(pointed) ? pointed : existsSync(bundled) ? bundled : null;
  if (!path) throw new Error(`plugin.yaml loopAgent not found: ${ref}`);
  const doc = record(parseYaml(readFileSync(path, 'utf8')), ref);
  if (typeof doc.apiVersion !== 'string' || !doc.apiVersion.startsWith('elanous/loop-agent@')) throw new Error(`${ref} apiVersion must be elanous/loop-agent@<n>`);
  const man = record(doc.manifest, `${ref} manifest`); const ident = record(doc.identity, `${ref} identity`);
  if (ident.id !== id) throw new Error(`${ref} identity.id ${String(ident.id)} ≠ its directory ${id}`);
  if (man.name !== id) throw new Error(`${ref} manifest.name must equal identity.id (${id}) — it is the plugin id`);
  if (typeof man.version !== 'string' || !/^\d+\.\d+\.\d+(?:[-+][A-Za-z0-9.-]+)?$/.test(man.version)) throw new Error(`${ref} manifest.version is invalid`);
  const wake = record(doc.wake ?? {}, `${ref} wake`);
  const shimId = wake.registered_as;
  if (typeof shimId !== 'string' || !/^[a-z][a-z0-9-]{0,62}$/.test(shimId)) throw new Error(`${ref} wake.registered_as is required — the trigger shim the registry ticks`);
  const trigger = [...parts.slice(0, -3), 'triggers', `${shimId}.yaml`].join('/');
  if (!existsSync(resolve(root, trigger)) && !existsSync(join(root, 'graphs', 'triggers', `${shimId}.yaml`))) throw new Error(`${ref}: trigger shim ${trigger} not found`);
  const provides = record(man.provides ?? {}, `${ref} manifest.provides`);
  const kpis = Array.isArray(provides.kpis) ? provides.kpis.filter((k): k is string => typeof k === 'string') : [];
  return { id, name: id, version: man.version, description: typeof man.description === 'string' ? man.description : '', agent: ref, trigger, kpis };
}

/** ELAN-ORGAN-PLUGIN-PACK: one organ = one plugin pack. `organ:` points at `graphs/loop-agents/_organs/<id>/organ.yaml` INSIDE the
 *  pack (never outside it); each task member's template must ship in the pack too (`graphs/loop-agents/_templates/<t>/agent.yaml`)
 *  — the pack is the whole organ, installable into an install that has never seen it. */
export interface PluginOrganRef { readonly id: string; readonly organ: string; readonly templates: readonly string[] }
export function readOrganRef(root: string, ref: unknown): PluginOrganRef {
  if (typeof ref !== 'string' || !ref.endsWith('/organ.yaml')) throw new Error('plugin.yaml organ must be a relative path to graphs/loop-agents/_organs/<id>/organ.yaml');
  const parts = ref.replace(/^\.\//, '').split('/');
  const id = parts.at(-2) ?? '';
  if (parts.length !== 5 || parts[0] !== 'graphs' || parts[1] !== 'loop-agents' || parts[2] !== '_organs' || !/^[a-z0-9][a-z0-9-]{1,39}$/.test(id))
    throw new Error(`plugin.yaml organ must be graphs/loop-agents/_organs/<id>/organ.yaml inside the pack: ${ref}`);
  const doc = record(parseYaml(readFileSync(graphPath(root, ref), 'utf8')), ref);
  if (doc.apiVersion !== 'elanous/elan-organ@1') throw new Error(`${ref} apiVersion must be elanous/elan-organ@1`);
  if (doc.id !== id) throw new Error(`${ref} id ${String(doc.id)} ≠ its directory ${id}`);
  const members = Array.isArray(doc.members) ? doc.members : [];
  const templates = [...new Set(members.map(m => (m && typeof m === 'object' && (m as Dict).kind === 'task' ? (m as Dict).template : null))
    .filter((t): t is string => typeof t === 'string'))];
  for (const t of templates) {
    if (!/^[a-z0-9][a-z0-9-]{1,39}$/.test(t)) throw new Error(`${ref}: template ${t} is not a template id`);
    graphPath(root, `graphs/loop-agents/_templates/${t}/agent.yaml`);
  }
  return { id, organ: parts.join('/'), templates };
}

/** Compile a declarative plugin.yaml and its graph headers into the committed Agent Plugins JSON manifest. */
export function compilePluginYaml(pluginDir: string): string {
  const root = realpathSync(pluginDir);
  const yamlPath = join(root, 'plugin.yaml');
  const source = readFileSync(yamlPath, 'utf8');
  const raw = record(parseYaml(source), 'plugin.yaml');
  if (raw.apiVersion !== 'elanous.dev/plugin/v2') throw new Error('plugin.yaml apiVersion must be elanous.dev/plugin/v2');
  const allowedKeys = new Set(['apiVersion', 'id', 'name', 'version', 'description', 'loopAgent', 'organ', 'graphs', 'graphProviders', 'capabilities', 'ext',
    'trust', 'contributes', 'skills', 'packs', 'sims', 'scenes', 'handlers', 'dependencies', 'httpGet', 'ui',
    'whenToUse', 'inputs', 'outputs', 'examples', 'requires', 'nodes', 'extensions']);
  const unknownKeys = Object.keys(raw).filter(key => !allowedKeys.has(key));
  if (unknownKeys.length) throw new Error(`plugin.yaml has unsupported keys: ${unknownKeys.join(', ')}`);
  const loopAgent = raw.loopAgent === undefined ? null : readLoopAgentRef(root, raw.loopAgent);
  if (loopAgent) {
    const repeated = ['id', 'name', 'version', 'description'].filter(k => raw[k] !== undefined);
    if (repeated.length) throw new Error(`plugin.yaml with loopAgent must not repeat ${repeated.join(', ')} — compiled from the agent.yaml manifest`);
  }
  const id = loopAgent?.id ?? raw.id;
  const name = loopAgent?.name ?? raw.name;
  const version = loopAgent?.version ?? raw.version;
  if (typeof id !== 'string' || !/^[a-z0-9][a-z0-9-]{1,39}$/.test(id)) throw new Error('plugin.yaml id is invalid');
  if (typeof name !== 'string' || !name.trim()) throw new Error('plugin.yaml name must be nonempty');
  if (typeof version !== 'string' || !/^\d+\.\d+\.\d+(?:[-+][A-Za-z0-9.-]+)?$/.test(version)) throw new Error('plugin.yaml version is invalid');
  const graphAssets = strings(raw.graphs, 'plugin.yaml graphs');
  const httpGet = raw.httpGet === undefined ? undefined : record(raw.httpGet, 'plugin.yaml httpGet');
  if (httpGet && (typeof httpGet.path !== 'string' || !httpGet.path.startsWith('/v1/')
    || /[?#\\]/.test(httpGet.path) || typeof httpGet.handler !== 'string'
    || !Object.hasOwn(record(raw.handlers, 'plugin.yaml handlers'), httpGet.handler))) {
    throw new Error('plugin.yaml httpGet requires a /v1/ path and a declared handler');
  }
  const uiManifest = raw.ui === undefined ? undefined : compilePluginUiSection(root, raw.ui, id);
  const organ = raw.organ === undefined ? null : readOrganRef(root, raw.organ);
  const extensions = raw.extensions === undefined ? {} : record(raw.extensions, 'plugin.yaml extensions');
  const elanous = extensions['ai.elanous'] === undefined ? {} : record(extensions['ai.elanous'], 'plugin.yaml extensions.ai.elanous');
  const nodes = raw.nodes === undefined ? elanous.nodes : raw.nodes;
  const hasNodes = Array.isArray(nodes) && nodes.length > 0;
  if (!graphAssets.length && !httpGet && !loopAgent && !uiManifest && !organ && !hasNodes) {
    throw new Error('plugin.yaml must declare at least one graph or another supported contribution');
  }
  const graphProviders = raw.graphProviders === undefined ? {} : record(raw.graphProviders, 'plugin.yaml graphProviders');
  for (const [graphAsset, value] of Object.entries(graphProviders)) {
    const normalizedGraphAsset = graphAsset.replace(/^\.\//, '');
    if (!graphAssets.some(asset => asset.replace(/^\.\//, '') === normalizedGraphAsset))
      throw new Error(`plugin.yaml graphProviders references an undeclared graph: ${graphAsset}`);
    const provider = record(value, `plugin.yaml graphProviders.${graphAsset}`);
    if (typeof provider.module !== 'string' || typeof provider.factory !== 'string'
      || !/^[A-Za-z_$][A-Za-z0-9_$]*$/.test(provider.factory))
      throw new Error(`plugin.yaml graphProviders.${graphAsset} requires module and factory`);
    const moduleParts = provider.module.split('/');
    if (!provider.module.startsWith('src/graph-runner/') || !provider.module.endsWith('.ts')
      || moduleParts.some(part => !part || part === '.' || part === '..'))
      throw new Error(`plugin.yaml graphProviders.${graphAsset}.module must be a shared graph-runner TypeScript module`);
  }
  const contributes = raw.contributes === undefined ? {} : record(raw.contributes, 'plugin.yaml contributes');
  const skills = raw.skills === undefined ? [] : raw.skills;
  if (!Array.isArray(skills)) throw new Error('plugin.yaml skills must be an array');
  for (const [idx, value] of skills.entries()) {
    const skill = record(value, `plugin.yaml skills[${idx}]`);
    if (typeof skill.id !== 'string' || !skill.id.trim() || typeof skill.path !== 'string') {
      throw new Error(`plugin.yaml skills[${idx}] requires id and path`);
    }
    graphPath(root, skill.path);
  }
  if (contributes.skills !== undefined) {
    if (!Array.isArray(contributes.skills)) throw new Error('plugin.yaml contributes.skills must be an array');
    for (const [idx, value] of contributes.skills.entries()) {
      if (typeof value === 'string') continue;
      const skill = record(value, `plugin.yaml contributes.skills[${idx}]`);
      if (skill.path === undefined) continue;
      if (typeof skill.path !== 'string') throw new Error(`plugin.yaml contributes.skills[${idx}].path must be a string`);
      graphPath(root, skill.path);
    }
  }
  const packs = raw.packs === undefined ? [] : raw.packs;
  if (!Array.isArray(packs)) throw new Error('plugin.yaml packs must be an array');
  for (const [idx, value] of packs.entries()) {
    const pack = record(value, `plugin.yaml packs[${idx}]`);
    if (typeof pack.id !== 'string' || !pack.id.trim() || typeof pack.path !== 'string') {
      throw new Error(`plugin.yaml packs[${idx}] requires id and path`);
    }
    graphPath(root, pack.path);
  }
  const sims = strings(raw.sims, 'plugin.yaml sims');
  for (const sim of sims) graphPath(root, sim);
  const scenes = strings(raw.scenes, 'plugin.yaml scenes');
  for (const scene of scenes) graphPath(root, scene);
  const handlers = raw.handlers === undefined ? {} : record(raw.handlers, 'plugin.yaml handlers');
  for (const [id, value] of Object.entries(handlers)) {
    const handler = record(value, `plugin.yaml handlers.${id}`);
    if (typeof handler.module !== 'string') throw new Error(`plugin.yaml handlers.${id}.module is required`);
    graphPath(root, handler.module);
  }
  if (raw.trust !== undefined && !['builtin', 'official', 'community', 'local'].includes(String(raw.trust))) {
    throw new Error('plugin.yaml trust must be builtin | official | community | local');
  }

  const graphManifests: Dict = Object.create(null) as Dict;
  for (const asset of graphAssets) {
    const file = graphPath(root, asset);
    const graph = record(parseYaml(readFileSync(file, 'utf8')), asset);
    if (graph.apiVersion !== 'elanous.dev/graph/v2') throw new Error(`${asset} apiVersion must be elanous.dev/graph/v2`);
    const header = record(graph.graph, `${asset} graph`);
    const graphId = header.id;
    const purpose = header.purpose;
    if (typeof graphId !== 'string' || !/^[a-z0-9][a-z0-9-]*$/.test(graphId)) throw new Error(`${asset} graph.id is invalid`);
    if (typeof purpose !== 'string' || !purpose.trim()) throw new Error(`${asset} graph.purpose must be nonempty`);
    if (Object.hasOwn(graphManifests, graphId)) throw new Error(`duplicate graph id: ${graphId}`);
    const allow = record(graph.allow ?? {}, `${asset} allow`);
    const policy = record(graph.policy ?? {}, `${asset} policy`);
    const observe = graph.observe === undefined ? undefined : record(graph.observe, `${asset} observe`);
    const hitl = strings(policy.hitl, `${asset} policy.hitl`);
    const manifestPolicy = Object.fromEntries(Object.entries(policy).filter(([key]) =>
      !['hitl', 'disclaimers', 'forbid_recipes'].includes(key)));
    graphManifests[graphId] = {
      purpose,
      allow: {
        recipes: strings(allow.recipes, `${asset} allow.recipes`),
        skills: strings(allow.skills, `${asset} allow.skills`),
        domainPacks: strings(graph.packs, `${asset} packs`),
      },
      ...(Object.keys(manifestPolicy).length ? { policy: manifestPolicy } : {}),
      hitl,
      ...(observe ? { observe: { categories: strings(observe.categories, `${asset} observe.categories`) } } : {}),
    };
  }

  const discovery = parseCapabilityDiscovery(raw);
  if (discovery) parseCapabilityRequirements(record(raw.requires, 'plugin.yaml requires'), true);
  const manifest = {
    $schema: 'https://antigravity.google/schemas/v1/plugin.json',
    id,
    name,
    version,
    ...(raw.dependencies === undefined ? {} : { dependencies: record(raw.dependencies, 'plugin.yaml dependencies') }),
    ...(loopAgent ? { description: loopAgent.description } : typeof raw.description === 'string' ? { description: raw.description } : {}),
    ...(discovery ?? {}),
    ...(raw.requires === undefined ? {} : { requires: record(raw.requires, 'plugin.yaml requires') }),
    ...(Object.keys(contributes).length || skills.length ? { contributes: {
      ...contributes, ...(skills.length ? { skills } : {}),
    } } : {}),
    extensions: { 'ai.elanous': {
      graphs: graphAssets,
      ...(nodes === undefined ? {} : { nodes }),
      ...(Object.keys(graphProviders).length ? { graphProviders } : {}),
      graphManifests,
      capabilities: strings(raw.capabilities, 'plugin.yaml capabilities'),
      ...(raw.trust === undefined ? {} : { authoredTrust: raw.trust }),
      ...(packs.length ? { packs } : {}),
      ...(sims.length ? { sims } : {}),
      ...(scenes.length ? { scenes } : {}),
      ...(Object.keys(handlers).length ? { handlers } : {}),
      ...(httpGet ? { httpGet } : {}),
      ...(uiManifest ? { ui: uiManifest } : {}),
      ...(raw.ext === undefined ? {} : { ext: record(raw.ext, 'plugin.yaml ext') }),
      ...(loopAgent ? { loopAgents: [{ id: loopAgent.id, agent: loopAgent.agent, trigger: loopAgent.trigger, kpis: loopAgent.kpis }] } : {}),
      ...(organ ? { organs: [{ id: organ.id, organ: organ.organ, templates: organ.templates }] } : {}),
    } },
  };
  return `${JSON.stringify(manifest, null, 2)}\n`;
}

/** Read both authoring and generated forms; stale or hand-edited JSON fails closed. */
export function readPluginYamlGeneratedManifest(pluginDir: string): Dict | undefined {
  const yamlPath = join(pluginDir, 'plugin.yaml');
  if (!existsSync(yamlPath)) return undefined;
  const expected = compilePluginYaml(pluginDir);
  const jsonPath = join(pluginDir, 'plugin.json');
  if (!existsSync(jsonPath)) throw new Error('plugin.yaml requires committed generated plugin.json');
  const committed = readFileSync(jsonPath, 'utf8');
  if (committed !== expected) throw new Error('plugin.json is stale; regenerate it from plugin.yaml');
  return JSON.parse(expected) as Dict;
}
