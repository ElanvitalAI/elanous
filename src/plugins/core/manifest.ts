import { parseCapabilityDiscovery, parseCapabilityRequirements, type CapabilityDiscoveryMetadata } from './capability-discovery.js';
import { parse as parseYaml } from 'yaml';
import { parseAtelierProduct } from '../../atelier-product.js';
import { isDeepStrictEqual } from 'node:util';
import { parseStudio, unknownStudioPacks, type StudioDeclaration } from './studio.js';
import { existsSync, readFileSync } from 'fs';
import { join } from 'path';
import type { Keybinding, PluginDependency, SlashCommand } from './types.js';
import type { PromptKind, PromptScope, PromptTargetSlot } from '../../prompt-bank/types.js';
import type {
  MissionDefinition,
  MissionKeepPolicy,
} from '../../plugin-missions/types.js';
import { MISSION_DEFAULTS } from '../../plugin-missions/types.js';
import type {
  SkillWorkflow,
  SkillWorkflowStep,
  WorkflowStepKind,
  WorkflowStepOnError,
} from '../../plugin-workflows/types.js';
import { WORKFLOW_DEFAULTS } from '../../plugin-workflows/types.js';
import { readPluginYamlGeneratedManifest } from './plugin-yaml.js';
import { SECRET_SHAPE } from '../../secret/supply.js';
import type { PluginTaskContribution } from './task-types.js';

export type PluginSource = 'builtin' | 'user' | 'workspace' | 'installed';

export type PluginCapability =
  | { kind: 'process:spawn'; commands?: string[] }
  | { kind: 'process:exec'; command?: string; commands?: string[]; args?: string[] }
  | { kind: 'fs:read'; roots?: string[] }
  | { kind: 'fs:write'; roots?: string[] }
  | { kind: 'network'; hosts?: string[] }
  | { kind: 'network:fetch'; host?: string; hosts?: string[]; path?: string[] }
  | { kind: 'clipboard' }
  | { kind: 'clipboard:read' }
  | { kind: 'clipboard:write' }
  | { kind: 'display:surface' }
  | { kind: 'display:agent-surface' }
  | { kind: 'display:attention' }
  | { kind: string; [key: string]: unknown };

export interface PluginManifestContributes {
  /** Persona YAML templates shipped by this pack. */
  bots?: string[];
  commands?: Array<Pick<SlashCommand, 'name' | 'description' | 'aliases' | 'hidden'>>;
  keybindings?: Keybinding[];
  widgets?: PluginWidgetContribution[];
  panes?: PluginPaneContribution[];
  views?: PluginViewContribution[];
  modals?: PluginModalContribution[];
  themes?: Array<{ id: string; label?: string; path: string }>;
  tasks?: PluginTaskContribution[];
  aiTools?: PluginAIToolContribution[];
  prompts?: PluginPromptContribution[];
  /** PX-1: agent definitions. Resolved at startup by the agent-team
   *  loader into AgentDefinition objects (plugin-builtin layer). */
  agents?: PluginAgentContribution[];
  /** PX-3: turn-level hooks (Turn / Message / ToolCall / SubagentSpawn
   *  / StateRestore). This manifest entry carries SHELL-command hooks
   *  only; in-process hooks register through ctx.hooks.register at
   *  activate time. See src/plugin-hooks/ and 내부 문서 `PLUGIN-HOOKS`. */
  hooks?: PluginHookContribution[];
  /** PX-4: declarative missions — goal + evaluator (shell command
   *  "done yet?"). Runtime wires each entry as a Turn hook so
   *  evaluation rides the normal LLM turn loop. See
   *  src/plugin-missions/ and 내부 문서 `PLUGIN-MISSIONS-WORKFLOWS`. */
  missions?: MissionDefinition[];
  /** PX-5: keyword → skill/agent/workflow/mission routing. Advisory —
   *  the Turn hook injects a banner; LLM decides whether to act. See
   *  src/plugin-routes/ and 내부 문서 `PLUGIN-ROUTES`. */
  routes?: PluginRouteContribution[];
  /** PX-4: declarative skill workflows — linear step pipeline. NOTE
   *  name collides with src/scheduler/workflow-*; the PX-4 surface
   *  lives under src/plugin-workflows/ with SkillWorkflow* types to
   *  stay distinct. */
  workflows?: SkillWorkflow[];
  /** Portable skill contributions (classifier bucket). */
  skills?: PluginNamedContribution[];
  /** Portable tool contributions (classifier bucket). Distinct from
   *  `aiTools`, which stays a rich/host-specific schema. */
  tools?: PluginNamedContribution[];
  /** Portable MCP server contributions (classifier bucket). */
  mcpServers?: PluginNamedContribution[];
  /** Portable provider contributions (classifier bucket). */
  providers?: PluginNamedContribution[];
  /** Declarative node definitions, relative to the plugin root. */
  nodes?: string[];
  /** Metadata-only Weave nodes. Separate from executable node asset paths. */
  nodeDeclarations?: NodeDeclaration[];
  /** Agent Plugins extension assets; paths remain relative to the plugin root. */
  graphs?: string[];
  vocab?: string[];
  connectors?: PluginConnectorContribution[];
}

export interface NodeDeclaration {
  id: string;
  palette: 'elan' | 'trigger' | 'flow' | 'action' | 'generate' | 'skill' | 'knowledge' | 'resource';
  call: { kind: 'skill'; ref: string } | { kind: 'plugin'; ref: string; entry: string } | { kind: 'mcp'; server: string; tool: string };
  inputs?: Record<string, string>;
  outputs?: Record<string, string>;
  keys?: string[];
  cost?: { unit: string; estimate: string };
  gates?: string[];
  async?: string;
  exits?: string[];
}

export interface PluginConnectorContribution {
  id: string;
  fields?: Array<{ name: string; secret?: boolean; [key: string]: unknown }>;
  userConfig?: Array<{ key: string; label?: string; secret?: boolean; [key: string]: unknown }>;
  [key: string]: unknown;
}

/** Generic named contribution used by portable classifier buckets. */
export interface PluginNamedContribution {
  id?: string;
  name?: string;
  [key: string]: unknown;
}

/** PX-5. One entry of `contributes.routes[]`. */
export interface PluginRouteContribution {
  id: string;
  aliases?: string[];
  target: { kind: 'agent' | 'skill' | 'workflow' | 'mission'; id: string };
  precedence?: number;
  caseInsensitive?: boolean;
  description?: string;
}

/** PX-3. One entry of `contributes.hooks[]`. Shell-only; exposes the
 *  command the host should spawn, plus event + priority + optional
 *  matcher. See src/plugin-hooks/shell-hook.ts for I/O contract. */
export interface PluginHookContribution {
  id: string;
  event: string;
  priority?: number;
  timeoutMs?: number;
  matcher?: string | string[];
  command: string;
  cwd?: string;
}

/** PX-1 Phase 4. One entry of `contributes.agents[]`. Either
 *  `systemPrompt` (inline body) or `bodyPath` (relative md file)
 *  supplies the prompt body. Other fields mirror AgentDefinition
 *  frontmatter — see src/agent-team/agent-definition.ts. */
export interface PluginAgentContribution {
  id?: string;
  name?: string;
  description?: string;
  role?: string;
  goal?: string;
  backstory?: string;
  model?: string;
  permissionMode?: string;
  tools?: string[];
  disallowedTools?: string[];
  /** Deprecated external compatibility input. */
  omitClaudeMd?: boolean;
  omitInheritedContext?: boolean;
  maxTurns?: number;
  isolation?: 'worktree' | 'cwd';
  background?: boolean;
  color?: string;
  systemPrompt?: string;
  bodyPath?: string;
}

export interface PluginPromptContribution {
  id: string;
  name?: string;
  scope?: PromptScope;
  kind?: PromptKind;
  targetSlot?: PromptTargetSlot;
  path?: string;
  content?: string;
  description?: string;
  tags?: string[];
  triggers?: Record<string, unknown>;
  constraints?: Record<string, unknown>;
  metadata?: Record<string, unknown>;
  priority?: number;
  enabled?: boolean;
}

export interface PluginAIToolContribution {
  name: string;
  description: string;
  parameters?: Record<string, unknown>;
  schema?: string;
  handler?: string;
  route?: PluginAIToolRoute;
}

export interface PluginAIToolRoute {
  triggers: string[];
  examples: string[];
  sideEffects: 'read-only' | 'mutating' | 'external' | 'irreversible';
  risk: 'low' | 'medium' | 'high';
  cost: 'cheap' | 'spawns-run' | 'spends-llm' | 'spends-cloud';
  requiresConfirm: boolean;
}

export interface PluginWidgetContribution {
  type: string;
  entry?: string;
  description?: string;
  title?: string;
  defaultCharacter?: string;
  canFocus?: boolean;
}

export interface PluginPaneContribution {
  id: string;
  widget: string;
  title?: string;
  config?: Record<string, unknown>;
  canFocus?: boolean;
}

export type PluginViewContribution = Record<string, unknown> & { id: string };

export interface PluginModalContribution {
  id: string;
  widget: string;
  title?: string;
  size?: { width: number; height: number };
  position?: 'center' | { row: number; col: number };
  config?: Record<string, unknown>;
}

export type { PluginTaskContribution } from './task-types.js';

export interface PluginManifest extends Partial<CapabilityDiscoveryMetadata> {
  studio?: StudioDeclaration;
  /** Raw declarations are validated by the installer before publication. */
  studioActions?: unknown;
  id: string;
  name: string;
  version: string;
  description?: string;
  main: string;
  activationEvents: string[];
  contributes: PluginManifestContributes;
  capabilities: PluginCapability[];
  /** `plugin.json` requirement metadata; does not trigger installation. */
  requires?: PluginDependency;
  dependencies?: {
    widgets?: string[];
    /** A string is a required id or id@semver-range; object form can mark a dependency optional. */
    plugins?: Array<string | { id: string; version?: string; optional?: boolean; market?: string }>;
    /** A package-relative uv project, or a distribution project for a bundled plugin. */
    runtime?: Array<{ kind: 'uv-python'; project: string; extras: string[]; browser?: 'chromium' }>;
  };
  source?: PluginSource;
  /** PX-6: opt-in multi-active flag. When true, plugin-host lets
   *  this plugin coexist with other allowMultiActive peers. Default
   *  false → legacy single-active mode (preserves existing
   *  sync / consensus-trader behaviour). */
  allowMultiActive?: boolean;
  /** PX-6: coexistence allow/deny lists evaluated at activate. A
   *  peer plugin id in `deny` blocks activation; when `allow` is
   *  non-empty it acts as an allowlist (peers outside it are
   *  blocked). */
  activePeerCompat?: {
    allow?: string[];
    deny?: string[];
  };
  /** PX-6: per-plugin advisory counters. Host tracks usage +
   *  surfaces toast on cap breach; the plugin itself must respect
   *  the limit — hard enforcement lives in a later sandbox sprint
   *  (DD-PX-14). */
  resourceQuota?: PluginResourceQuota;
}

export interface PluginResourceQuota {
  ptySpawns?: number;
  concurrentSubagents?: number;
  tokensPerTurn?: number;
}

export interface PluginManifestLoadResult {
  manifest: PluginManifest;
  path: string | null;
  inferred: boolean;
  /** The manifest wrote `main` itself. Without it `main` is only the default entry, not a promise. */
  mainDeclared: boolean;
}

const MANIFEST_FILES = ['plugin.json', join('.elanous-plugin', 'plugin.json'), join('.codex-plugin', 'plugin.json')];
const CLAUDE_MANIFEST_FILE = join('.claude-plugin', 'plugin.json');

export function loadPluginManifestFromDir(
  pluginDir: string,
  fallback: { id?: string; name?: string; version?: string; description?: string; main?: string; allowClaudeManifest?: boolean; knownPacks?: Iterable<string> },
): PluginManifestLoadResult {
  const validate = (manifest: PluginManifest): PluginManifest => {
    // Only a caller that supplies its packs can judge them. Install, market and removal read the declaration as it is.
    if (manifest.studio && fallback.knownPacks) {
      const problems = unknownStudioPacks(manifest.studio, fallback.knownPacks);
      if (problems.length) throw new Error(problems[0]);
    }
    return manifest;
  };
  const generated = readPluginYamlGeneratedManifest(pluginDir);
  if (generated) {
    return {
      manifest: validate(parsePluginManifest(generated, { fallbackId: fallback.id, fallbackMain: fallback.main ?? './plugin.ts' })),
      path: join(pluginDir, 'plugin.yaml'),
      inferred: false,
      mainDeclared: 'main' in generated,
    };
  }
  const manifestFiles = fallback.allowClaudeManifest ? [...MANIFEST_FILES, CLAUDE_MANIFEST_FILE] : MANIFEST_FILES;
  for (const rel of manifestFiles) {
    const path = join(pluginDir, rel);
    if (!existsSync(path)) continue;
    const raw = readFileSync(path, 'utf8');
    let json: unknown;
    try {
      json = JSON.parse(raw);
    } catch (err: any) {
      throw new Error(`${rel}: invalid JSON: ${err?.message || err}`);
    }
    // This built-in product's display name has one source: its product policy.
    // Resolve before the usual manifest validation, and do not silently fall back
    // when that policy is missing or invalid.
    if (json && typeof json === 'object' && !Array.isArray(json)
      && (json as Record<string, unknown>).name === '$atelier-product.display.en') {
      const raw = json as Record<string, unknown>;
      if (raw.id !== 'booth-studio') throw new Error('name: atelier product reference requires booth-studio');
      const productPath = join(pluginDir, '../../graphs/policies/atelier-product.yaml');
      json = { ...raw, name: parseAtelierProduct(parseYaml(readFileSync(productPath, 'utf8'))).displayName('en') };
    }
    return {
      manifest: validate(parsePluginManifest(json, {
        fallbackId: fallback.id,
        fallbackMain: fallback.main ?? './plugin.ts',
        fallbackVersion: rel === CLAUDE_MANIFEST_FILE ? fallback.version : undefined,
        agentPlugin: rel === join('.codex-plugin', 'plugin.json') || rel === CLAUDE_MANIFEST_FILE,
      })),
      path,
      inferred: false,
      mainDeclared: 'main' in (json as object), // parsePluginManifest refused anything but an object
    };
  }

  const id = normalizeId(fallback.id ?? '', 'id');
  return {
    manifest: {
      id,
      name: fallback.name ?? id,
      version: fallback.version ?? '0.0.0',
      description: fallback.description,
      main: fallback.main ?? './plugin.ts',
      activationEvents: ['onCommand'],
      contributes: {},
      capabilities: [],
    },
    path: null,
    inferred: true,
    mainDeclared: false,
  };
}

export function parsePluginManifest(
  value: unknown,
  opts: { fallbackId?: string; fallbackMain?: string; fallbackVersion?: string; agentPlugin?: boolean } = {},
): PluginManifest {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new Error('plugin manifest must be an object');
  }
  const raw = value as Record<string, unknown>;
  const agentPlugin = opts.agentPlugin === true
    || (typeof raw.$schema === 'string' && raw.$schema.startsWith('https://agentplugins.dev/'));
  const id = normalizeId(stringOr(raw.id, (agentPlugin || opts.fallbackId === undefined)
    && typeof raw.name === 'string' && raw.name.trim() ? raw.name : opts.fallbackId), 'id');
  const name = stringOr(raw.name, id);
  const version = stringOr(raw.version, opts.fallbackVersion ?? '0.0.0');
  const main = normalizeMain(stringOr(raw.main, opts.fallbackMain ?? './plugin.ts'));
  const activationEvents = stringArrayOr(raw.activationEvents, ['onCommand']);
  const extension = parseElanousExtension(raw.extensions);
  const topStudio = raw.studio === undefined ? undefined : parseStudio(raw.studio, 'studio');
  const extensionStudio = extension.studio === undefined ? undefined : parseStudio(extension.studio, 'extensions["ai.elanous"].studio');
  if (topStudio && extensionStudio && !isDeepStrictEqual(topStudio, extensionStudio)) {
    throw new Error('studio: conflicts with extensions["ai.elanous"].studio');
  }
  const studio = topStudio ?? extensionStudio;
  const contributes = parseContributes({ ...extension.contributes, ...objectOrEmpty(raw.contributes, 'contributes') });
  const capabilities = parseCapabilities(raw.capabilities === undefined
    ? extension.capabilities
    : extension.capabilities === undefined
      ? raw.capabilities
      : [...parseCapabilities(raw.capabilities), ...parseCapabilities(extension.capabilities)]);
  const dependencies = parseDependencies(raw.dependencies);
  const discovery = parseCapabilityDiscovery(raw);
  const requires = parsePluginRequires(raw.requires === undefined ? extension.requires : raw.requires, discovery !== undefined);
  const description = typeof raw.description === 'string' ? raw.description : undefined;
  const allowMultiActive = typeof raw.allowMultiActive === 'boolean' ? raw.allowMultiActive : undefined;
  const activePeerCompat = parseActivePeerCompat(raw.activePeerCompat);
  const resourceQuota = parseResourceQuota(raw.resourceQuota);
  return {
    id,
    name,
    version,
    ...(description ? { description } : {}),
    ...(discovery ?? {}),
    ...(studio ? { studio } : {}),
    ...(studio && (raw.actions !== undefined || extension.actions !== undefined) ? { studioActions: raw.actions !== undefined && extension.actions !== undefined ? null : raw.actions !== undefined ? raw.actions : extension.actions } : {}),
    main,
    activationEvents,
    contributes,
    capabilities,
    ...(requires ? { requires } : {}),
    ...(dependencies ? { dependencies } : {}),
    ...(allowMultiActive !== undefined ? { allowMultiActive } : {}),
    ...(activePeerCompat ? { activePeerCompat } : {}),
    ...(resourceQuota ? { resourceQuota } : {}),
  };
}

function objectOrEmpty(value: unknown, label: string): Record<string, unknown> {
  if (value === undefined) return {};
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error(`${label} must be an object`);
  return value as Record<string, unknown>;
}

function parseElanousExtension(value: unknown): { contributes: Record<string, unknown>; capabilities?: unknown; requires?: unknown; studio?: unknown; actions?: unknown } {
  const extensions = objectOrEmpty(value, 'extensions');
  const extension = objectOrEmpty(extensions['ai.elanous'], 'extensions["ai.elanous"]');
  const contributes = objectOrEmpty(extension.contributes, 'extensions["ai.elanous"].contributes');
  return {
    contributes: {
      ...contributes,
      ...Object.fromEntries(['nodes', 'graphs', 'vocab', 'connectors'].filter(key => extension[key] !== undefined)
        .map(key => [key, extension[key]])),
    },
    capabilities: extension.capabilities,
    requires: extension.requires,
    studio: extension.studio,
    actions: extension.actions,
  };
}

function parseActivePeerCompat(value: unknown): PluginManifest['activePeerCompat'] {
  if (value === undefined) return undefined;
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new Error('activePeerCompat must be an object with allow and/or deny arrays');
  }
  const raw = value as Record<string, unknown>;
  const allow = Array.isArray(raw.allow)
    ? raw.allow.filter((v): v is string => typeof v === 'string')
    : undefined;
  const deny = Array.isArray(raw.deny)
    ? raw.deny.filter((v): v is string => typeof v === 'string')
    : undefined;
  const out = {
    ...(allow && allow.length > 0 ? { allow } : {}),
    ...(deny && deny.length > 0 ? { deny } : {}),
  };
  return Object.keys(out).length > 0 ? out : undefined;
}

function parseResourceQuota(value: unknown): PluginManifest['resourceQuota'] {
  if (value === undefined) return undefined;
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new Error('resourceQuota must be an object');
  }
  const raw = value as Record<string, unknown>;
  const result: PluginResourceQuota = {};
  for (const axis of ['ptySpawns', 'concurrentSubagents', 'tokensPerTurn'] as const) {
    const v = raw[axis];
    if (v === undefined) continue;
    if (typeof v !== 'number' || !Number.isFinite(v) || v < 0) {
      throw new Error(`resourceQuota.${axis} must be a non-negative number`);
    }
    result[axis] = Math.floor(v);
  }
  return Object.keys(result).length > 0 ? result : undefined;
}

export function manifestRequiredWidgets(manifest: PluginManifest): string[] {
  return [...new Set([...(manifest.dependencies?.widgets ?? [])].filter(Boolean))];
}

function parseContributes(value: unknown): PluginManifestContributes {
  if (value === undefined) return {};
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new Error('contributes must be an object');
  }
  const raw = value as Record<string, unknown>;
  return {
    ...(raw.bots !== undefined ? { bots: parseAssetPaths(raw.bots, 'contributes.bots') } : {}),
    ...(raw.commands !== undefined ? { commands: parseCommands(raw.commands) } : {}),
    ...(raw.keybindings !== undefined ? { keybindings: parseKeybindings(raw.keybindings) } : {}),
    ...(raw.widgets !== undefined ? { widgets: parseWidgets(raw.widgets) } : {}),
    ...(raw.panes !== undefined ? { panes: parsePanes(raw.panes) } : {}),
    ...(raw.views !== undefined ? { views: parseViews(raw.views) } : {}),
    ...(raw.modals !== undefined ? { modals: parseModals(raw.modals) } : {}),
    ...(raw.themes !== undefined ? { themes: parseThemes(raw.themes) } : {}),
    ...(raw.tasks !== undefined ? { tasks: parseTasks(raw.tasks) } : {}),
    ...(raw.aiTools !== undefined ? { aiTools: parseAiTools(raw.aiTools) } : {}),
    ...(raw.prompts !== undefined ? { prompts: parsePrompts(raw.prompts) } : {}),
    ...(raw.agents !== undefined ? { agents: parseAgents(raw.agents) } : {}),
    ...(raw.hooks !== undefined ? { hooks: parseHooks(raw.hooks) } : {}),
    ...(raw.missions !== undefined ? { missions: parseMissions(raw.missions) } : {}),
    ...(raw.routes !== undefined ? { routes: parseRoutes(raw.routes) } : {}),
    ...(raw.workflows !== undefined ? { workflows: parseWorkflows(raw.workflows) } : {}),
    ...(raw.skills !== undefined ? { skills: parseNamedContributions(raw.skills, 'contributes.skills') } : {}),
    ...(raw.tools !== undefined ? { tools: parseNamedContributions(raw.tools, 'contributes.tools') } : {}),
    ...(raw.mcpServers !== undefined ? { mcpServers: parseNamedContributions(raw.mcpServers, 'contributes.mcpServers') } : {}),
    ...(raw.providers !== undefined ? { providers: parseNamedContributions(raw.providers, 'contributes.providers') } : {}),
    ...(raw.nodes !== undefined ? parseNodeContributions(raw.nodes) : {}),
    ...(raw.graphs !== undefined ? { graphs: parseAssetPaths(raw.graphs, 'contributes.graphs') } : {}),
    ...(raw.vocab !== undefined ? { vocab: parseAssetPaths(raw.vocab, 'contributes.vocab') } : {}),
    ...(raw.connectors !== undefined ? { connectors: parseConnectors(raw.connectors) } : {}),
  };
}

const ROUTE_ID_RE = /^[a-z0-9][a-z0-9_-]{0,63}$/;
const ROUTE_TARGET_KINDS = new Set(['agent', 'skill', 'workflow', 'mission']);

function parseRoutes(value: unknown): PluginRouteContribution[] {
  if (!Array.isArray(value)) throw new Error('contributes.routes must be an array');
  const seenIds = new Set<string>();
  return value.map((item, idx) => {
    if (!item || typeof item !== 'object' || Array.isArray(item)) {
      throw new Error(`contributes.routes[${idx}] must be an object`);
    }
    const raw = item as Record<string, unknown>;
    const label = `contributes.routes[${idx}]`;
    if (typeof raw.id !== 'string' || !ROUTE_ID_RE.test(raw.id)) {
      throw new Error(`${label}.id must match ${ROUTE_ID_RE} (got ${JSON.stringify(raw.id)})`);
    }
    if (seenIds.has(raw.id)) {
      throw new Error(`${label}.id '${raw.id}' is duplicated`);
    }
    seenIds.add(raw.id);
    const aliases = Array.isArray(raw.aliases)
      ? raw.aliases.filter((a): a is string => typeof a === 'string')
      : undefined;
    if (aliases) {
      for (const a of aliases) {
        if (!ROUTE_ID_RE.test(a)) {
          throw new Error(`${label}.aliases entry '${a}' must match ${ROUTE_ID_RE}`);
        }
      }
    }
    const target = raw.target as { kind?: unknown; id?: unknown } | undefined;
    if (!target || typeof target !== 'object') {
      throw new Error(`${label}.target is required (object with kind + id)`);
    }
    if (typeof target.kind !== 'string' || !ROUTE_TARGET_KINDS.has(target.kind)) {
      throw new Error(`${label}.target.kind must be one of ${[...ROUTE_TARGET_KINDS].join(' | ')}`);
    }
    if (typeof target.id !== 'string' || !target.id.trim()) {
      throw new Error(`${label}.target.id is required (non-empty string)`);
    }
    const precedence = typeof raw.precedence === 'number' && Number.isFinite(raw.precedence)
      ? raw.precedence
      : undefined;
    if (precedence !== undefined && (precedence < 0 || precedence > 999)) {
      throw new Error(`${label}.precedence must be in [0, 999]`);
    }
    return {
      id: raw.id,
      ...(aliases && aliases.length > 0 ? { aliases } : {}),
      target: {
        kind: target.kind as 'agent' | 'skill' | 'workflow' | 'mission',
        id: target.id.trim(),
      },
      ...(precedence !== undefined ? { precedence } : {}),
      ...(typeof raw.caseInsensitive === 'boolean' ? { caseInsensitive: raw.caseInsensitive } : {}),
      ...(typeof raw.description === 'string' ? { description: raw.description } : {}),
    };
  });
}

const HOOK_EVENT_NAMES = new Set(['Turn', 'Message', 'ToolCall', 'SubagentSpawn', 'StateRestore']);

function parseHooks(value: unknown): PluginHookContribution[] {
  if (!Array.isArray(value)) throw new Error('contributes.hooks must be an array');
  const seenIds = new Set<string>();
  return value.map((item, idx) => {
    if (!item || typeof item !== 'object' || Array.isArray(item)) {
      throw new Error(`contributes.hooks[${idx}] must be an object`);
    }
    const raw = item as Record<string, unknown>;
    if (typeof raw.id !== 'string' || !raw.id.trim()) {
      throw new Error(`contributes.hooks[${idx}] requires a non-empty 'id'`);
    }
    const id = raw.id.trim();
    if (seenIds.has(id)) {
      throw new Error(`contributes.hooks[${idx}].id '${id}' is duplicated`);
    }
    seenIds.add(id);
    if (typeof raw.event !== 'string' || !HOOK_EVENT_NAMES.has(raw.event)) {
      throw new Error(
        `contributes.hooks[${idx}].event must be one of ${[...HOOK_EVENT_NAMES].join(' | ')}`,
      );
    }
    if (typeof raw.command !== 'string' || !raw.command.trim()) {
      throw new Error(`contributes.hooks[${idx}].command is required (this release only supports shell hooks)`);
    }
    const priority = typeof raw.priority === 'number' && Number.isFinite(raw.priority)
      ? raw.priority : undefined;
    const timeoutMs = typeof raw.timeoutMs === 'number' && Number.isFinite(raw.timeoutMs)
      ? raw.timeoutMs : undefined;
    let matcher: string | string[] | undefined;
    if (typeof raw.matcher === 'string') matcher = raw.matcher;
    else if (Array.isArray(raw.matcher)) matcher = raw.matcher.filter((m): m is string => typeof m === 'string');
    return {
      id,
      event: raw.event,
      ...(priority !== undefined ? { priority } : {}),
      ...(timeoutMs !== undefined ? { timeoutMs } : {}),
      ...(matcher !== undefined ? { matcher } : {}),
      command: raw.command.trim(),
      ...(typeof raw.cwd === 'string' ? { cwd: raw.cwd } : {}),
    };
  });
}

// ── PX-4 P2: missions + workflows parsers ──────────────────────────────

const MISSION_KEEP_POLICIES = new Set<MissionKeepPolicy>([
  'pass_only', 'score_improvement', 'never',
]);

const MISSION_ID_RE = /^[a-z][a-z0-9-]{0,63}$/;

/** Reject manifest-relative paths that escape the plugin root via
 *  `..` segments or absolute form. The plugin-host later resolves
 *  these relative to the plugin dir; this guard just prevents
 *  obvious traversal attempts at manifest-parse time. */
function validatePluginRelativePath(raw: string, fieldLabel: string): string {
  if (!raw || typeof raw !== 'string') {
    throw new Error(`${fieldLabel} must be a non-empty string`);
  }
  if (raw.startsWith('/') || /^[a-zA-Z]:/.test(raw)) {
    throw new Error(`${fieldLabel} must be relative to the plugin dir (got "${raw}")`);
  }
  const segments = raw.split(/[\\/]/);
  if (segments.some(s => s === '..')) {
    throw new Error(`${fieldLabel} must not contain '..' segments (got "${raw}")`);
  }
  return raw;
}

function parseMissions(value: unknown): MissionDefinition[] {
  if (!Array.isArray(value)) throw new Error('contributes.missions must be an array');
  const seenIds = new Set<string>();
  return value.map((item, idx) => {
    if (!item || typeof item !== 'object' || Array.isArray(item)) {
      throw new Error(`contributes.missions[${idx}] must be an object`);
    }
    const raw = item as Record<string, unknown>;
    const label = `contributes.missions[${idx}]`;
    if (typeof raw.id !== 'string' || !MISSION_ID_RE.test(raw.id)) {
      throw new Error(`${label}.id must match ${MISSION_ID_RE} (got ${JSON.stringify(raw.id)})`);
    }
    if (seenIds.has(raw.id)) {
      throw new Error(`${label}.id '${raw.id}' is duplicated`);
    }
    seenIds.add(raw.id);
    if (typeof raw.name !== 'string' || !raw.name.trim()) {
      throw new Error(`${label}.name is required (non-empty string)`);
    }
    const goalPath = validatePluginRelativePath(
      String(raw.goalPath),
      `${label}.goalPath`,
    );
    const sandboxPath = validatePluginRelativePath(
      String(raw.sandboxPath),
      `${label}.sandboxPath`,
    );
    const evaluator = parseMissionEvaluator(raw.evaluator, `${label}.evaluator`);
    const keepPolicy = raw.keepPolicy as MissionKeepPolicy;
    if (!MISSION_KEEP_POLICIES.has(keepPolicy)) {
      throw new Error(
        `${label}.keepPolicy must be one of ${[...MISSION_KEEP_POLICIES].join(' | ')}`,
      );
    }
    const maxIterationsRaw = typeof raw.maxIterations === 'number'
      ? raw.maxIterations
      : MISSION_DEFAULTS.maxIterations;
    if (!Number.isFinite(maxIterationsRaw) || maxIterationsRaw < 1) {
      throw new Error(`${label}.maxIterations must be a positive integer`);
    }
    const maxIterations = Math.min(
      Math.floor(maxIterationsRaw),
      MISSION_DEFAULTS.maxIterationsMax,
    );
    const cadence = parseMissionCadence(raw.cadence, `${label}.cadence`);
    return {
      id: raw.id,
      name: raw.name.trim(),
      goalPath,
      sandboxPath,
      evaluator,
      keepPolicy,
      maxIterations,
      ...(cadence ? { cadence } : {}),
      ...(typeof raw.autostart === 'boolean' ? { autostart: raw.autostart } : {}),
      ...(typeof raw.onKeepRun === 'string' && raw.onKeepRun.trim()
        ? { onKeepRun: raw.onKeepRun.trim() }
        : {}),
      ...(typeof raw.description === 'string' ? { description: raw.description } : {}),
    };
  });
}

function parseMissionEvaluator(
  value: unknown,
  label: string,
): MissionDefinition['evaluator'] {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new Error(`${label} must be an object`);
  }
  const raw = value as Record<string, unknown>;
  if (typeof raw.command !== 'string' || !raw.command.trim()) {
    throw new Error(`${label}.command is required (non-empty string)`);
  }
  if (raw.format !== 'json') {
    throw new Error(`${label}.format must be 'json' (v1 only supports JSON evaluators)`);
  }
  let timeoutMs = typeof raw.timeoutMs === 'number' && Number.isFinite(raw.timeoutMs)
    ? raw.timeoutMs
    : MISSION_DEFAULTS.evaluatorTimeoutMs;
  timeoutMs = Math.max(
    MISSION_DEFAULTS.evaluatorTimeoutMinMs,
    Math.min(timeoutMs, MISSION_DEFAULTS.evaluatorTimeoutMaxMs),
  );
  return {
    command: raw.command.trim(),
    format: 'json',
    timeoutMs,
    ...(typeof raw.cwd === 'string' && raw.cwd.trim() ? { cwd: raw.cwd.trim() } : {}),
  };
}

function parseMissionCadence(
  value: unknown,
  label: string,
): MissionDefinition['cadence'] {
  if (value === undefined) return undefined;
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new Error(`${label} must be an object or omitted`);
  }
  const raw = value as Record<string, unknown>;
  const everyNTurnRaw = typeof raw.everyNTurn === 'number' ? raw.everyNTurn : undefined;
  if (everyNTurnRaw !== undefined) {
    if (!Number.isFinite(everyNTurnRaw) || everyNTurnRaw < 1) {
      throw new Error(`${label}.everyNTurn must be a positive integer`);
    }
    return { everyNTurn: Math.floor(everyNTurnRaw) };
  }
  return undefined;
}

const WORKFLOW_ID_RE = /^[a-z][a-z0-9-]{0,63}$/;

const WORKFLOW_STEP_KINDS = new Set<WorkflowStepKind>([
  'agent', 'skill', 'tool', 'askUser',
]);

const WORKFLOW_ON_ERROR = new Set<WorkflowStepOnError>([
  'retry', 'skip', 'abort', 'ask',
]);

function parseWorkflows(value: unknown): SkillWorkflow[] {
  if (!Array.isArray(value)) throw new Error('contributes.workflows must be an array');
  const seenIds = new Set<string>();
  return value.map((item, idx) => {
    if (!item || typeof item !== 'object' || Array.isArray(item)) {
      throw new Error(`contributes.workflows[${idx}] must be an object`);
    }
    const raw = item as Record<string, unknown>;
    const label = `contributes.workflows[${idx}]`;
    if (typeof raw.id !== 'string' || !WORKFLOW_ID_RE.test(raw.id)) {
      throw new Error(`${label}.id must match ${WORKFLOW_ID_RE} (got ${JSON.stringify(raw.id)})`);
    }
    if (seenIds.has(raw.id)) {
      throw new Error(`${label}.id '${raw.id}' is duplicated`);
    }
    seenIds.add(raw.id);
    if (typeof raw.name !== 'string' || !raw.name.trim()) {
      throw new Error(`${label}.name is required (non-empty string)`);
    }
    if (!Array.isArray(raw.steps) || raw.steps.length === 0) {
      throw new Error(`${label}.steps must be a non-empty array`);
    }
    if (raw.steps.length > WORKFLOW_DEFAULTS.maxStepsPerWorkflow) {
      throw new Error(
        `${label}.steps length ${raw.steps.length} exceeds cap ${WORKFLOW_DEFAULTS.maxStepsPerWorkflow}`,
      );
    }
    const steps = raw.steps.map((s, sidx) => parseWorkflowStep(s, `${label}.steps[${sidx}]`));
    const triggers = raw.triggers === undefined
      ? undefined
      : stringArrayOr(raw.triggers, []);
    return {
      id: raw.id,
      name: raw.name.trim(),
      ...(triggers ? { triggers } : {}),
      ...(typeof raw.argumentHint === 'string' ? { argumentHint: raw.argumentHint } : {}),
      ...(typeof raw.description === 'string' ? { description: raw.description } : {}),
      steps,
    };
  });
}

function parseWorkflowStep(value: unknown, label: string): SkillWorkflowStep {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new Error(`${label} must be an object`);
  }
  const raw = value as Record<string, unknown>;
  const kind = raw.kind as WorkflowStepKind;
  if (!WORKFLOW_STEP_KINDS.has(kind)) {
    throw new Error(`${label}.kind must be one of ${[...WORKFLOW_STEP_KINDS].join(' | ')}`);
  }
  if (typeof raw.id !== 'string' || !raw.id.trim()) {
    throw new Error(`${label}.id is required (non-empty string)`);
  }
  const args = raw.args && typeof raw.args === 'object' && !Array.isArray(raw.args)
    ? raw.args as Record<string, unknown>
    : undefined;
  const onError = typeof raw.onError === 'string' && WORKFLOW_ON_ERROR.has(raw.onError as WorkflowStepOnError)
    ? raw.onError as WorkflowStepOnError
    : undefined;
  const maxRetriesRaw = typeof raw.maxRetries === 'number' ? raw.maxRetries : undefined;
  let maxRetries: number | undefined;
  if (maxRetriesRaw !== undefined) {
    if (!Number.isFinite(maxRetriesRaw) || maxRetriesRaw < 0) {
      throw new Error(`${label}.maxRetries must be a non-negative integer`);
    }
    maxRetries = Math.min(Math.floor(maxRetriesRaw), WORKFLOW_DEFAULTS.maxRetriesCeiling);
  }
  const handoff = parseWorkflowHandoff(raw.handoff, `${label}.handoff`);
  return {
    kind,
    id: raw.id.trim(),
    ...(args ? { args } : {}),
    ...(handoff ? { handoff } : {}),
    ...(onError ? { onError } : {}),
    ...(maxRetries !== undefined ? { maxRetries } : {}),
    ...(typeof raw.description === 'string' ? { description: raw.description } : {}),
  };
}

function parseWorkflowHandoff(
  value: unknown,
  label: string,
): SkillWorkflowStep['handoff'] {
  if (value === undefined) return undefined;
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new Error(`${label} must be an object or omitted`);
  }
  const raw = value as Record<string, unknown>;
  const outputPath = typeof raw.outputPath === 'string' && raw.outputPath.trim()
    ? raw.outputPath.trim()
    : undefined;
  if (outputPath && (outputPath.startsWith('/') || outputPath.includes('..'))) {
    throw new Error(`${label}.outputPath must be a plain relative filename (no '..', no absolute)`);
  }
  const passToNext = Array.isArray(raw.passToNext)
    ? raw.passToNext.filter((k): k is string => typeof k === 'string')
    : undefined;
  if (!outputPath && (!passToNext || passToNext.length === 0)) {
    return undefined;   // empty handoff block — treat as omitted
  }
  return {
    ...(outputPath ? { outputPath } : {}),
    ...(passToNext && passToNext.length > 0 ? { passToNext } : {}),
  };
}

function parseAgents(value: unknown): PluginAgentContribution[] {
  if (!Array.isArray(value)) throw new Error('contributes.agents must be an array');
  const seen = new Set<string>();
  return value.map((item, idx) => {
    if (!item || typeof item !== 'object' || Array.isArray(item)) {
      throw new Error(`contributes.agents[${idx}] must be an object`);
    }
    const raw = item as Record<string, unknown>;
    const hasInline = typeof raw.systemPrompt === 'string';
    const hasBodyPath = typeof raw.bodyPath === 'string';
    if (hasInline && hasBodyPath) {
      throw new Error(`contributes.agents[${idx}] cannot define both systemPrompt and bodyPath`);
    }
    if (!hasInline && !hasBodyPath) {
      throw new Error(`contributes.agents[${idx}] requires systemPrompt or bodyPath`);
    }
    const id = typeof raw.id === 'string' ? raw.id : undefined;
    if (id) {
      if (!/^[a-z][a-z0-9-]*$/.test(id)) {
        throw new Error(`contributes.agents[${idx}].id must match [a-z][a-z0-9-]*`);
      }
      if (seen.has(id)) throw new Error(`contributes.agents[${idx}].id '${id}' is duplicated`);
      seen.add(id);
    } else if (hasInline) {
      throw new Error(`contributes.agents[${idx}] inline entry requires id`);
    }

    const tools = raw.tools !== undefined ? stringArrayOr(raw.tools, []) : undefined;
    const disallowed = raw.disallowedTools !== undefined ? stringArrayOr(raw.disallowedTools, []) : undefined;

    return {
      ...(id ? { id } : {}),
      ...(typeof raw.name === 'string' ? { name: raw.name } : {}),
      ...(typeof raw.description === 'string' ? { description: raw.description } : {}),
      ...(typeof raw.role === 'string' ? { role: raw.role } : {}),
      ...(typeof raw.goal === 'string' ? { goal: raw.goal } : {}),
      ...(typeof raw.backstory === 'string' ? { backstory: raw.backstory } : {}),
      ...(typeof raw.model === 'string' ? { model: raw.model } : {}),
      ...(typeof raw.permissionMode === 'string' ? { permissionMode: raw.permissionMode } : {}),
      ...(tools ? { tools } : {}),
      ...(disallowed ? { disallowedTools: disallowed } : {}),
      ...(typeof raw.omitInheritedContext === 'boolean'
        ? { omitInheritedContext: raw.omitInheritedContext }
        : typeof raw.omitClaudeMd === 'boolean'
          ? { omitInheritedContext: raw.omitClaudeMd }
          : {}),
      ...(typeof raw.maxTurns === 'number' ? { maxTurns: raw.maxTurns } : {}),
      ...(raw.isolation === 'worktree' || raw.isolation === 'cwd' ? { isolation: raw.isolation } : {}),
      ...(typeof raw.background === 'boolean' ? { background: raw.background } : {}),
      ...(typeof raw.color === 'string' ? { color: raw.color } : {}),
      ...(hasInline ? { systemPrompt: String(raw.systemPrompt) } : {}),
      ...(hasBodyPath ? { bodyPath: String(raw.bodyPath) } : {}),
    };
  });
}

function parseCommands(value: unknown): PluginManifestContributes['commands'] {
  if (!Array.isArray(value)) throw new Error('contributes.commands must be an array');
  return value.map((item, idx) => {
    if (!item || typeof item !== 'object' || Array.isArray(item)) throw new Error(`contributes.commands[${idx}] must be an object`);
    const raw = item as Record<string, unknown>;
    const name = normalizeId(stringOr(raw.name), `contributes.commands[${idx}].name`);
    const description = stringOr(raw.description, '');
    const aliases = raw.aliases === undefined ? undefined : stringArrayOr(raw.aliases, []);
    const hidden = typeof raw.hidden === 'boolean' ? raw.hidden : undefined;
    return {
      name,
      description,
      ...(aliases ? { aliases } : {}),
      ...(hidden !== undefined ? { hidden } : {}),
    };
  });
}

function parseKeybindings(value: unknown): Keybinding[] {
  if (!Array.isArray(value)) throw new Error('contributes.keybindings must be an array');
  return value.map((item, idx) => {
    if (!item || typeof item !== 'object' || Array.isArray(item)) throw new Error(`contributes.keybindings[${idx}] must be an object`);
    const raw = item as Record<string, unknown>;
    const key = stringOr(raw.key);
    const command = stringOr(raw.command);
    const whenRaw = raw.when;
    const when = whenRaw === 'global' || whenRaw === 'focused' ? whenRaw : undefined;
    return { key, command, ...(when ? { when } : {}) };
  });
}

function parseWidgets(value: unknown): PluginWidgetContribution[] {
  if (!Array.isArray(value)) throw new Error('contributes.widgets must be an array');
  return value.map((item, idx) => {
    if (!item || typeof item !== 'object' || Array.isArray(item)) throw new Error(`contributes.widgets[${idx}] must be an object`);
    const raw = item as Record<string, unknown>;
    const type = normalizeId(stringOr(raw.type), `contributes.widgets[${idx}].type`);
    const entry = typeof raw.entry === 'string' ? normalizeMain(raw.entry) : undefined;
    const description = typeof raw.description === 'string' ? raw.description : undefined;
    return {
      type,
      ...(entry ? { entry } : {}),
      ...(description ? { description } : {}),
      ...(typeof raw.title === 'string' ? { title: raw.title } : {}),
      ...(typeof raw.defaultCharacter === 'string' ? { defaultCharacter: raw.defaultCharacter } : {}),
      ...(typeof raw.canFocus === 'boolean' ? { canFocus: raw.canFocus } : {}),
    };
  });
}

function parsePanes(value: unknown): PluginPaneContribution[] {
  if (!Array.isArray(value)) throw new Error('contributes.panes must be an array');
  return value.map((item, idx) => {
    if (!item || typeof item !== 'object' || Array.isArray(item)) throw new Error(`contributes.panes[${idx}] must be an object`);
    const raw = item as Record<string, unknown>;
    return {
      id: normalizeId(stringOr(raw.id), `contributes.panes[${idx}].id`),
      widget: normalizeId(stringOr(raw.widget), `contributes.panes[${idx}].widget`),
      ...(typeof raw.title === 'string' ? { title: raw.title } : {}),
      ...(raw.config && typeof raw.config === 'object' && !Array.isArray(raw.config) ? { config: raw.config as Record<string, unknown> } : {}),
      ...(typeof raw.canFocus === 'boolean' ? { canFocus: raw.canFocus } : {}),
    };
  });
}

function parseViews(value: unknown): PluginViewContribution[] {
  if (!Array.isArray(value)) throw new Error('contributes.views must be an array');
  return value.map((item, idx) => {
    if (!item || typeof item !== 'object' || Array.isArray(item)) throw new Error(`contributes.views[${idx}] must be an object`);
    const raw = item as Record<string, unknown>;
    return {
      ...raw,
      id: normalizeId(stringOr(raw.id), `contributes.views[${idx}].id`),
    } as PluginViewContribution;
  });
}

function parseModals(value: unknown): PluginModalContribution[] {
  if (!Array.isArray(value)) throw new Error('contributes.modals must be an array');
  return value.map((item, idx) => {
    if (!item || typeof item !== 'object' || Array.isArray(item)) throw new Error(`contributes.modals[${idx}] must be an object`);
    const raw = item as Record<string, unknown>;
    return {
      id: normalizeId(stringOr(raw.id), `contributes.modals[${idx}].id`),
      widget: normalizeId(stringOr(raw.widget), `contributes.modals[${idx}].widget`),
      ...(typeof raw.title === 'string' ? { title: raw.title } : {}),
      ...(raw.size !== undefined ? { size: parseSize(raw.size, `contributes.modals[${idx}].size`) } : {}),
      ...(raw.position !== undefined ? { position: parseModalPosition(raw.position, `contributes.modals[${idx}].position`) } : {}),
      ...(raw.config && typeof raw.config === 'object' && !Array.isArray(raw.config) ? { config: raw.config as Record<string, unknown> } : {}),
    };
  });
}

function parseThemes(value: unknown): NonNullable<PluginManifestContributes['themes']> {
  if (!Array.isArray(value)) throw new Error('contributes.themes must be an array');
  return value.map((item, idx) => {
    if (!item || typeof item !== 'object' || Array.isArray(item)) throw new Error(`contributes.themes[${idx}] must be an object`);
    const raw = item as Record<string, unknown>;
    return {
      id: normalizeId(stringOr(raw.id), `contributes.themes[${idx}].id`),
      path: stringOr(raw.path),
      ...(typeof raw.label === 'string' ? { label: raw.label } : {}),
    };
  });
}

const NODE_PALETTES: ReadonlySet<string> = new Set<NodeDeclaration['palette']>([
  'elan', 'trigger', 'flow', 'action', 'generate', 'skill', 'knowledge', 'resource',
]);

/** Parse the node-decl@1 envelope used by both manifests and skill sidecars. */
export function parseNodeDeclaration(value: unknown, field: string): NodeDeclaration {
  const envelope = objectOrEmpty(value, field);
  const node = objectOrEmpty(envelope.node, `${field}.node`);
  const required = (value: unknown, name: string): string => {
    if (typeof value !== 'string' || !value.trim()) throw new Error(`${field}.${name} must be a nonempty string`);
    return value;
  };
  if (envelope.schema !== undefined && envelope.schema !== 'node-decl@1') {
    throw new Error(`${field}.schema must be node-decl@1`);
  }
  const id = required(node.id, 'id');
  if (!/^[a-z0-9][a-z0-9_-]*\/[a-z0-9][a-z0-9_-]*$/.test(id)) {
    throw new Error(`${field}.id must be <bundle>/<name>`);
  }
  const palette = required(node.palette, 'palette');
  if (!NODE_PALETTES.has(palette)) throw new Error(`${field}.palette is invalid`);
  const rawCall = objectOrEmpty(node.call, `${field}.call`);
  let call: NodeDeclaration['call'];
  switch (rawCall.kind) {
    case 'skill':
      call = { kind: 'skill', ref: required(rawCall.ref, 'call.ref') };
      break;
    case 'plugin':
      call = { kind: 'plugin', ref: required(rawCall.ref, 'call.ref'), entry: required(rawCall.entry, 'call.entry') };
      break;
    case 'mcp':
      call = { kind: 'mcp', server: required(rawCall.server, 'call.server'), tool: required(rawCall.tool, 'call.tool') };
      break;
    default:
      throw new Error(`${field}.call.kind is invalid`);
  }
  const declaration: NodeDeclaration = { id, palette: palette as NodeDeclaration['palette'], call };
  if (node.keys !== undefined) {
    if (!Array.isArray(node.keys) || !node.keys.every(key =>
      typeof key === 'string' && /^[A-Za-z][A-Za-z0-9_.-]*$/.test(key) && !SECRET_SHAPE.test(key))) {
      throw new Error(`${field}.keys must contain vault names only`);
    }
    declaration.keys = [...node.keys];
  }
  for (const key of ['inputs', 'outputs'] as const) {
    if (node[key] === undefined) continue;
    const ports = objectOrEmpty(node[key], `${field}.${key}`);
    declaration[key] = Object.fromEntries(Object.entries(ports).map(([name, type]) => [name, required(type, key)]));
  }
  for (const key of ['gates', 'exits'] as const) {
    const list = node[key];
    if (list === undefined) continue;
    if (!Array.isArray(list)) throw new Error(`${field}.${key} must be an array`);
    declaration[key] = list.map(item => required(item, key));
  }
  if (node.async !== undefined) declaration.async = required(node.async, 'async');
  if (node.cost !== undefined) {
    const cost = objectOrEmpty(node.cost, `${field}.cost`);
    declaration.cost = { unit: required(cost.unit, 'cost.unit'), estimate: required(cost.estimate, 'cost.estimate') };
  }
  return declaration;
}

function parseNodeContributions(value: unknown): Pick<PluginManifestContributes, 'nodes' | 'nodeDeclarations'> {
  const label = 'contributes.nodes';
  if (!Array.isArray(value)) throw new Error(`${label} must be an array`);
  const nodes: string[] = [];
  const nodeDeclarations: NodeDeclaration[] = [];
  const ids = new Set<string>();
  for (const [idx, item] of value.entries()) {
    const field = `${label}[${idx}]`;
    if (typeof item === 'string') {
      if (!item.startsWith('./') || item.length <= 2 || item.includes('\0')) {
        throw new Error(`${field} must be a path starting with ./ inside the plugin dir`);
      }
      nodes.push(validatePluginRelativePath(item, field));
      continue;
    }
    const declaration = parseNodeDeclaration(item, field);
    if (ids.has(declaration.id)) throw new Error(`${field}.id duplicates another declaration`);
    ids.add(declaration.id);
    nodeDeclarations.push(declaration);
  }
  return {
    ...(nodes.length || !nodeDeclarations.length ? { nodes } : {}),
    ...(nodeDeclarations.length ? { nodeDeclarations } : {}),
  };
}

function parseAssetPaths(value: unknown, label: string): string[] {
  if (!Array.isArray(value)) throw new Error(`${label} must be an array`);
  return value.map((item, idx) => {
    if (typeof item !== 'string') throw new Error(`${label}[${idx}] must be a path`);
    return validatePluginRelativePath(item, `${label}[${idx}]`);
  });
}

function parseConnectors(value: unknown): PluginConnectorContribution[] {
  if (!Array.isArray(value)) throw new Error('contributes.connectors must be an array');
  const seen = new Set<string>();
  return value.map((item, idx) => {
    const label = `contributes.connectors[${idx}]`;
    const raw = objectOrEmpty(item, label);
    const id = normalizeId(stringOr(raw.id), `${label}.id`);
    if (seen.has(id)) throw new Error(`${label}.id '${id}' is duplicated`);
    seen.add(id);
    const fields = raw.fields === undefined ? undefined : parseConnectorFields(raw.fields, `${label}.fields`, 'name');
    const userConfig = raw.userConfig === undefined ? undefined : parseConnectorFields(raw.userConfig, `${label}.userConfig`, 'key');
    return { ...raw, id, ...(fields ? { fields } : {}), ...(userConfig ? { userConfig } : {}) } as PluginConnectorContribution;
  });
}

function parseConnectorFields(value: unknown, label: string, key: 'name' | 'key') {
  if (!Array.isArray(value)) throw new Error(`${label} must be an array`);
  return value.map((item, idx) => {
    const raw = objectOrEmpty(item, `${label}[${idx}]`);
    const field = stringOr(raw[key]);
    if (raw.secret !== undefined && typeof raw.secret !== 'boolean') throw new Error(`${label}[${idx}].secret must be a boolean`);
    if (key === 'key' && raw.label !== undefined && typeof raw.label !== 'string') {
      throw new Error(`${label}[${idx}].label must be a string`);
    }
    return { ...raw, [key]: field };
  });
}

function parseNamedContributions(value: unknown, label: string): PluginNamedContribution[] {
  if (!Array.isArray(value)) throw new Error(`${label} must be an array`);
  return value.map((item, idx) => {
    if (typeof item === 'string') {
      const name = item.trim();
      if (!name) throw new Error(`${label}[${idx}] must be a non-empty string`);
      return { name };
    }
    if (!item || typeof item !== 'object' || Array.isArray(item)) {
      throw new Error(`${label}[${idx}] must be an object`);
    }
    const raw = item as Record<string, unknown>;
    const id = typeof raw.id === 'string' && raw.id.trim() ? raw.id.trim() : undefined;
    const name = typeof raw.name === 'string' && raw.name.trim() ? raw.name.trim() : undefined;
    return {
      ...raw,
      ...(id ? { id } : {}),
      ...(name ? { name } : {}),
    };
  });
}

function parseAiTools(value: unknown): PluginAIToolContribution[] {
  if (!Array.isArray(value)) throw new Error('contributes.aiTools must be an array');
  return value.map((item, idx) => {
    if (!item || typeof item !== 'object' || Array.isArray(item)) throw new Error(`contributes.aiTools[${idx}] must be an object`);
    const raw = item as Record<string, unknown>;
    const parameters = (raw.parameters && typeof raw.parameters === 'object' && !Array.isArray(raw.parameters))
      ? raw.parameters as Record<string, unknown>
      : undefined;
    const schema = typeof raw.schema === 'string' ? normalizeMain(raw.schema) : undefined;
    if (parameters && schema) throw new Error(`contributes.aiTools[${idx}] cannot define both parameters and schema`);
    return {
      name: normalizeId(stringOr(raw.name), `contributes.aiTools[${idx}].name`),
      description: stringOr(raw.description, ''),
      ...(parameters ? { parameters } : {}),
      ...(schema ? { schema } : {}),
      ...(typeof raw.handler === 'string' ? { handler: normalizeAIToolHandler(raw.handler) } : {}),
      ...(raw.route !== undefined ? { route: parseAIToolRoute(raw.route, `contributes.aiTools[${idx}].route`) } : {}),
    };
  });
}

function normalizeAIToolHandler(value: string): string {
  // Native references stay symbolic until the shared plugin/native dispatcher resolves them.
  if (/^native:[a-z0-9][a-z0-9_-]*$/i.test(value)) return value;
  return normalizeMain(value);
}

function parseAIToolRoute(value: unknown, label: string): PluginAIToolRoute {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error(`${label} must be an object`);
  const raw = value as Record<string, unknown>;
  const strings = (key: 'triggers' | 'examples'): string[] => {
    const entries = raw[key];
    if (!Array.isArray(entries) || entries.length === 0 || entries.some((entry) => typeof entry !== 'string' || !entry.trim())) {
      throw new Error(`${label}.${key} must be a non-empty array of strings`);
    }
    return entries.map((entry) => (entry as string).trim());
  };
  const sideEffects = raw.sideEffects;
  const risk = raw.risk;
  const cost = raw.cost;
  if (!['read-only', 'mutating', 'external', 'irreversible'].includes(String(sideEffects))) {
    throw new Error(`${label}.sideEffects must be read-only | mutating | external | irreversible`);
  }
  if (!['low', 'medium', 'high'].includes(String(risk))) throw new Error(`${label}.risk must be low | medium | high`);
  if (!['cheap', 'spawns-run', 'spends-llm', 'spends-cloud'].includes(String(cost))) {
    throw new Error(`${label}.cost must be cheap | spawns-run | spends-llm | spends-cloud`);
  }
  if (typeof raw.requiresConfirm !== 'boolean') throw new Error(`${label}.requiresConfirm must be a boolean`);
  if ((risk === 'high' || sideEffects === 'irreversible') && raw.requiresConfirm !== true) {
    throw new Error(`${label}.requiresConfirm must be true for high-risk or irreversible tools`);
  }
  return {
    triggers: strings('triggers'),
    examples: strings('examples'),
    sideEffects: sideEffects as PluginAIToolRoute['sideEffects'],
    risk: risk as PluginAIToolRoute['risk'],
    cost: cost as PluginAIToolRoute['cost'],
    requiresConfirm: raw.requiresConfirm,
  };
}

function parsePrompts(value: unknown): PluginPromptContribution[] {
  if (!Array.isArray(value)) throw new Error('contributes.prompts must be an array');
  return value.map((item, idx) => {
    if (!item || typeof item !== 'object' || Array.isArray(item)) throw new Error(`contributes.prompts[${idx}] must be an object`);
    const raw = item as Record<string, unknown>;
    const path = typeof raw.path === 'string' ? normalizeMain(raw.path) : undefined;
    const content = typeof raw.content === 'string' ? raw.content : undefined;
    if (!path && !content) throw new Error(`contributes.prompts[${idx}] requires path or content`);
    return {
      id: normalizeId(stringOr(raw.id), `contributes.prompts[${idx}].id`),
      ...(typeof raw.name === 'string' ? { name: raw.name } : {}),
      ...(typeof raw.scope === 'string' ? { scope: raw.scope as PromptScope } : {}),
      ...(typeof raw.kind === 'string' ? { kind: raw.kind as PromptKind } : {}),
      ...(typeof raw.targetSlot === 'string' ? { targetSlot: raw.targetSlot as PromptTargetSlot } : {}),
      ...(path ? { path } : {}),
      ...(content !== undefined ? { content } : {}),
      ...(typeof raw.description === 'string' ? { description: raw.description } : {}),
      ...(raw.tags !== undefined ? { tags: stringArrayOr(raw.tags, []) } : {}),
      ...(raw.triggers && typeof raw.triggers === 'object' && !Array.isArray(raw.triggers) ? { triggers: raw.triggers as Record<string, unknown> } : {}),
      ...(raw.constraints && typeof raw.constraints === 'object' && !Array.isArray(raw.constraints) ? { constraints: raw.constraints as Record<string, unknown> } : {}),
      ...(raw.metadata && typeof raw.metadata === 'object' && !Array.isArray(raw.metadata) ? { metadata: raw.metadata as Record<string, unknown> } : {}),
      ...(typeof raw.priority === 'number' ? { priority: raw.priority } : {}),
      ...(typeof raw.enabled === 'boolean' ? { enabled: raw.enabled } : {}),
    };
  });
}

function parseTasks(value: unknown): PluginTaskContribution[] {
  if (!Array.isArray(value)) throw new Error('contributes.tasks must be an array');
  return value.map((item, idx) => {
    if (!item || typeof item !== 'object' || Array.isArray(item)) throw new Error(`contributes.tasks[${idx}] must be an object`);
    const raw = item as Record<string, unknown>;
    if (raw.local !== undefined && typeof raw.local !== 'boolean') throw new Error(`contributes.tasks[${idx}].local must be a boolean`);
    let localModel: PluginTaskContribution['localModel'];
    if (raw.localModel !== undefined) {
      if (!raw.localModel || typeof raw.localModel !== 'object' || Array.isArray(raw.localModel)) throw new Error(`contributes.tasks[${idx}].localModel must be an object`);
      const model = raw.localModel as Record<string, unknown>;
      if (raw.local !== true || typeof model.prompt !== 'string' || !model.prompt.trim() || !Number.isSafeInteger(model.minContextTokens) || (model.minContextTokens as number) < 1 ||
          (model.capabilities !== undefined && (!Array.isArray(model.capabilities) || model.capabilities.some(x => typeof x !== 'string' || !x.trim()))))
        throw new Error(`contributes.tasks[${idx}].localModel requires a prompt, positive minContextTokens and valid capabilities on a local task`);
      localModel = { prompt: model.prompt, minContextTokens: model.minContextTokens as number, ...(model.capabilities === undefined ? {} : { capabilities: model.capabilities as string[] }) };
    }
    const kind = oneOf(raw.kind, ['pty', 'batch', 'background'] as const, undefined);
    const reveal = oneOf(raw.reveal, ['always', 'silent', 'never'] as const, undefined);
    const hide = oneOf(raw.hide, ['always', 'never', 'onSuccess'] as const, undefined);
    const placement = oneOf(raw.placement, ['preview', 'scratch', 'modal', 'split'] as const, undefined);
    return {
      id: normalizeId(stringOr(raw.id), `contributes.tasks[${idx}].id`),
      command: stringOr(raw.command),
      ...(typeof raw.label === 'string' ? { label: raw.label } : {}),
      ...(raw.args !== undefined ? { args: stringArrayOr(raw.args, []) } : {}),
      ...(typeof raw.cwd === 'string' ? { cwd: raw.cwd } : {}),
      ...(raw.env !== undefined ? { env: parseStringRecord(raw.env, `contributes.tasks[${idx}].env`) } : {}),
      ...(kind ? { kind } : {}),
      ...(reveal ? { reveal } : {}),
      ...(hide ? { hide } : {}),
      ...(placement ? { placement } : {}),
      ...(typeof raw.allowConcurrentRuns === 'boolean' ? { allowConcurrentRuns: raw.allowConcurrentRuns } : {}),
      ...(typeof raw.reevaluateContext === 'boolean' ? { reevaluateContext: raw.reevaluateContext } : {}),
      ...(typeof raw.requiresTrust === 'boolean' ? { requiresTrust: raw.requiresTrust } : {}),
      ...(typeof raw.local === 'boolean' ? { local: raw.local } : {}),
      ...(localModel ? { localModel } : {}),
    };
  });
}

function parseCapabilities(value: unknown): PluginCapability[] {
  if (value === undefined) return [];
  if (!Array.isArray(value)) throw new Error('capabilities must be an array');
  return value.map((item, idx) => {
    if (typeof item === 'string') return { kind: item };
    if (!item || typeof item !== 'object' || Array.isArray(item)) throw new Error(`capabilities[${idx}] must be a string or object`);
    const raw = item as Record<string, unknown>;
    return { ...raw, kind: stringOr(raw.kind) } as PluginCapability;
  });
}

function parsePluginRequires(value: unknown, strictDiscovery = false): PluginDependency | undefined {
  if (value === undefined) return undefined;
  const raw = objectOrEmpty(value, 'requires');
  return {
    ...(strictDiscovery ? parseCapabilityRequirements(raw, true) : {}),
    ...(raw.elanous !== undefined ? { elanous: stringOr(raw.elanous) } : {}),
    ...(raw.tools !== undefined ? { tools: stringArrayOr(raw.tools, []) } : {}),
    ...(raw.optionalTools !== undefined ? { optionalTools: stringArrayOr(raw.optionalTools, []) } : {}),
    ...(raw.optionalPython !== undefined ? { optionalPython: stringArrayOr(raw.optionalPython, []) } : {}),
    ...(raw.knowledgePacks !== undefined ? { knowledgePacks: stringArrayOr(raw.knowledgePacks, []) } : {}),
  };
}

function parseDependencies(value: unknown): PluginManifest['dependencies'] | undefined {
  if (value === undefined) return undefined;
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('dependencies must be an object');
  const raw = value as Record<string, unknown>;
  return {
    ...(raw.widgets !== undefined ? { widgets: stringArrayOr(raw.widgets, []) } : {}),
    ...(raw.plugins !== undefined ? { plugins: parsePluginDependencies(raw.plugins) } : {}),
    ...(raw.runtime !== undefined ? { runtime: parseRuntimeDependencies(raw.runtime) } : {}),
  };
}

function parseRuntimeDependencies(value: unknown): NonNullable<PluginManifest['dependencies']>['runtime'] {
  if (!Array.isArray(value)) throw new Error('dependencies.runtime must be an array');
  return value.map((item, index) => {
    if (!item || typeof item !== 'object' || Array.isArray(item)) throw new Error(`dependencies.runtime[${index}] must be an object`);
    const raw = item as Record<string, unknown>;
    if (raw.kind !== 'uv-python') throw new Error(`dependencies.runtime[${index}].kind must be uv-python`);
    const project = stringOr(raw.project);
    if (project.startsWith('/') || project.split(/[\\/]/).some(part => part === '..' || part === '.') || project.includes('\0')) {
      throw new Error(`dependencies.runtime[${index}].project is unsafe`);
    }
    const extras = stringArrayOr(raw.extras, []);
    if (extras.some(extra => !/^[a-z0-9][a-z0-9-]*$/.test(extra))) throw new Error(`dependencies.runtime[${index}].extras is invalid`);
    if (raw.browser !== undefined && raw.browser !== 'chromium') throw new Error(`dependencies.runtime[${index}].browser must be chromium`);
    return { kind: 'uv-python' as const, project, extras, ...(raw.browser === 'chromium' ? { browser: 'chromium' as const } : {}) };
  });
}

function parsePluginDependencies(value: unknown): NonNullable<PluginManifest['dependencies']>['plugins'] {
  if (!Array.isArray(value)) throw new Error('dependencies.plugins must be an array');
  return value.map((item, index) => {
    if (typeof item === 'string') return stringOr(item);
    if (!item || typeof item !== 'object' || Array.isArray(item)) throw new Error(`dependencies.plugins[${index}] must be a string or object`);
    const raw = item as Record<string, unknown>;
    const id = stringOr(raw.id);
    const version = raw.version === undefined ? undefined : stringOr(raw.version);
    const market = raw.market === undefined ? undefined : stringOr(raw.market);
    if (raw.optional !== undefined && typeof raw.optional !== 'boolean') throw new Error(`dependencies.plugins[${index}].optional must be boolean`);
    return { id, ...(version ? { version } : {}), ...(market ? { market } : {}),
      ...(raw.optional !== undefined ? { optional: raw.optional } : {}) };
  });
}

function stringOr(value: unknown, fallback?: string): string {
  if (typeof value === 'string' && value.trim() !== '') return value.trim();
  if (fallback !== undefined && fallback.trim() !== '') return fallback.trim();
  throw new Error('expected non-empty string');
}

function stringArrayOr(value: unknown, fallback: string[]): string[] {
  if (value === undefined) return fallback;
  if (!Array.isArray(value)) throw new Error('expected string array');
  return value.map((item, idx) => {
    if (typeof item !== 'string' || item.trim() === '') throw new Error(`expected non-empty string at index ${idx}`);
    return item.trim();
  });
}

function parseStringRecord(value: unknown, label: string): Record<string, string> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error(`${label} must be an object`);
  const out: Record<string, string> = {};
  for (const [key, item] of Object.entries(value)) {
    if (typeof item !== 'string') throw new Error(`${label}.${key} must be a string`);
    out[key] = item;
  }
  return out;
}

function parseSize(value: unknown, label: string): { width: number; height: number } {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error(`${label} must be an object`);
  const raw = value as Record<string, unknown>;
  if (typeof raw.width !== 'number' || typeof raw.height !== 'number') throw new Error(`${label}.width and ${label}.height must be numbers`);
  return { width: raw.width, height: raw.height };
}

function parseModalPosition(value: unknown, label: string): 'center' | { row: number; col: number } {
  if (value === 'center') return 'center';
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error(`${label} must be "center" or an object`);
  const raw = value as Record<string, unknown>;
  if (typeof raw.row !== 'number' || typeof raw.col !== 'number') throw new Error(`${label}.row and ${label}.col must be numbers`);
  return { row: raw.row, col: raw.col };
}

function oneOf<T extends readonly string[]>(value: unknown, allowed: T, fallback: T[number] | undefined): T[number] | undefined {
  if (value === undefined) return fallback;
  if (typeof value === 'string' && (allowed as readonly string[]).includes(value)) return value as T[number];
  throw new Error(`expected one of: ${allowed.join(', ')}`);
}

function normalizeId(value: string, label: string): string {
  const id = value.trim();
  if (!/^[a-zA-Z0-9][a-zA-Z0-9._:-]*$/.test(id)) {
    throw new Error(`${label}: invalid id "${value}"`);
  }
  return id;
}

function normalizeMain(value: string): string {
  if (value.includes('\0') || value.startsWith('/') || value.includes('..')) {
    throw new Error(`main: unsafe path "${value}"`);
  }
  return value.startsWith('./') ? value : `./${value}`;
}
