import { recordStudioStartup } from '../../kit/studio-measures/startup.js';
import { withCapabilityDiscoveryDescription } from './capability-discovery.js';
import { knownPackIds } from './known-packs.js';
import { isDeclarationOnlyStudio, listStudios, unknownStudioPacks, type StudioDeclaration, type StudioSample } from './studio.js';
import { samplesOf } from './studio-samples.js';
import { mayUseStudio, type StudioAccessQuestion } from '../../members/studio-access.js';
class StudioCodeFailure extends Error {
  constructor(cause: unknown) { super(cause instanceof Error ? cause.message : String(cause), { cause }); }
}

// ── Plugin host — discovery, lifecycle, slash contribution ──
// Loads plugins from `<repo>/plugins/<name>/plugin.ts` (built-in) and
// `~/.claude/plugins/<name>/plugin.ts` (user). User-scope plugins with
// the same name as a built-in override the built-in (with a warning).
//
// `~/.claude/plugins` overlaps Claude's own package-management directory
// (cache/, data/, marketplaces/, installed_plugins.json, …). PluginHost
// only searches that directory's immediate children for the Elanous
// `<name>/plugin.ts` convention and currently finds no Claude-managed
// packages there. Claude package metadata is read by
// `src/plugins/adapters/claude-package.ts` (`readClaudePackageLedger`);
// this host does not invent a second reader.
//
// Phase 2 scope: discover + activate/deactivate + contributed slash
// commands. Full key-routing and LLM tool dispatch land in Phase 4.

import { existsSync, readFileSync, readdirSync, statSync, writeFileSync } from 'fs';
import { basename, dirname, extname, join, resolve } from 'path';
import { listInstalledPlugins, parseDeclaredPluginRef } from '../install/plugin-install.js';
import { studioFailed, studioQuarantinedVersion, studioSucceeded } from '../install/studio-health.js';
import { compare as compareSemver, satisfies as satisfiesSemver } from 'semver';
import { elanousStateRoot } from '../../autopilot/state-paths.js';
import { parse as parseYaml } from 'yaml';
import { policiesDir, withOpsValuesText } from '../../kit/ops-values/reader.js';
import { homedir } from 'os';
import type {
  ElanousPlugin, PluginContext, SlashCommand, PaneSlot, KeyEvent, Action, LLMToolDef,
  DashboardPaneState,
  PluginLayoutCtx,
} from './types.js';
import type { PaneFocus } from '../../workspace-types.js';
import type { DisplayDisposable, DisplayHandle } from '../../display/types.js';
import type { DisplayEventBus } from '../../display/events.js';
import type { FocusManager } from '../../primitives/focus-manager/index.js';
import type { ExecutionSurfaceHandle, ExecutionSurfaceSpec } from '../../display/index.js';
import type { ExecutionHistoryRecord } from '../../execution-history.js';
import type { ThemeTokenInput, ThemeTokens } from '../../theme/tokens.js';
import type { Layout } from '../../layout/types.js';
import { closeModal, emptyLayout, openModal } from '../../layout/host.js';
import type { WidgetHost } from '../../widgets/host.js';
import { debug } from '../../debug/log.js';
import { getSessionCwd } from '../../session/working-dir.js';
import { CommandRegistry, type CommandDisposable, type RegisteredCommand } from '../../command-registry.js';
import { PluginCapabilityPolicy, assertCapability } from './capability-policy.js';
import { PluginTrustStore, enabledPluginHooks } from './trust-store.js';
import { PluginTaskService } from './task-service.js';
import { readClipboardText, writeClipboard } from '../../clipboard/index.js';
import {
  loadPluginManifestFromDir,
  manifestRequiredWidgets,
  type PluginManifest,
  type PluginPromptContribution,
  type PluginSource,
  type PluginViewContribution,
} from './manifest.js';
import { graphRouteHandlerAllowed, isGraphRouteHandler } from '../../tool-router/index.js';
import { buildPromptInjection, getPromptBankStore } from '../../prompt-bank/index.js';
import { getGlobalElementRegistry, publishElementEvent } from '../../element-registry/index.js';
import { mintPluginUri } from '../../mss/uri/builder.js';
import type { PluginUri } from '../../mss/uri/brand.js';
import { loadPluginNodes } from '../../graph-kinds/plugin-nodes.js';
import { registerOutboundAdapter } from '../../nexus/outbound/router.js';
import { getNodeKindRegistration, listNodeKinds, unregisterPluginNodeKind, type NodeKindEntry } from '../../graph-kinds/registry.js';
import { checkPeerCompat } from './multi-active.js';
import { createIsolatedStudioPlugin, isIsolatedStudioPlugin, StudioBoundaryUnavailable } from './isolated-studio-runtime.js';

/** Clamp a tool handler's return value to something short enough for
 *  the debug log. Preserves the shape for JSON.stringify so small
 *  payloads stay structured. */
function previewResult(r: unknown): unknown {
  if (r == null || typeof r !== 'object') return r;
  try {
    const s = JSON.stringify(r);
    if (s.length <= 600) return r;
    return { _preview: s.slice(0, 600) + '…', _length: s.length };
  } catch {
    return { _opaque: true };
  }
}

export interface PluginEntry {
  plugin: ElanousPlugin;
  manifest: PluginManifest;
  manifestPath: string | null;
  manifestInferred: boolean;
  source: PluginSource;
  path: string;                   // plugin directory
}

/** The installed tree is plugins/<market>/<id>/<version>; use native path operations on each host. */
export function installedPluginMarketFromPath(pluginPath: string, paths: { basename: typeof basename; dirname: typeof dirname } = { basename, dirname }): string {
  return paths.basename(paths.dirname(paths.dirname(pluginPath)));
}

export interface ActiveDashboardPaneContribution {
  pluginId: string;
  paneId: PaneFocus;
  widgetInstanceId: string;
  widgetType: string;
  title: string;
  canFocus: boolean;
}

export interface ActiveThemeContribution {
  pluginId: string;
  id: string;
  localId: string;
  label: string;
  path: string;
}

export interface ActivePlugin {
  name: string;
  plugin: ElanousPlugin;
  state: unknown;
  ownedSlots: Set<PaneSlot>;
  /** Layout produced by plugin.buildLayout, if any. Consumed by the
   *  dashboard draw loop — null means "no override". */
  layout: Layout | null;
  /** Widget instance ids spawned inside buildLayout. Disposed on
   *  deactivate so plugin lifecycle leaves no orphans. */
  ownedWidgets: string[];
  /** Display focus/key registrations made through PluginContext. */
  ownedDisplayDisposables: DisplayDisposable[];
  /** Commands registered for this activation. */
  ownedCommandDisposables: CommandDisposable[];
  /** Task registrations for this activation. */
  ownedTaskDisposables: Array<{ dispose(): void }>;
  /** Connector registrations are owner-scoped and removed on deactivate. */
  ownedChannelDisposers: Array<() => void>;
  /** Hook registrations from manifest.contributes.hooks[]; disposed on deactivate.
   *  PluginContext does not expose a programmatic hooks registration API. */
  ownedHookDisposers: Array<() => void>;
  /** PX-4: mission registrations (one per contributes.missions[] entry).
   *  Disposers tear down globalMissionRegistry entries on deactivate. */
  ownedMissionDisposers: Array<() => void>;
  /** PX-5: route registrations (one per contributes.routes[] entry).
   *  Disposers remove routes from globalRouteRegistry on deactivate. */
  ownedRouteDisposers: Array<() => void>;
  /** PX-4: workflow definition registrations (one per
   *  contributes.workflows[] entry). The actual runner is the
   *  singleton globalWorkflowRunner — this list only tracks the
   *  definition registry so the host can forget them on deactivate. */
  ownedWorkflowDisposers: Array<() => void>;
  /** Widget types loaded from this plugin's manifest contributions. */
  ownedWidgetTypes: string[];
  /** Dashboard panes contributed by the plugin manifest. */
  dashboardPanes: ActiveDashboardPaneContribution[];
  /** Dashboard views contributed by the plugin manifest, with pane ids
   *  resolved to their runtime `plugin:<plugin>.<pane>` names. */
  dashboardViews: PluginViewContribution[];
  /** Theme files contributed by the active plugin manifest. */
  themeContributions: ActiveThemeContribution[];
  /** Runtime AI tools after manifest metadata/schema merge. */
  aiTools: LLMToolDef[];
  /** Prompt Bank fragment ids synchronized from manifest prompts. */
  promptFragmentIds: string[];
  /** MSS M1.2: per-activation branded URI. The plugin manifest's slug
   *  `name` stays a plain string at the wire boundary; this URI is
   *  scoped to a single activation cycle so MSS bridges (M3 signal
   *  sender narrow · M4 memory participant) can attribute events to a
   *  specific activation rather than the plugin definition. */
  pluginUri: PluginUri;
}

export interface HostHooks {
  shellHookDeps?: Parameters<typeof import('../../plugin-hooks/shell-hook.js').createShellHookHandler>[1];
  /** Append a line to the log pane. */
  log(line: string): void;
  /** Set / clear a HUD segment. */
  hudSet(key: string, value: string, priority?: number): void;
  /** Request a re-render of one or all panes. */
  requestRender(pane?: PaneSlot): void;
  /** Optional scoped display handle for plugin-originated surface
   *  commands. Kept optional so existing tests and hosts can wire it
   *  incrementally. */
  display?: DisplayHandle;
  displayEvents?: DisplayEventBus;
  /** F-3b (2026-04-21) — direct FocusManager primitive handle. When
   *  provided, `ctx.focus.{set,cycle,current}` plugin APIs bypass the
   *  DisplayHandle wrappers and call the primitive directly. Falls
   *  back to `display` when omitted so existing tests / hosts that
   *  don't wire focusManager keep working. Dashboard passes
   *  `coord.focusManagerAPI()` at plugin-host construction site
   *  (src/dashboard.ts). Part of the F-3 caller-migration arc
   *  (내부 문서 `PLAN-f3-caller-migration` §2.2). */
  focusManager?: FocusManager;
  theme?: () => ThemeTokens;
  themeControl?: {
    getState(): unknown;
    setActive(id: string): unknown;
  };
  /** Optional execution-surface factory. Plugins use this instead of
   *  constructing terminal panes or writing to scratch/log directly. */
  execution?: {
    spawn(spec: ExecutionSurfaceSpec): ExecutionSurfaceHandle | Promise<ExecutionSurfaceHandle>;
  };
  /** Dashboard pane control surface. Optional so non-dashboard tests
   *  and alternate hosts can omit it; plugins feature-detect via
   *  ctx.panes. */
  panes?: {
    state(): DashboardPaneState;
    close(pane: string): boolean;
    open(pane: string): boolean;
    openModal(pane: string): boolean;
    setOmitOrder?(panes: string[]): DashboardPaneState;
  };
  /** Transfer focus (no-op if the slot is not plugin-owned). */
  focusPane(pane: PaneSlot): void;
  /** Run an async slash command from within routeKey. Set by dashboard
   *  when it wires its dispatchSlash stack — falls back to the host's
   *  own plugin-contributed dispatchSlash. */
  runSlash?(command: string, args: string[]): Promise<void> | void;
  /** Synthetic text submit — used by Action<'submit'>. Optional; host
   *  logs a warning if a plugin emits submit without this hook. */
  submitText?(text: string): Promise<void> | void;
  /** Open a screen (e.g. 'canvas') on behalf of an activated studio plugin. */
  openStudioScreen?(screen: string, studio: StudioDeclaration): Promise<unknown> | unknown;
}

export interface PluginHostOptions {
  /** Host-owned verified wire adapter; absent until upstream contract is confirmed. Never supplied by tool arguments. */
  solarDecideWire?: import('../../../plugins/upstage-solar-decide/plugin.js').DecideWireContract;
  trustStore?: PluginTrustStore;
  /** PX-2 P4: optional plugin-state persistence backend. When omitted,
   *  ctx.persistentState is undefined (older callers see no change). */
  statePersistence?: import('../../plugin-state/persistence.js').PluginStatePersistence;
  /** Optional user plugin directory, primarily for isolated host instances. */
  userDir?: string;
  /** Optional pack directory for isolated discovery tests. */
  packsDir?: string;
  /** Optional installation state root for isolated host instances. */
  stateRoot?: string;
  /** Overrides the policy's limit for one plugin's trial start (tests play a slow plugin with a short limit). */
  trialLimitMs?: number;
  /** Who the person is, for the studio question. The program leaves it out: the shipped policy and the plan file answer. */
  studioAccess?: Omit<StudioAccessQuestion, 'feature'>;
}

// Parse a Keybinding.key string ('C-S-p', 'tab', 'escape') into its
// parts. Modifier letters: C=ctrl, S=shift, A=alt.
function parseKey(spec: string): { name: string; ctrl: boolean; shift: boolean; alt: boolean } {
  const parts = spec.split('-');
  const name = parts.pop() ?? '';
  const mods = new Set(parts);
  return { name: name.toLowerCase(), ctrl: mods.has('C'), shift: mods.has('S'), alt: mods.has('A') };
}

export function matchesKey(spec: string, ev: KeyEvent): boolean {
  const p = parseKey(spec);
  if ((ev.name ?? '').toLowerCase() !== p.name) return false;
  if (!!ev.ctrl !== p.ctrl) return false;
  if (!!ev.shift !== p.shift) return false;
  if (!!ev.alt !== p.alt) return false;
  return true;
}

export const BUILTIN_DIR = resolve(import.meta.dir, '..', '..', '..', 'plugins');
export const PACKS_DIR = resolve(import.meta.dir, '..', '..', '..', 'packs');
export const USER_DIR = join(homedir(), '.claude', 'plugins');

/** 코드 없이 스킬·그래프만 싣는 팩인가 — 진입점이 기본값(`./plugin.ts`)이고 파일이 없으며, 스킬·그래프를 선언하거나 `skills/` 폴더가 있다. */
export function isSkillOnlyPack(pluginDir: string, manifest: { main: string; contributes?: { skills?: unknown[]; graphs?: unknown[]; aiTools?: { handler?: string }[] } }, hasLegacyEntry: boolean): boolean {
  if (hasLegacyEntry) return false;
  if (manifest.main !== './plugin.ts') return false; // 명시한 진입점이 없으면 그건 결함이다 — 경고를 유지한다.
  const declares = (manifest.contributes?.skills?.length ?? 0) > 0 || (manifest.contributes?.graphs?.length ?? 0) > 0;
  const nativeTools = manifest.contributes?.aiTools;
  const declaresNativeTools = !!nativeTools?.length && nativeTools.every(tool => tool.handler?.startsWith('native:'));
  return declares || declaresNativeTools || existsSync(join(pluginDir, 'skills'));
}

export class PluginHost {
  private available = new Map<string, PluginEntry>();
  private discoveredNodeKinds = new Map<string, NodeKindEntry>();
  private activeEntry: ActivePlugin | null = null;
  private activeEntries = new Map<string, ActivePlugin>();
  private lifecycleTail: Promise<void> = Promise.resolve();
  private hooks: HostHooks;
  private solarDecideWire: PluginHostOptions['solarDecideWire'];
  /** Optional widget host. When set, plugin-host calls buildLayout on
   *  activation and auto-disposes widgets on deactivate. */
  private widgetHost: WidgetHost | null;
  /** Host-level LLM tools that are always available (e.g. layout
   *  controls). Merged with the active plugin's llmTools in
   *  contributedLLMTools(). */
  private hostTools: LLMToolDef[] = [];
  private commands = new CommandRegistry();
  private capabilityPolicy = new PluginCapabilityPolicy();
  private trustStore: PluginTrustStore;
  private userDir: string;
  private packsDir: string;
  private stateRoot: string | undefined;
  private trialLimitMs: number | undefined;
  private readonly studioAccess: Omit<StudioAccessQuestion, 'feature'>;
  private tasks = new PluginTaskService();
  private themeCache = new Map<string, { mtimeMs: number; tokens: ThemeTokenInput }>();
  /** PX-2 P4: plugin-state persistence backend (optional). */
  private statePersistence: import('../../plugin-state/persistence.js').PluginStatePersistence | null = null;
  /** PX-2 P4: shared in-memory session-state map across every active
   *  plugin this session. Cleared when the host is torn down. Keys
   *  are `<pluginId>:<key>` so plugins stay namespaced. */
  private sessionStateMap: Map<string, { value: unknown; subs: Set<(v: unknown) => void> }> = new Map();
  /** Cached PluginStateApi per pluginId — built on first access,
   *  disposed on deactivate so the next activation gets a fresh
   *  handle (and session entries for the old pluginId are cleared). */
  private pluginStateApi: Map<string, import('../../plugin-state/api.js').PluginStateApi> = new Map();

  /** Serialize lifecycle transitions so teardown cannot race reactivation of the same plugin. */
  private serializeLifecycle<T>(operation: () => Promise<T>): Promise<T> {
    const result = this.lifecycleTail.then(operation, operation);
    this.lifecycleTail = result.then(() => undefined, () => undefined);
    return result;
  }

  constructor(hooks: HostHooks, widgetHost: WidgetHost | null = null, opts: PluginHostOptions = {}) {
    this.hooks = hooks;
    this.solarDecideWire = opts.solarDecideWire;
    this.widgetHost = widgetHost;
    this.trustStore = opts.trustStore ?? new PluginTrustStore();
    this.userDir = opts.userDir ?? USER_DIR;
    this.packsDir = opts.packsDir ?? PACKS_DIR;
    this.stateRoot = opts.stateRoot;
    this.trialLimitMs = opts.trialLimitMs;
    this.studioAccess = opts.studioAccess ?? {};
    this.statePersistence = opts.statePersistence ?? null;
    this.registerExecutionHistoryTools();
    this.registerThemeTools();
  }

  /** PX-3 P5: dispatch the StateRestore hook for the plugin we just
   *  activated. Pulls the plugin's persisted '__session__' key from
   *  its own state api (if any) and hands it to registered handlers.
   *  Non-fatal on errors — caller logs a warning. */
  private async dispatchStateRestore(pluginId: string): Promise<void> {
    const { globalHookDispatcher } = await import('../../plugin-hooks/dispatcher.js');
    if (globalHookDispatcher.list('StateRestore').length === 0) return;
    let restoredState: unknown = null;
    if (this.statePersistence) {
      try {
        restoredState = this.statePersistence.read(pluginId, 'session', 'user');
      } catch { /* optional */ }
    }
    await globalHookDispatcher.dispatch('StateRestore', {
      sessionId: 'default',
      pluginId,
      restoredState,
    });
  }

  /** PX-4 P5: register all manifest-declared missions into
   *  globalMissionRegistry. Each registration tracks a disposer on the
   *  active entry so deactivate() tears them down. autostart missions
   *  flip to 'running' inside register() via the registry's own logic. */
  private registerManifestMissions(entry: PluginEntry, active = this.activeEntry): void {
    if (!active) return;
    const specs = entry.manifest.contributes.missions ?? [];
    if (specs.length === 0) return;
    const { globalMissionRegistry } = require('../../plugin-missions/registry.js');
    const stateApi = this.buildPersistentStateContext(active);
    for (const def of specs) {
      try {
        const dispose = globalMissionRegistry.register({
          pluginId: entry.manifest.id,
          pluginDir: entry.path,
          def,
          ...(stateApi ? { stateApi } : {}),
        });
        active.ownedMissionDisposers.push(dispose);
      } catch (err: any) {
        this.hooks.log(`⚠ plugin "${entry.manifest.id}" mission "${def.id}" failed to register: ${err?.message ?? err}`);
      }
    }
  }

  /** PX-5 P2: register all manifest-declared routes into
   *  globalRouteRegistry. Disposers clean up on deactivate. Persists
   *  the compiled snapshot to .elanous/routes.json after each batch so
   *  external tooling (LLM tools, editors) can read it. */
  private registerManifestRoutes(entry: PluginEntry, active = this.activeEntry): void {
    if (!active) return;
    const specs = entry.manifest.contributes.routes ?? [];
    if (specs.length === 0) return;
    const { globalRouteRegistry } = require('../../plugin-routes/registry.js');
    const isBuiltin = entry.source === 'builtin';
    for (const def of specs) {
      try {
        const dispose = globalRouteRegistry.register(entry.manifest.id, def, isBuiltin);
        active.ownedRouteDisposers.push(dispose);
      } catch (err: any) {
        this.hooks.log(`⚠ plugin "${entry.manifest.id}" route "${def.id}" failed to register: ${err?.message ?? err}`);
      }
    }
    // Fire-and-forget persist — the snapshot is advisory cache, not
    // authoritative, so a failure here doesn't block activation.
    void globalRouteRegistry.persist();
  }

  /** PX-4 P5: register all manifest-declared workflows into the
   *  in-memory definition registry so WorkflowList/WorkflowRun can
   *  reach them. Actual execution flows through globalWorkflowRunner
   *  (its dispatchers must be wired by the host at bootstrap). */
  private registerManifestWorkflows(entry: PluginEntry, active = this.activeEntry): void {
    if (!active) return;
    const specs = entry.manifest.contributes.workflows ?? [];
    if (specs.length === 0) return;
    const { registerWorkflowDefinition } = require('../../plugin-workflows/llm-tools.js');
    for (const def of specs) {
      try {
        const dispose = registerWorkflowDefinition(entry.manifest.id, def);
        active.ownedWorkflowDisposers.push(dispose);
      } catch (err: any) {
        this.hooks.log(`⚠ plugin "${entry.manifest.id}" workflow "${def.id}" failed to register: ${err?.message ?? err}`);
      }
    }
  }

  /** Register manifest-declared shell hooks for the plugin being activated.
   *  Installed plugins' hooks stay off (no approval path); disposers unregister them on deactivate. */
  private registerManifestHooks(entry: PluginEntry, active = this.activeEntry): void {
    if (!active) return;
    const declared = entry.manifest.contributes.hooks ?? [];
    const specs = enabledPluginHooks(declared, entry.source);
    if (specs.length === 0) return;
    // Lazy imports so headless tests that don't exercise hooks never
    // pull in the dispatcher stack.
    const { globalHookDispatcher } = require('../../plugin-hooks/dispatcher.js');
    const { createShellHookHandler } = require('../../plugin-hooks/shell-hook.js');
    for (const spec of specs) {
      const handler = createShellHookHandler({
        id: `${entry.manifest.id}:${spec.id}`,
        event: spec.event as any,
        priority: spec.priority ?? 100,
        ...(spec.timeoutMs ? { timeoutMs: spec.timeoutMs } : {}),
        ...(spec.matcher ? { matcher: spec.matcher } : {}),
        command: spec.command,
        ...(spec.cwd ? { cwd: spec.cwd } : {}),
      }, this.hooks.shellHookDeps);
      try {
        const dispose = globalHookDispatcher.register(handler);
        active.ownedHookDisposers.push(dispose);
      } catch (err: any) {
        this.hooks.log(`⚠ plugin "${entry.manifest.id}" hook "${spec.id}" failed to register: ${err?.message ?? err}`);
      }
    }
  }

  /** PX-2 P4: build (and cache) the PluginStateApi for the active
   *  plugin. Returns undefined when no persistence backend is wired
   *  or no plugin is active — callers feature-detect via optional
   *  chaining on ctx.persistentState. */
  private buildPersistentStateContext(active = this.activeEntry): import('../../plugin-state/api.js').PluginStateApi | undefined {
    if (!active || !this.statePersistence) return undefined;
    const existing = this.pluginStateApi.get(active.name);
    if (existing) return existing;
    // Lazy import to avoid pulling the plugin-state module into hosts
    // that never use it (keeps boot time minimal for headless tests).
    const { createPluginStateApi } = require('../../plugin-state/api.js');
    const api = createPluginStateApi(active.name, this.statePersistence, this.sessionStateMap);
    this.pluginStateApi.set(active.name, api);
    return api;
  }

  /** PX-2 P4: drop every session-state entry for one plugin +
   *  disposed API handle. Called from deactivate() so a reactivation
   *  of the same plugin gets a fresh session map scope (persistent
   *  state in ~/.elanous/state survives deactivation — that's the point). */
  private clearPluginStateScope(pluginId: string): void {
    this.pluginStateApi.delete(pluginId);
    const prefix = `${pluginId}:`;
    for (const k of Array.from(this.sessionStateMap.keys())) {
      if (k.startsWith(prefix)) this.sessionStateMap.delete(k);
    }
  }

  /** Register a host-level LLM tool (not tied to any plugin). Useful
   *  for dashboard-provided capabilities like layout control that
   *  should always be accessible to the chat model. */
  registerHostTool(tool: LLMToolDef): void {
    this.hostTools.push(tool);
  }

  private registerExecutionHistoryTools(): void {
    this.registerHostTool({
      name: 'execution_list',
      description: 'List recent plugin task executions.',
      parameters: { type: 'object', properties: { limit: { type: 'number' } } },
      handler: async (args) => this.tasks.executionList(typeof args.limit === 'number' ? args.limit : 20),
    });
    this.registerHostTool({
      name: 'execution_get',
      description: 'Get one execution history record by id.',
      parameters: { type: 'object', properties: { id: { type: 'string' } }, required: ['id'] },
      handler: async (args) => this.tasks.executionGet(String(args.id ?? '')),
    });
    this.registerHostTool({
      name: 'execution_cancel',
      description: 'Cancel an active plugin task execution by id.',
      parameters: { type: 'object', properties: { id: { type: 'string' } }, required: ['id'] },
      handler: async (args) => this.tasks.executionCancel(String(args.id ?? '')),
    });
    this.registerHostTool({
      name: 'execution_rerun',
      description: 'Rerun a plugin task execution by id.',
      parameters: { type: 'object', properties: { id: { type: 'string' } }, required: ['id'] },
      handler: (args) => this.tasks.executionRerun(String(args.id ?? '')),
    });
  }

  private registerThemeTools(): void {
    this.registerHostTool({
      name: 'theme_getState',
      description: 'Return the active semantic dashboard theme state.',
      parameters: { type: 'object', properties: {} },
      handler: async () => this.hooks.themeControl?.getState() ?? {
        active: null,
        tokens: this.hooks.theme?.() ?? null,
        contributions: this.activeThemeContributions(),
      },
    });
    this.registerHostTool({
      name: 'theme_setActive',
      description: 'Set the active dashboard theme id.',
      parameters: { type: 'object', properties: { id: { type: 'string' } }, required: ['id'] },
      handler: async (args) => {
        if (!this.hooks.themeControl) throw new Error('theme control is not available');
        return this.hooks.themeControl.setActive(String(args.id ?? ''));
      },
    });
  }

  /** Attach (or replace) the widget host after construction — lets the
   *  dashboard wire up its own widget registry without making
   *  plugin-host creation depend on it. */
  setWidgetHost(widgetHost: WidgetHost | null): void {
    this.widgetHost = widgetHost;
  }

  /** Scan built-in and user directories, then ledger-listed installations and declared nodes from plugins and packs. */
  /** Newest ledgered version per installed plugin name — installed rows race by version, the host shows the newest edition. */
  private installedMinVersions = new Map<string, string>();

  async discover(): Promise<void> {
    for (const owner of this.discoveredNodeKinds.values()) {
      if (owner.plugin) unregisterPluginNodeKind(owner.graph, owner.kind, owner.plugin, owner);
    }
    this.discoveredNodeKinds.clear();
    this.available.clear();
    this.installedMinVersions.clear();
    await this.scanDir(BUILTIN_DIR, 'builtin');
    await this.scanDir(this.userDir, 'user');
    try {
      const root = this.stateRoot ?? elanousStateRoot();
      const ledgerPath = join(root, 'plugins', 'installed.json');
      if (existsSync(ledgerPath)) {
        const ledger: unknown = JSON.parse(readFileSync(ledgerPath, 'utf8'));
        if (!Array.isArray(ledger) || !ledger.every(row => row && typeof row === 'object'
          && typeof row.name === 'string' && typeof row.version === 'string' && typeof row.market === 'string')) throw new Error('invalid plugin ledger');
        const registered = new Set(ledger.map(row => `${row.market}/${row.name}/${row.version}`));
        // Studio updates must be discoverable without changing selection of other plugins.
        const installations = listInstalledPlugins(root);
        const studioNames = new Set(installations.filter(item => {
          try { return !!loadPluginManifestFromDir(item.path, { id: item.name, version: item.version }).manifest.studio; }
          catch { return false; }
        }).map(item => `${item.market}/${item.name}`));
        for (const key of studioNames) {
          const indices = installations.flatMap((item, index) => `${item.market}/${item.name}` === key ? [index] : []);
          const versions = indices.map(index => installations[index]!).sort((a, b) => {
            try { return compareSemver(b.version, a.version); } catch { return b.version.localeCompare(a.version); }
          });
          indices.forEach((index, i) => { installations[index] = versions[i]!; });
        }
        const quarantined = new Map<string, string>();
        for (const key of studioNames) {
          const [market, name] = key.split('/') as [string, string];
          const version = studioQuarantinedVersion(root, market, name);
          if (version) quarantined.set(key, version);
        }
        for (const installed of installations) {
          if (quarantined.get(`${installed.market}/${installed.name}`) === installed.version) continue;
          if (!registered.has(`${installed.market}/${installed.name}/${installed.version}`)) continue;
          const min = this.installedMinVersions.get(installed.name);
          if (min === undefined || compareSemver(installed.version, min) > 0) this.installedMinVersions.set(installed.name, installed.version);
          await this.scanDir(dirname(installed.path), 'installed', basename(installed.path), installed.name);
        }
      }
    } catch {
      this.hooks.log('⚠ plugin installed.json is invalid; skipping installed plugins');
      debug.log('plugin.discovery', 'error', { reason: 'invalid installed plugin ledger' }, { level: 'warn' });
    }
    for (const entry of this.available.values()) {
      if (!isIsolatedStudioPlugin(entry.plugin)) this.loadDiscoveredNodes(entry.path, entry.manifest);
    }
    this.scanPackNodes();
    debug.log('plugin.discovery', 'complete', { count: this.available.size });
  }

  private loadDiscoveredNodes(pluginDir: string, manifest: PluginManifest): void {
    const before = new Set(listNodeKinds().map((entry) => `${entry.graph}:${entry.kind}`));
    try {
      const result = loadPluginNodes(pluginDir, manifest);
      for (const error of result.errors) {
        this.hooks.log(`⚠ plugin "${manifest.id}" node skipped: ${error}`);
        debug.log('plugin.discovery', 'error', { plugin: manifest.id, reason: String(error) }, { level: 'error' });
      }
    } catch (err: any) {
      const reason = err?.message || String(err);
      this.hooks.log(`⚠ plugin "${manifest.id}" nodes failed to load: ${reason}`);
      debug.log('plugin.discovery', 'error', { plugin: manifest.id, reason }, { level: 'error' });
    } finally {
      for (const entry of listNodeKinds()) {
        const key = `${entry.graph}:${entry.kind}`;
        if (!before.has(key) && entry.plugin === manifest.id) {
          const registered = getNodeKindRegistration(entry.graph, entry.kind);
          if (registered) this.discoveredNodeKinds.set(key, registered);
        }
      }
    }
  }

  private scanPackNodes(): void {
    if (!existsSync(this.packsDir)) return;
    let names: string[];
    try {
      names = readdirSync(this.packsDir);
    } catch (err: any) {
      debug.log('plugin.discovery', 'error', { plugin: null, reason: err?.message || String(err) }, { level: 'error' });
      return;
    }
    for (const name of names) {
      const packDir = join(this.packsDir, name);
      try {
        if (!statSync(packDir).isDirectory() || !existsSync(join(packDir, 'plugin.json'))) continue;
        const { manifest } = loadPluginManifestFromDir(packDir, { id: name, main: './plugin.ts' });
        this.loadDiscoveredNodes(packDir, manifest);
      } catch (err: any) {
        const reason = err?.message || String(err);
        this.hooks.log(`⚠ failed to load pack manifest ${name}: ${reason}`);
        debug.log('plugin.discovery', 'error', { plugin: name, reason }, { level: 'error' });
      }
    }
  }

  private async scanDir(dir: string, source: PluginSource, onlyEntry?: string, expectedId?: string): Promise<void> {
    const exists = existsSync(dir);
    if (!exists) {
      debug.log('plugin.discovery', 'scan', { dir, source, exists, count: 0 });
      return;
    }
    let entries: string[] = [];
    try {
      entries = onlyEntry ? [onlyEntry] : readdirSync(dir);
    } catch (err: any) {
      debug.log('plugin.discovery', 'scan', { dir, source, exists, count: 0 });
      debug.log('plugin.discovery', 'error', {
        plugin: null,
        reason: err?.message || String(err),
      }, { level: 'error' });
      return;
    }
    let count = 0;
    for (const name of entries) {
      const pluginDir = join(dir, name);
      let isDir = false;
      try { isDir = statSync(pluginDir).isDirectory(); } catch { continue; }
      if (!isDir) continue;
      // Portable graph bundles are installer inputs, not legacy repository plugins.
      if (source === 'builtin' && existsSync(join(pluginDir, 'plugin.json'))) {
        try {
          const raw = JSON.parse(readFileSync(join(pluginDir, 'plugin.json'), 'utf8'));
          if (raw?.extensions?.['ai.elanous'] && !raw.main && !raw.studio && !raw.extensions['ai.elanous'].studio) continue;
        } catch { /* manifest loader below reports malformed files */ }
      }
      const hasLegacyEntry = existsSync(join(pluginDir, 'plugin.ts'));
      let manifestLoad: ReturnType<typeof loadPluginManifestFromDir>;
      try {
        manifestLoad = loadPluginManifestFromDir(pluginDir, { id: name, main: './plugin.ts' });
      } catch (err: any) {
        const reason = err?.message || String(err);
        this.hooks.log(`⚠ failed to load plugin manifest ${name}: ${reason}`);
        debug.log('plugin.discovery', 'error', { plugin: name, reason }, { level: 'error' });
        continue;
      }
      if (expectedId && manifestLoad.manifest.id !== expectedId) continue;
      const existing = this.available.get(manifestLoad.manifest.id);
      // Installed rows race by version — the host shows the newest edition; every other source keeps its priority.
      const newerInstalledRow = source === 'installed' && existing?.source === 'installed'
        && compareSemver(manifestLoad.manifest.version, existing.manifest.version) > 0;
      const userOverridesBuiltin = source === 'user' && existing?.source === 'builtin';
      if (existing && !newerInstalledRow && !userOverridesBuiltin) continue;
      // The ledger scan may reach an older edition first — skip rows below the newest ledgered version.
      if (source === 'installed' && !existing) {
        const min = this.installedMinVersions.get(manifestLoad.manifest.id);
        if (min !== undefined && compareSemver(manifestLoad.manifest.version, min) < 0) continue;
      }
      const entry = join(pluginDir, manifestLoad.manifest.main);
      if (!existsSync(entry)) {
        if (isDeclarationOnlyStudio(manifestLoad, hasLegacyEntry)) {
          this.available.set(manifestLoad.manifest.id, {
            plugin: normalizePluginExport({}, manifestLoad.manifest), manifest: manifestLoad.manifest,
            manifestPath: manifestLoad.path, manifestInferred: manifestLoad.inferred, source, path: pluginDir,
          });
          count++;
          continue;
        }
        // Only warn when the directory *looks like* a plugin — i.e. it
        // has a legacy plugin.ts or an explicit manifest. Directories
        // with neither (library-only folders like plugins/iul-shared,
        // category folders like plugins/examples, Claude Code's
        // ~/.claude/plugins/{cache,data,marketplaces} internal state)
        // are silently skipped: they never intended to be plugins.
        const looksLikePlugin = hasLegacyEntry || !manifestLoad.inferred;
        // 스킬·그래프만 싣는 팩(공식 `elanous-basics` 등)은 코드 진입점이 없다 — 매니페스트가 `main` 을
        // 적지 않아 기본값 `./plugin.ts` 가 들어온 것뿐이다. 부팅마다 «main not found» 경고를 내지 않는다.
        if (looksLikePlugin && isSkillOnlyPack(pluginDir, manifestLoad.manifest, hasLegacyEntry)) {
          debug.log('plugin.discovery', 'skill-only', { plugin: manifestLoad.manifest.id });
          continue;
        }
        if (looksLikePlugin) {
          this.hooks.log(`⚠ plugin "${manifestLoad.manifest.id}" main not found: ${manifestLoad.manifest.main}`);
          debug.log('plugin.discovery', 'error', {
            plugin: manifestLoad.manifest.id,
            reason: `main not found: ${manifestLoad.manifest.main}`,
          }, { level: 'error' });
        }
        continue;
      }
      let staticMeta: Partial<ElanousPlugin> = {};
      if (!(source !== 'builtin' && manifestLoad.manifest.studio)) {
        try {
          const inspected = inspectPluginEntryMetadata(entry);
          if (!inspected.ok) {
            this.hooks.log(`⚠ plugin at ${entry} has ${inspected.reason}`);
            debug.log('plugin.discovery', 'error', {
              plugin: manifestLoad.manifest.id,
              reason: inspected.reason,
            }, { level: 'error' });
            continue;
          }
          if (manifestLoad.inferred) staticMeta = inspected.metadata;
        } catch (err: any) {
          const reason = err?.message || String(err);
          this.hooks.log(`⚠ failed to load plugin ${name}: ${reason}`);
          debug.log('plugin.discovery', 'error', { plugin: name, reason }, { level: 'error' });
          continue;
        }
      }
      if (existing && existing.source === 'builtin' && source === 'user') {
        this.hooks.log(`⚠ user plugin "${manifestLoad.manifest.id}" overrides built-in`);
      }
      this.available.set(manifestLoad.manifest.id, {
        plugin: source !== 'builtin' && manifestLoad.manifest.studio
          ? createIsolatedStudioPlugin(manifestLoad.manifest, pluginDir, entry)
          : normalizePluginExport(staticMeta, manifestLoad.manifest),
        manifest: manifestLoad.manifest,
        manifestPath: manifestLoad.path,
        manifestInferred: manifestLoad.inferred,
        source,
        path: pluginDir,
      });
      count++;
    }
    debug.log('plugin.discovery', 'scan', { dir, source, exists, count });
  }

  list(): PluginEntry[] {
    return [...this.available.values()].sort((a, b) => a.plugin.name.localeCompare(b.plugin.name));
  }

  listStudios() {
    const known = new Set(knownPackIds(this.packsDir, this.stateRoot));
    return listStudios(this.list().map(entry => entry.manifest)).map(studio => ({
      ...studio,
      missingPacks: studio.packs.filter(pack => !known.has(pack)),
    }));
  }

  /** The starting works a studio declares, as fresh copies. Unknown or sample-less studios give none. */
  studioSamples(studioId: string): StudioSample[] {
    const matching = listStudios(this.list().map(entry => entry.manifest)).filter(studio => studio.id === studioId);
    return samplesOf(matching.find(studio => studio.samples?.length) ?? matching[0]);
  }

  active(): ActivePlugin | null {
    return this.activeEntry;
  }

  /** All live plugins in activation order. The last entry owns key focus. */
  activePlugins(): ActivePlugin[] {
    return [...this.activeEntries.values()];
  }

  isActive(name: string): boolean {
    return this.activePlugins().some(active => active.name === name || active.plugin.name === name);
  }

  async openStudio(studioId: string, screen?: string): Promise<{ studio: StudioDeclaration; screen: string }> {
    const entry = [...this.available.values()].find(item => item.manifest.studio?.id === studioId);
    if (!entry?.manifest.studio) throw new Error(`studio "${studioId}" is not installed`);
    const studio = entry.manifest.studio;
    const targetScreen = screen ?? studio.home;
    if (targetScreen !== studio.home && !studio.menu.some(item => item.open === targetScreen)) {
      throw new Error(`studio "${studioId}" has no screen "${targetScreen}"`);
    }
    await this.activate(entry.manifest.id);
    if (!this.hooks.openStudioScreen) {
      throw new Error(`studio "${studioId}" cannot open screen "${targetScreen}" without a desktop opener`);
    }
    await this.hooks.openStudioScreen(targetScreen, studio);
    return { studio, screen: targetScreen };
  }

  activate(name: string): Promise<void> {
    return this.serializeLifecycle(() => this.activateWithDependenciesNow(name));
  }

  /** Why this studio, or this tool or command of it, is closed to the person here. The one question is mayUseStudio. */
  private closedStudio(studio: StudioDeclaration | undefined, feature?: string): string | null {
    if (!studio) return null;
    const answer = mayUseStudio(studio.access, { ...this.studioAccess, ...(feature === undefined ? {} : { feature }) }, studio.id);
    if (answer.allowed) return null;
    debug.log('plugin.studio', 'closed', { studio: studio.id, ...(feature === undefined ? {} : { feature }), reason: answer.reason });
    return `${studio.name.en}: ${answer.reason}`;
  }

  private missingStudioPacks(studio: StudioDeclaration | undefined): string | null {
    if (!studio) return null;
    const known = new Set(knownPackIds(this.packsDir, this.stateRoot));
    const missing = studio.packs.filter(pack => !known.has(pack));
    if (!missing.length) return null;
    return `This studio needs a pack that is not installed: ${missing.join(', ')}
${unknownStudioPacks(studio, known).join('\n')}`;
  }

  private async activateWithDependenciesNow(name: string): Promise<void> {
    const ordered: PluginEntry[] = [];
    const visiting = new Set<string>();
    const visited = new Set<string>();
    const visit = (requested: string): void => {
      const entry = this.resolveEntry(requested);
      if (!entry) throw new Error(`plugin "${requested}" not found — try /plugin list`);
      const id = entry.manifest.id;
      const packError = this.missingStudioPacks(entry.manifest.studio);
      if (packError) throw new Error(packError);
      const closed = this.closedStudio(entry.manifest.studio);
      if (closed) throw new Error(closed);
      if (visiting.has(id)) throw new Error(`plugin dependency cycle: ${[...visiting, id].join(' -> ')}`);
      if (visited.has(id)) return;
      visiting.add(id);
      for (const declaration of entry.manifest.dependencies?.plugins ?? []) {
        const ref = parseDeclaredPluginRef(declaration);
        if (ref.optional) continue;
        const dependency = this.available.get(ref.id);
        if (!dependency || !satisfiesSemver(dependency.manifest.version, ref.range) ||
          (ref.market && !(dependency.source === 'installed' && installedPluginMarketFromPath(dependency.path) === ref.market))) {
          throw new Error(`plugin "${id}" requires active plugin ${ref.id}@${ref.range}`);
        }
        visit(ref.id);
      }
      visiting.delete(id);
      visited.add(id);
      ordered.push(entry);
    };
    visit(name);
    if (ordered.length > 1 && ordered.some(entry => !entry.manifest.allowMultiActive)) {
      throw new Error(`plugin dependency activation requires allowMultiActive: ${ordered.map(entry => entry.manifest.id).join(', ')}`);
    }
    const newlyActive: string[] = [];
    try {
      for (const entry of ordered) {
        if (this.activeEntries.has(entry.manifest.id)) continue;
        const started = performance.now();
        try {
          await this.activateNow(entry.manifest.id);
        } catch (error) {
          if (!(error instanceof StudioCodeFailure)) throw error;
          if (entry.source !== 'installed' || !entry.manifest.studio) throw error.cause;
          const root = this.stateRoot ?? elanousStateRoot();
          const market = installedPluginMarketFromPath(entry.path);
          const restored = studioFailed(root, market, entry.manifest.id, entry.manifest.version);
          if (!restored) throw error.cause;
          // Replace only this studio, without rebuilding another active plugin's node registrations.
          const candidate = listInstalledPlugins(root).find(item => item.market === market && item.name === entry.manifest.id && item.version === restored);
          if (!candidate) throw error.cause;
          this.available.delete(entry.manifest.id);
          // The broken update set the floor of what may be shown; the restored version is below it.
          this.installedMinVersions.set(entry.manifest.id, restored);
          await this.scanDir(dirname(candidate.path), 'installed', basename(candidate.path), candidate.name);
          const selected = this.available.get(entry.manifest.id);
          if (!selected || selected.source !== 'installed' || selected.manifest.version !== restored ||
              installedPluginMarketFromPath(selected.path) !== market || !selected.manifest.studio) throw error.cause;
          await this.activateNow(selected.manifest.id);
          studioSucceeded(root, market, selected.manifest.id, restored);
          this.hooks.log(`Restored studio ${entry.manifest.studio.name.en} to version ${restored}.`);
          newlyActive.push(selected.manifest.id);
          continue;
        }
        newlyActive.push(entry.manifest.id);
        if (entry.manifest.studio) {
          try { recordStudioStartup(this.stateRoot ?? elanousStateRoot(), entry.manifest.studio.id, performance.now() - started); }
          catch { this.hooks.log('Studio startup measurement could not be saved.'); }
        }
        if (entry.source === 'installed' && entry.manifest.studio) {
          studioSucceeded(this.stateRoot ?? elanousStateRoot(), installedPluginMarketFromPath(entry.path), entry.manifest.id, entry.manifest.version);
        }
      }
    } catch (error) {
      for (const id of newlyActive.reverse()) await this.deactivateNow(id);
      throw error;
    }
  }

  /**
   * What this is, said plainly: a TRIAL start, not a wall. An ordinary plugin's entry is started once in a child process so that a
   * start that throws, or never returns, does not take the host with it. That child has the host's whole environment, files and
   * network, and a plugin with hooks, panes, tools or commands is imported into the host itself right after a good trial. Only an
   * installed studio is really closed off (isolated-studio-runtime.ts). A plugin without hooks gets its first state from the
   * child's line, which is JSON; a plugin that is imported into the host makes its first state there, as it is.
   */
  private async loadPluginIsolated(entry: PluginEntry): Promise<{ plugin: ElanousPlugin; state: unknown }> {
    if (isIsolatedStudioPlugin(entry.plugin)) {
      return { plugin: entry.plugin, state: entry.plugin.initialState() };
    }
    const entryFile = join(entry.path, entry.manifest.main);
    if (!existsSync(entryFile)) {
      return { plugin: entry.plugin, state: entry.plugin.initialState() };
    }
    // A-PLUGIN-TRIAL-ALWAYS-ENDS: the trial start has a limit (policy). A plugin that never finishes its own start would otherwise
    // hold «/plugin activate» for ever and leave its child behind. Over the limit exactly this child is ended, and the person is told.
    const limitMs = this.trialLimitMs ?? pluginTrialLimitMs();
    const proc = Bun.spawn(
      [process.execPath, '-e', ISOLATED_ACTIVATION_RUNNER, entryFile, entry.manifest.id, String(Date.now())],
      { cwd: entry.path, stdout: 'pipe', stderr: 'pipe' },
    );
    let over = false;
    const limit = setTimeout(() => { over = true; try { proc.kill('SIGKILL'); } catch { /* already gone */ } }, limitMs); // wait-reason: the policy's limit for one plugin's trial start; cleared when the child ends
    const collect = (stream: ReadableStream<Uint8Array>) => {
      const box = { text: '', done: Promise.resolve() };
      box.done = (async () => { const decoder = new TextDecoder(); for await (const chunk of stream) box.text += decoder.decode(chunk, { stream: true }); })().catch(() => { /* a closed pipe ends the reading */ });
      return box;
    };
    const out = collect(proc.stdout), err = collect(proc.stderr);
    let exitCode: number;
    try { exitCode = await proc.exited; } finally { clearTimeout(limit); }
    // The child is gone. Something it started may still hold its pipes open: what was written is already here, so the reading gets a moment, not for ever.
    let grace: ReturnType<typeof setTimeout> | undefined;
    await Promise.race([Promise.all([out.done, err.done]), new Promise<void>(done => { grace = setTimeout(done, TRIAL_PIPE_GRACE_MS); })]); // wait-reason: lets the last bytes of an ended child arrive; bounded so that a held pipe cannot hang the start
    clearTimeout(grace);
    if (over) {
      const seconds = Math.round(limitMs / 100) / 10;
      const reason = `plugin "${entry.manifest.id}" did not finish starting within ${seconds} seconds, so its trial process was ended and the plugin is not active. A plugin must return from its start (initialState) without waiting for a timer, a watcher or a connection.`;
      this.hooks.log(`⚠ ${reason}`);
      debug.log('plugin.discovery', 'error', { plugin: entry.manifest.id, reason: 'trial start over the limit', limitMs }, { level: 'error' });
      throw new StudioCodeFailure(new Error(reason));
    }
    const stdoutText = out.text, stderrText = err.text;
    const markerLine = stdoutText
      .split('\n')
      .reverse()
      .find(line => line.startsWith(ISOLATED_PLUGIN_MARKER));
    let parsed: {
      ok?: boolean;
      stage?: string;
      message?: string;
      state?: unknown;
      hasHostHooks?: boolean;
      metadata?: Partial<ElanousPlugin>;
    } | undefined;
    if (markerLine) {
      try {
        parsed = JSON.parse(markerLine.slice(ISOLATED_PLUGIN_MARKER.length));
      } catch {
        parsed = undefined;
      }
    }
    if (!parsed || !parsed.ok || exitCode !== 0) {
      const reason = parsed?.message || stderrText.trim() || `isolated plugin activation exited ${exitCode}`;
      if (parsed?.stage === 'load' && reason === 'no default export') {
        this.hooks.log(`⚠ plugin at ${entryFile} has ${reason}`);
        debug.log('plugin.discovery', 'error', { plugin: entry.manifest.id, reason }, { level: 'error' });
      } else if (parsed?.stage === 'load') {
        this.hooks.log(`⚠ failed to load plugin ${entry.manifest.id}: ${reason}`);
        debug.log('plugin.discovery', 'error', { plugin: entry.manifest.id, reason }, { level: 'error' });
      }
      throw new StudioCodeFailure(new Error(reason));
    }
    let state: unknown = parsed.state ?? {};
    let basePlugin: ElanousPlugin;
    if (parsed.hasHostHooks) {
      const mod = await import(`${entryFile}?t=${Date.now()}`);
      const loaded: Partial<ElanousPlugin> | undefined = mod.default ?? mod.plugin;
      // This plugin runs in the host from here on, so its first state is made here too: the child's line is JSON, and a Set, a Map,
      // a Date or a function would not arrive as it was (consensus-trader starts with a Set). The trial above has shown that the
      // start returns and does not throw.
      if (loaded && typeof loaded.initialState === 'function') {
        try { const own = await loaded.initialState(); state = own === undefined ? {} : own; }
        catch (error) { throw new StudioCodeFailure(error); }
      }
      basePlugin = loaded
        ? normalizePluginExport({ ...loaded, initialState: () => state }, entry.manifest)
        : normalizePluginExport({ ...parsed.metadata, initialState: () => state }, entry.manifest);
    } else {
      basePlugin = normalizePluginExport({ ...parsed.metadata, initialState: () => state }, entry.manifest);
    }
    const plugin: ElanousPlugin = {
      ...basePlugin,
      ...(Object.keys(entry.plugin.panes).length > 0 ? { panes: entry.plugin.panes } : {}),
      ...(entry.plugin.llmTools && entry.plugin.llmTools.length > 0 ? { llmTools: entry.plugin.llmTools } : {}),
      ...(entry.plugin.slashCommands && entry.plugin.slashCommands.length > 0 ? { slashCommands: entry.plugin.slashCommands } : {}),
      ...(entry.plugin.widgets && entry.plugin.widgets.length > 0 ? { widgets: entry.plugin.widgets } : {}),
      ...(entry.plugin.channelAdapters && entry.plugin.channelAdapters.length > 0 ? { channelAdapters: entry.plugin.channelAdapters } : {}),
      ...(entry.plugin.onActivate ? { onActivate: entry.plugin.onActivate } : {}),
      ...(entry.plugin.onDeactivate ? { onDeactivate: entry.plugin.onDeactivate } : {}),
      ...(entry.plugin.buildLayout ? { buildLayout: entry.plugin.buildLayout } : {}),
      ...(entry.plugin.isBusy ? { isBusy: entry.plugin.isBusy } : {}),
      ...(entry.plugin.onKey ? { onKey: entry.plugin.onKey } : {}),
    };
    entry.plugin = plugin;
    return { plugin, state };
  }

  private async activateNow(name: string): Promise<void> {
    const entry = this.resolveEntry(name);
    if (!entry) throw new Error(`plugin "${name}" not found — try /plugin list`);
    const packError = this.missingStudioPacks(entry.manifest.studio);
    if (packError) throw new Error(packError);
    if (this.activeEntries.has(entry.manifest.id)) return;
    const peers = this.activePlugins().map(active => this.available.get(active.name)!.manifest);
    if (peers.length > 0) {
      if (!entry.manifest.allowMultiActive || peers.some(peer => !peer.allowMultiActive)) {
        await this.deactivateAllNow();
      } else {
        const decision = checkPeerCompat(entry.manifest, peers);
        if (!decision.ok) throw new Error(decision.reason);
      }
    }

    const isolated = await this.loadPluginIsolated(entry);
    const plugin = isolated.plugin;
    if (peers.length > 0 && entry.manifest.allowMultiActive && peers.every(peer => peer.allowMultiActive)) {
      const occupiedSlots = new Map<PaneSlot, string>();
      for (const active of this.activePlugins()) {
        for (const slot of active.ownedSlots) occupiedSlots.set(slot, active.name);
      }
      const collision = (Object.keys(plugin.panes) as PaneSlot[])
        .find(slot => occupiedSlots.has(slot));
      if (collision) {
        throw new Error(`plugin "${entry.manifest.id}" cannot activate: pane slot "${collision}" is already owned by "${occupiedSlots.get(collision)}"`);
      }
    }
    const loadedWidgetTypes: string[] = [];
    try {
      if (!isIsolatedStudioPlugin(plugin)) loadedWidgetTypes.push(...await this.loadManifestWidgets(entry));
    } catch (err) {
      for (const type of loadedWidgetTypes) this.widgetHost?.unregisterType(type);
      throw err;
    }

    // Phase 5 — programmatic widget contributions declared on the
    // plugin object itself (vs. the manifest-based `contributes.widgets`
    // path handled above). Registered with source='plugin' so deactivate
    // cleanup (shared with the manifest path) owner-scopes the unregister.
    if (plugin.widgets && plugin.widgets.length > 0) {
      if (!this.widgetHost) {
        // No registry — nothing to roll back. Manifest path runs first
        // and would have failed on its own pre-check when widgets are
        // present, so loadedWidgetTypes is empty here.
        throw new Error(`plugin "${name}" declares widgets but host has no widget registry`);
      }
      try {
        for (const def of plugin.widgets) {
          if (!def || !def.type) continue;
          this.widgetHost.register(def, 'plugin', entry.path);
          loadedWidgetTypes.push(def.type);
        }
      } catch (err) {
        for (const type of loadedWidgetTypes) this.widgetHost?.unregisterType(type);
        throw err;
      }
    }

    // Verify widget deps before any state changes
    const requiredWidgets = [
      ...(plugin.requiredWidgets ?? []),
      ...manifestRequiredWidgets(entry.manifest),
    ].filter((value, index, all) => all.indexOf(value) === index);
    if (requiredWidgets.length > 0) {
      if (!this.widgetHost) {
        throw new Error(`plugin "${name}" declares requiredWidgets but host has no widget registry`);
      }
      const missing = requiredWidgets.filter(t => !this.widgetHost!.hasType(t));
      if (missing.length > 0) {
        for (const type of loadedWidgetTypes) this.widgetHost?.unregisterType(type);
        throw new Error(`plugin "${name}" requires widget type(s) not installed: ${missing.join(', ')}`);
      }
    }

    let aiTools: LLMToolDef[];
    try {
      aiTools = isIsolatedStudioPlugin(plugin) ? [] : await this.resolveAITools(entry, plugin.llmTools ?? []);
    } catch (err) {
      for (const type of loadedWidgetTypes) this.widgetHost?.unregisterType(type);
      throw err;
    }
    const peerToolNames = new Set(this.activePluginLLMTools().map(tool => tool.name));
    const collidingTool = aiTools.find(tool => peerToolNames.has(tool.name));
    if (collidingTool) {
      for (const type of loadedWidgetTypes) this.widgetHost?.unregisterType(type);
      throw new Error(`plugin tool "${collidingTool.name}" already belongs to an active plugin`);
    }

    const state = isolated.state;
    const ownedSlots = new Set<PaneSlot>(Object.keys(plugin.panes) as PaneSlot[]);

    getGlobalElementRegistry().register('plugin', entry.manifest.id, {
      kind: 'plugin', id: entry.manifest.id,
    });
    publishElementEvent('plugin', entry.manifest.id, 'create');
    const previousFocus = this.activeEntry;
    const activating: ActivePlugin = {
      name: entry.manifest.id,
      plugin,
      state,
      ownedSlots,
      layout: null,
      ownedWidgets: [],
      ownedDisplayDisposables: [],
      ownedCommandDisposables: [],
      ownedTaskDisposables: [],
      ownedChannelDisposers: [],
      ownedHookDisposers: [],
      ownedMissionDisposers: [],
      ownedRouteDisposers: [],
      ownedWorkflowDisposers: [],
      ownedWidgetTypes: loadedWidgetTypes,
      dashboardPanes: [],
      dashboardViews: [],
      themeContributions: [],
      aiTools,
      promptFragmentIds: [],
      // MSS M1.2: brand this activation. Reactivating the same plugin
      // mints a fresh URI — that's the point (each cycle is a new
      // observable identity for downstream MSS bridges).
      pluginUri: mintPluginUri(),
    };
    this.activeEntry = activating;
    this.activeEntries.set(activating.name, activating);
    try {
      // Manifest contributions can execute host code or control host surfaces.
      // An isolated studio has no bridge for these; do not register them here.
      if (!isIsolatedStudioPlugin(plugin)) {
        activating.ownedCommandDisposables.push(this.commands.registerPluginCommands({
          pluginId: entry.manifest.id,
          manifest: entry.manifest,
          slashCommands: plugin.slashCommands ?? [],
          context: () => this.buildContext(activating),
        }));
        activating.ownedTaskDisposables.push(this.tasks.registerPluginTasks(entry.manifest.contributes.tasks ?? [], {
          pluginId: entry.manifest.id,
          pluginDir: entry.path,
          // WD7 — plugin workspaceDir follows the active project.
          workspaceDir: getSessionCwd(),
          execution: this.buildExecutionContext(activating),
        }));
        this.loadManifestDashboardContributions(entry, activating);
        this.loadManifestPromptContributions(entry, activating);
        // PX-3: register manifest-declared shell hooks BEFORE onActivate
        // so the plugin can assume its own hooks are already wired when
        // it boots.
        this.registerManifestHooks(entry, activating);
        // PX-4: missions + workflows register here too so onActivate sees
        // them in globalMissionRegistry / workflow definition registry.
        this.registerManifestMissions(entry, activating);
        this.registerManifestWorkflows(entry, activating);
        // PX-5: routes register at activate so the keyword detector +
        // Turn hook see them immediately.
        this.registerManifestRoutes(entry, activating);
      }
      // PX-3 P5: StateRestore hook — fires ONCE per plugin activation,
      // delivering the plugin's persisted state blob. Fire-and-forget;
      // return value ignored. Zero cost when no handlers registered.
      try {
        await this.dispatchStateRestore(entry.manifest.id);
      } catch (err: any) {
        this.hooks.log(`⚠ plugin "${entry.manifest.id}" StateRestore failed: ${err?.message ?? err}`);
      }
    } catch (err) {
      await this.deactivateNow(activating.name);
      throw err;
    }
    const ctx = this.buildContext(activating);
    try {
      try { await plugin.onActivate?.(ctx); } catch (error) {
        if (error instanceof StudioBoundaryUnavailable) throw error;
        throw new StudioCodeFailure(error);
      }
      for (const adapter of plugin.channelAdapters ?? []) {
        if (!entry.manifest.contributes.connectors?.some(connector => connector.id === adapter.type)) {
          throw new Error(`channel connector ${adapter.type} must be declared in contributes.connectors`);
        }
        // The manifest declaration alone is not an active channel.
        activating.ownedChannelDisposers.push(registerOutboundAdapter(adapter));
      }
      // Resolve layout after onActivate so the plugin can initialize
      // state first (e.g. fetch remote rows). buildLayout can spawn
      // widgets via the tracked helper — we record ids for dispose.
      if (plugin.buildLayout && this.widgetHost) {
        const layoutCtx = this.buildLayoutCtx(activating);
        const layout = plugin.buildLayout(layoutCtx);
        if (layout) activating.layout = layout;
      }
      this.hooks.hudSet('mode', this.activeEntry ? `mode: ${this.activeEntry.name}` : '', 10);
    } catch (err: any) {
      this.hooks.log(`⚠ plugin "${name}" activation failed: ${err?.message || err}`);
      // Best-effort cleanup — dispose any widgets that made it
      const reg = getGlobalElementRegistry();
      reg.unregister('plugin', entry.manifest.id);
      publishElementEvent('plugin', entry.manifest.id, 'delete');
      if (this.widgetHost) {
        for (const id of activating.ownedWidgets) {
          this.widgetHost.dispose(id);
          reg.unregister('widget', id);
          publishElementEvent('widget', id, 'delete');
        }
      }
      {
        for (const d of activating.ownedDisplayDisposables) d.dispose();
        for (const d of activating.ownedCommandDisposables) d.dispose();
        for (const d of activating.ownedTaskDisposables) d.dispose();
        for (const d of activating.ownedChannelDisposers) d();
        for (const d of activating.ownedHookDisposers) d();
        for (const d of activating.ownedMissionDisposers) d();
        for (const d of activating.ownedRouteDisposers) d();
        for (const d of activating.ownedWorkflowDisposers) d();
        for (const type of activating.ownedWidgetTypes) this.widgetHost?.unregisterType(type);
        for (const id of activating.promptFragmentIds) getPromptBankStore().delete(id);
      }
      this.clearPluginStateScope(activating.name);
      this.activeEntries.delete(activating.name);
      if (this.activeEntry === activating) {
        this.activeEntry = previousFocus && this.activeEntries.get(previousFocus.name) === previousFocus
          ? previousFocus : this.activePlugins().at(-1) ?? null;
      }
      this.hooks.hudSet('mode', this.activeEntry ? `mode: ${this.activeEntry.name}` : '', 10);
      throw err;
    }
  }

  deactivate(name?: string): Promise<void> {
    return this.serializeLifecycle(() => this.deactivateNow(name));
  }

  private async deactivateNow(name?: string): Promise<void> {
    const target = name ? this.activeEntries.get(name) : this.activeEntry;
    if (!target) return;
    const previousFocus = this.activeEntry;
    this.activeEntry = target;
    const ctx = this.buildContext(target);
    try {
      await target.plugin.onDeactivate?.(ctx);
    } catch (err: any) {
      this.hooks.log(`⚠ plugin "${target.name}" onDeactivate failed: ${err?.message || err}`);
    }
    const reg = getGlobalElementRegistry();
    // Dispose every widget this plugin spawned through PluginLayoutCtx
    if (this.widgetHost) {
      for (const id of target.ownedWidgets) {
        this.widgetHost.dispose(id);
        reg.unregister('widget', id);
        publishElementEvent('widget', id, 'delete');
      }
    }
    for (const d of target.ownedDisplayDisposables) d.dispose();
    for (const d of target.ownedCommandDisposables) d.dispose();
    for (const d of target.ownedTaskDisposables) d.dispose();
    for (const d of target.ownedChannelDisposers) d();
    const promptStore = getPromptBankStore();
    for (const id of target.promptFragmentIds) promptStore.delete(id);
    // PX-3: dispose hook registrations for this plugin.
    for (const d of target.ownedHookDisposers) {
      try { d(); } catch { /* best-effort */ }
    }
    // PX-4: dispose mission + workflow registrations.
    for (const d of target.ownedMissionDisposers) {
      try { d(); } catch { /* best-effort */ }
    }
    for (const d of target.ownedWorkflowDisposers) {
      try { d(); } catch { /* best-effort */ }
    }
    // PX-5: dispose route registrations + re-persist.
    for (const d of target.ownedRouteDisposers) {
      try { d(); } catch { /* best-effort */ }
    }
    if (target.ownedRouteDisposers.length > 0) {
      try {
        const { globalRouteRegistry } = require('../../plugin-routes/registry.js');
        void globalRouteRegistry.persist();
      } catch { /* best-effort */ }
    }
    for (const type of target.ownedWidgetTypes) this.widgetHost?.unregisterType(type);
    // PX-2 P4: drop session-state entries + cached api handle for
    // this plugin. Persistent state in ~/.elanous/state survives.
    this.clearPluginStateScope(target.name);
    reg.unregister('plugin', target.name);
    publishElementEvent('plugin', target.name, 'delete');
    this.activeEntries.delete(target.name);
    if (this.activeEntry === target) {
      this.activeEntry = previousFocus && this.activeEntries.get(previousFocus.name) === previousFocus
        ? previousFocus
        : this.activePlugins().at(-1) ?? null;
    }
    this.hooks.hudSet('mode', this.activeEntry ? `mode: ${this.activeEntry.name}` : '', 10);
  }

  deactivateAll(): Promise<void> {
    return this.serializeLifecycle(() => this.deactivateAllNow());
  }

  private async deactivateAllNow(): Promise<void> {
    for (const active of [...this.activeEntries.values()].reverse()) await this.deactivateNow(active.name);
  }

  /** Layout produced by the active plugin's buildLayout, or null when
   *  no plugin is active or it returned no layout. */
  activeLayout(): Layout | null {
    return this.activeEntry?.layout ?? null;
  }

  activeDashboardPanes(): ActiveDashboardPaneContribution[] {
    return this.activePlugins().flatMap(active => active.dashboardPanes);
  }

  activeDashboardViews(): PluginViewContribution[] {
    return this.activePlugins().flatMap(active => active.dashboardViews);
  }

  activeThemeContributions(): ActiveThemeContribution[] {
    return this.activePlugins().flatMap(active => active.themeContributions);
  }

  loadThemeTokens(id: string): ThemeTokenInput | null {
    const contribution = this.activeThemeContributions().find(theme =>
      theme.id === id
      || theme.localId === id
      || `${theme.pluginId}.${theme.localId}` === id
    );
    if (!contribution) return null;
    const stat = statSync(contribution.path);
    const cached = this.themeCache.get(contribution.path);
    if (cached && cached.mtimeMs === stat.mtimeMs) return cached.tokens;
    const raw = JSON.parse(readFileSync(contribution.path, 'utf8'));
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
      throw new Error(`plugin theme "${id}" must be a JSON object`);
    }
    const tokens = raw as ThemeTokenInput;
    this.themeCache.set(contribution.path, { mtimeMs: stat.mtimeMs, tokens });
    return tokens;
  }

  /** Reload a specific plugin's module (dev helper). */
  async reload(name: string): Promise<void> {
    const entry = this.resolveEntry(name);
    const wasActive = entry ? this.activeEntries.has(entry.manifest.id) : false;
    if (wasActive) await this.deactivate(entry!.manifest.id);
    if (!entry) throw new Error(`plugin "${name}" not found`);
    await this.scanDir(join(entry.path, '..'), entry.source);
    if (wasActive) await this.activate(entry.manifest.id);
  }

  /** Route a keystroke through the active plugin's handler stack.
   *  Priority: busy guard → keybindings → focused pane.onKey → plugin.onKey.
   *  Returns 'consumed' when the plugin handled it (caller must `continue`)
   *  or 'passthrough' when the dashboard should fall back to its own
   *  browse-mode key logic. */
  async routeKey(ev: KeyEvent, focus: PaneSlot): Promise<'consumed' | 'passthrough'> {
    const active = this.activePlugins().find(plugin => plugin.ownedSlots.has(focus)) ?? this.activeEntry;
    if (!active) return 'passthrough';
    this.activeEntry = active;

    // Busy guard — plugin owns long-running input blocking. Caller still
    // gets 'consumed' so the dashboard main loop swallows the key.
    if (active.plugin.isBusy?.(active.state as any)) return 'consumed';

    // 1. Static keybindings lookup
    const bindings = active.plugin.keybindings ?? [];
    const binding = bindings.find(kb => matchesKey(kb.key, ev));
    if (binding) {
      const [cmd, ...args] = binding.command.split(/\s+/);
      if (!cmd) return 'consumed';
      if (this.hooks.runSlash) {
        await this.hooks.runSlash(cmd, args);
      } else {
        await this.dispatchCommand(cmd, args, { surface: 'keybinding' });
      }
      return 'consumed';
    }

    // 2. Focused pane.onKey — only if plugin owns the slot
    if (active.ownedSlots.has(focus)) {
      const pane = active.plugin.panes[focus];
      if (pane?.onKey) {
        const action = pane.onKey(ev, active.state as any);
        if (action.type !== 'none') {
          await this.applyAction(action);
          return 'consumed';
        }
      }
    }

    // 3. Plugin-global onKey
    if (active.plugin.onKey) {
      const action = active.plugin.onKey(ev, active.state as any, this.buildContext(active));
      if (action.type !== 'none') {
        await this.applyAction(action);
        return 'consumed';
      }
    }

    return 'passthrough';
  }

  /** Apply an Action returned by a pane or plugin handler. */
  private async applyAction(action: Action): Promise<void> {
    switch (action.type) {
      case 'none': return;
      case 'refresh': this.hooks.requestRender(action.pane); return;
      case 'focus': this.hooks.focusPane(action.pane); return;
      case 'deactivate': await this.deactivate(); return;
      case 'submit':
        if (this.hooks.submitText) await this.hooks.submitText(action.text);
        else this.hooks.log(`⚠ plugin emitted submit but host has no submitText hook: "${action.text}"`);
        return;
    }
  }

  /** Slash commands contributed by the active plugin. */
  contributedSlashCommands(): SlashCommand[] {
    return this.activePlugins().flatMap(active => this.commands.list({ pluginId: active.name })
      .map(command => commandToSlashMetadata(command, (args) => this.dispatchCommand(command.id, args))));
  }

  /** Active plugin command catalog. Includes hidden/internal commands
   *  when requested. Handlers stay private to dispatchCommand. */
  contributedCommands(opts: { includeHidden?: boolean } = {}): RegisteredCommand[] {
    return this.activePlugins().flatMap(active => this.commands.list({ pluginId: active.name, includeHidden: opts.includeHidden }));
  }

  hostLLMTools(): LLMToolDef[] {
    return [...this.hostTools];
  }

  activePluginLLMTools(): LLMToolDef[] {
    return this.activePlugins().flatMap(active => active.aiTools);
  }

  /** LLM tool defs contributed by the active plugin + any host-level
   *  tools (registerHostTool). The chat loop merges these into the
   *  provider request so the model can invoke both layers directly. */
  contributedLLMTools(): LLMToolDef[] {
    return [...this.hostLLMTools(), ...this.activePluginLLMTools()];
  }

  executionHistory(limit = 20): ExecutionHistoryRecord[] {
    return this.tasks.executionList(limit);
  }

  /** Resolve a tool_call by name and invoke its handler.
   *  Returns either `{ ok: true, result }` (to be fed back to the model
   *  as tool_result) or `{ ok: false, error }` with a string description.
   *  Tool errors are structured values — they do NOT throw so the chat
   *  loop can append the error as tool_result and let the model recover.
   *  Host-level tools are dispatched even when no plugin is active. */
  async dispatchTool(
    name: string,
    args: Record<string, unknown>,
  ): Promise<{ ok: true; result: unknown } | { ok: false; error: string }> {
    const tool = this.contributedLLMTools().find(t => t.name === name);
    if (!tool) {
      debug.log('plugin.tool.miss', `unknown tool "${name}"`, { args });
      return { ok: false, error: `unknown tool "${name}"` };
    }
    const started = Date.now();
    const owner = this.activePlugins().find(active => active.aiTools.includes(tool));
    debug.log('plugin.tool', name, { args, plugin: owner?.name ?? null });
    try {
      const activePlugin = owner ? this.available.get(owner.name) : undefined;
      const closed = this.closedStudio(activePlugin?.manifest.studio, name);
      if (closed) return { ok: false, error: closed };
      const handlerRef = activePlugin?.manifest.contributes.aiTools?.find((candidate) => candidate.name === name)?.handler;
      if (activePlugin && handlerRef && isGraphRouteHandler(handlerRef)) {
        const { loadGraphPluginFromDir } = await import('../../graph-runner/graph-manifest-loader.js');
        const declaredGraphIds = new Set(Object.keys(loadGraphPluginFromDir(activePlugin.path).graphs));
        if (!graphRouteHandlerAllowed(handlerRef, declaredGraphIds)) throw new Error(`graph route is not allowlisted: ${name}`);
      }
      // Host tools can run outside any plugin context — buildContext
      // falls back to a minimal stub when activeEntry is null.
      const ctx = owner ? this.buildContext(owner) : this.buildHostContext();
      const result = await tool.handler(args, ctx);
      debug.log('plugin.tool.done', name, {
        durationMs: Date.now() - started,
        result: previewResult(result),
      });
      return { ok: true, result };
    } catch (err: any) {
      debug.log('plugin.tool.error', name, {
        message: err?.message || String(err),
        durationMs: Date.now() - started,
      }, { level: 'error' });
      return { ok: false, error: err?.message || String(err) };
    }
  }

  /** Minimal PluginContext stand-in for host-tool invocations when no
   *  plugin is active. Logs + hudSet still flow to the dashboard; the
   *  state-related fields return safe defaults. */
  private buildHostContext(): PluginContext {
    const host = this;
    return {
      pluginName: '',
      state: {},
      display: host.hooks.display,
      focus: {
        current: () =>
          host.hooks.focusManager?.active()?.id
          ?? host.hooks.display?.currentFocus()
          ?? null,
        set: (target) => {
          if (host.hooks.focusManager) {
            host.hooks.focusManager.setFocus(target, 'plugin:set');
          } else {
            host.hooks.display?.focus(target);
          }
        },
        cycle: (scope, dir) => {
          if (host.hooks.focusManager) {
            return host.hooks.focusManager.cycle(
              (scope ?? 'dashboard') as Parameters<FocusManager['cycle']>[0],
              dir ?? 1,
              'plugin:cycle',
            );
          }
          return host.hooks.display?.cycleFocus(scope, dir) ?? null;
        },
      },
      keymap: {
        register: (binding) => host.hooks.display?.registerKey(binding) ?? { dispose: () => {} },
      },
      events: host.hooks.displayEvents ? {
        subscribe: (type, listener) => host.hooks.displayEvents!.subscribe(type, listener),
      } : undefined,
      theme: host.hooks.theme ? {
        current: () => host.hooks.theme!(),
      } : undefined,
      execution: host.hooks.execution,
      capabilities: undefined,
      tasks: undefined,
      modals: undefined,
      panes: host.buildPanesContext(),
      setState: () => {},
      log: (line) => host.hooks.log(line),
      hudSet: (k, v, p) => host.hooks.hudSet(k, v, p),
      requestRender: (pane) => host.hooks.requestRender(pane),
      focusPane: (pane) => host.hooks.focusPane(pane),
      getWidget: (id) => host.widgetHost?.get(id) ?? null,
      setLayout: () => {},
    };
  }

  /** Resolve + dispatch a slash command by name. Returns true if handled. */
  async dispatchSlash(name: string, args: string[]): Promise<boolean> {
    return this.dispatchCommand(name, args, { surface: 'slash' });
  }

  /** Resolve + dispatch a plugin command by id or alias. Returns true
   *  if a registered handler ran. */
  async dispatchCommand(
    name: string,
    args: string[],
    opts: { surface?: 'slash' | 'keybinding' | 'command' } = {},
  ): Promise<boolean> {
    const command = this.commands.get(name);
    if (!command?.handler) {
      debug.log('plugin.command.miss', `no handler for ${name}`, {
        args,
        plugin: this.activeEntry?.name ?? null,
        surface: opts.surface ?? 'command',
      });
      return false;
    }
    const closed = this.closedStudio(command.pluginId ? this.available.get(command.pluginId)?.manifest.studio : undefined, command.id);
    if (closed) throw new Error(closed);
    const started = Date.now();
    debug.log('plugin.command', name, {
      args,
      plugin: this.activeEntry?.name ?? null,
      surface: opts.surface ?? 'command',
    });
    try {
      await this.commands.dispatch(name, args);
    } catch (err: any) {
      debug.log('plugin.command.error', `${name} threw`, {
        message: err?.message || String(err),
        durationMs: Date.now() - started,
      }, { level: 'error' });
      throw err;
    }
    debug.log('plugin.command.done', name, { durationMs: Date.now() - started });
    return true;
  }

  /** Build a PluginLayoutCtx for buildLayout. Spawns through the tracked
   *  helper so we know which widgets belong to this plugin. */
  private buildLayoutCtx<S>(active = this.activeEntry): PluginLayoutCtx<S> {
    const host = this;
    const pluginCtx = this.buildContext(active);
    return {
      plugin: pluginCtx,
      get state() { return (active?.state ?? {}) as S; },
      spawnWidget(opts) {
        if (!host.widgetHost) throw new Error('no widget host attached');
        const inst = host.widgetHost.spawn(opts);
        active?.ownedWidgets.push(inst.id);
        getGlobalElementRegistry().register('widget', inst.id, { kind: 'widget', id: inst.id });
        publishElementEvent('widget', inst.id, 'create');
        return inst;
      },
      setState(patch) { pluginCtx.setState(patch as Record<string, unknown>); },
    };
  }

  private buildContext(active = this.activeEntry): PluginContext {
    const host = this;
    return {
      solarDecide: active?.name === 'upstage-solar-decide' ? async (input, limits) => {
        const { createSolarDecideUserAction } = await import('../../graph-runner/capability-providers/upstage-solar-decide.js');
        return createSolarDecideUserAction({ wire: host.solarDecideWire })(input, limits);
      } : undefined,
      get pluginName() { return active?.name ?? ''; },
      get state() { return active?.state ?? {}; },
      get display() { return host.hooks.display; },
      focus: {
        // F-3b — prefer primitive `focusManager` when wired; fall back
        // to the display handle wrappers for hosts that haven't wired
        // the primitive yet. Mirrors buildHostContext above.
        current: () =>
          host.hooks.focusManager?.active()?.id
          ?? host.hooks.display?.currentFocus()
          ?? null,
        set: (target) => {
          if (host.hooks.focusManager) {
            host.hooks.focusManager.setFocus(target, 'plugin:set');
          } else {
            host.hooks.display?.focus(target);
          }
        },
        cycle: (scope, dir) => {
          if (host.hooks.focusManager) {
            return host.hooks.focusManager.cycle(
              (scope ?? 'dashboard') as Parameters<FocusManager['cycle']>[0],
              dir ?? 1,
              'plugin:cycle',
            );
          }
          return host.hooks.display?.cycleFocus(scope, dir) ?? null;
        },
      },
      keymap: {
        register: (binding) => {
          const disposable = host.hooks.display?.registerKey(binding) ?? { dispose: () => {} };
          active?.ownedDisplayDisposables.push(disposable);
          return disposable;
        },
      },
      events: host.hooks.displayEvents ? {
        subscribe: (type, listener) => {
          const disposable = host.hooks.displayEvents!.subscribe(type, listener);
          active?.ownedDisplayDisposables.push(disposable);
          return disposable;
        },
      } : undefined,
      theme: host.hooks.theme ? {
        current: () => host.hooks.theme!(),
      } : undefined,
      execution: host.buildExecutionContext(active),
      capabilities: host.buildCapabilitiesContext(active),
      tasks: host.buildTasksContext(active),
      prompts: host.buildPromptsContext(active),
      modals: host.buildModalsContext(active),
      panes: host.buildPanesContext(),
      setState(patch) {
        if (!active) return;
        active.state = { ...(active.state as object), ...patch };
        host.hooks.requestRender();
      },
      log: (line) => host.hooks.log(line),
      hudSet: (k, v, p) => host.hooks.hudSet(k, v, p),
      requestRender: (pane) => host.hooks.requestRender(pane),
      focusPane: (pane) => host.hooks.focusPane(pane),
      getWidget: (id) => host.widgetHost?.get(id) ?? null,
      setLayout: (layout) => {
        if (!active) return;
        active.layout = layout;
        host.hooks.requestRender();
      },
      spawnWidget: (opts) => {
        if (!host.widgetHost) throw new Error('no widget host attached');
        const inst = host.widgetHost.spawn(opts);
        active?.ownedWidgets.push(inst.id);
        getGlobalElementRegistry().register('widget', inst.id, { kind: 'widget', id: inst.id });
        publishElementEvent('widget', inst.id, 'create');
        return inst;
      },
      // PC-INTRO (Bundle 3) — undefined when no widget-host is wired
      // so older host shells keep working untouched. Returns the live
      // registry snapshot, including builtins, user-installed, and
      // plugin-contributed (ElanousPlugin.widgets) types.
      ...(host.widgetHost ? {
        listWidgetTypes: () => host.widgetHost!.listTypes(),
      } : {}),
      // Bundle 8W (2026-04-20) — expose the widget-host's recorder-relevant
      // slice so plugins can drive `createWidgetRecorder` without direct
      // dashboard coupling. Structural subtype of WidgetRecorderHost;
      // undefined when no widget-host is attached (plugin handles
      // fallback).
      ...(host.widgetHost ? {
        widgetRecorderHost: {
          onInstanceStateChange: (cb) => host.widgetHost!.onInstanceStateChange(cb),
          snapshotHashFor: (id) => host.widgetHost!.snapshotHashFor(id),
          get: (id) => host.widgetHost!.get(id),
        },
      } : {}),
      // PX-2 P4: plugin-scoped persistent + session state. Built
      // lazily per-call so a host without statePersistence wired
      // returns undefined (older plugins keep working). The active
      // entry caches the api so repeated property reads return the
      // same object reference.
      get persistentState() {
        return host.buildPersistentStateContext(active);
      },
    };
  }

  private buildPanesContext(): PluginContext['panes'] {
    if (!this.hooks.panes) return undefined;
    return {
      state: () => this.hooks.panes!.state(),
      visible: () => this.hooks.panes!.state().panes.filter(pane => pane.visible).map(pane => pane.pane),
      close: (pane) => this.hooks.panes!.close(pane),
      open: (pane) => this.hooks.panes!.open(pane),
      openModal: (pane) => this.hooks.panes!.openModal(pane),
      setOmitOrder: this.hooks.panes.setOmitOrder
        ? (panes) => this.hooks.panes!.setOmitOrder!(panes)
        : undefined,
    };
  }

  private buildExecutionContext(active = this.activeEntry): PluginContext['execution'] {
    if (!this.hooks.execution) return undefined;
    return {
      spawn: (spec) => {
        if (!active) throw new Error('no active plugin for execution spawn');
        assertCapability(this.capabilityPolicy.canSpawnProcess(this.capabilityContext(active), spec));
        return this.hooks.execution!.spawn(spec);
      },
    };
  }

  private buildCapabilitiesContext(active = this.activeEntry): PluginContext['capabilities'] {
    if (!active) return undefined;
    const host = this;
    return {
      canReadFile(path) {
        return host.capabilityPolicy.canReadFile(host.capabilityContext(active), path).ok;
      },
      canWriteFile(path) {
        return host.capabilityPolicy.canWriteFile(host.capabilityContext(active), path).ok;
      },
      canNetwork(url) {
        return host.capabilityPolicy.canNetwork(host.capabilityContext(active), url).ok;
      },
      canClipboard(mode) {
        return host.capabilityPolicy.canClipboard(host.capabilityContext(active), mode).ok;
      },
      readTextFile(path) {
        assertCapability(host.capabilityPolicy.canReadFile(host.capabilityContext(active), path));
        return readFileSync(path, 'utf-8');
      },
      writeTextFile(path, content) {
        assertCapability(host.capabilityPolicy.canWriteFile(host.capabilityContext(active), path));
        writeFileSync(path, content, 'utf-8');
      },
      async fetch(input, init) {
        const url = input instanceof URL ? input.toString() : input;
        assertCapability(host.capabilityPolicy.canNetwork(host.capabilityContext(active), url));
        return fetch(input, init);
      },
      clipboard: {
        async readText() {
          assertCapability(host.capabilityPolicy.canClipboard(host.capabilityContext(active), 'read'));
          return readClipboardText();
        },
        async writeText(text) {
          assertCapability(host.capabilityPolicy.canClipboard(host.capabilityContext(active), 'write'));
          return writeClipboard(text);
        },
      },
    };
  }

  private capabilityContext(active: ActivePlugin) {
    const entry = this.resolveEntry(active.name);
    const source = entry?.source ?? 'user';
    const trust = this.trustStore.list();
    const userRecord = trust.find(record => record.pluginId === active.name && record.scope === 'user');
    const workspaceRecord = trust.find(record => record.pluginId === active.name && record.scope === 'workspace');
    return {
      pluginId: active.name,
      source,
      capabilities: entry?.manifest.capabilities ?? [],
      ...(userRecord ? { userTrusted: userRecord.trusted } : {}),
      ...(workspaceRecord ? { workspaceTrusted: workspaceRecord.trusted } : {}),
    };
  }

  private buildTasksContext(active = this.activeEntry): PluginContext['tasks'] {
    if (!active) return undefined;
    return {
      list: () => this.tasks.list(active.name),
      run: (id, opts) => this.tasks.run(id, opts, active.name),
    };
  }

  private buildModalsContext(active = this.activeEntry): PluginContext['modals'] {
    if (!active || !this.widgetHost) return undefined;
    return {
      open: (id, opts = {}) => {
        const entry = this.resolveEntry(active.name);
        const spec = entry?.manifest.contributes.modals?.find(m => m.id === id);
        if (!spec) throw new Error(`plugin modal not found: ${id}`);
        const widget = this.widgetHost!.spawn({
          type: spec.widget,
          id: `${active.name}:${spec.id}`,
          character: opts.character ?? spec.title ?? spec.id,
          config: { ...(spec.config ?? {}), ...(opts.config ?? {}) },
        });
        active.ownedWidgets.push(widget.id);
        getGlobalElementRegistry().register('widget', widget.id, { kind: 'widget', id: widget.id });
        publishElementEvent('widget', widget.id, 'create');
        const modal = {
          id: spec.id,
          widgetInstanceId: widget.id,
          position: spec.position ?? ('center' as const),
          ...(spec.size ? { size: spec.size } : {}),
        };
        active.layout = openModal(active.layout ?? emptyLayout(), modal);
        this.hooks.requestRender();
        return modal;
      },
      close: (id) => {
        const current = active.layout;
        if (!current || current.modals.length === 0) return false;
        const targetId = id ?? current.modals[0]!.id;
        const modal = current.modals.find(m => m.id === targetId);
        if (!modal) return false;
        this.widgetHost!.dispose(modal.widgetInstanceId);
        active.layout = closeModal(current, targetId);
        this.hooks.requestRender();
        return true;
      },
    };
  }

  private buildPromptsContext(active = this.activeEntry): PluginContext['prompts'] {
    if (!active) return undefined;
    const pluginId = active.name;
    const store = getPromptBankStore();
    return {
      register: (input) => {
        const localId = input.id ?? `runtime_${Date.now()}`;
        const id = pluginPromptFragmentId(pluginId, localId);
        const fragmentInput = {
          ...input,
          id,
          scope: input.scope ?? 'plugin',
          owner: `plugin:${pluginId}`,
          triggers: { ...(input.triggers ?? {}), pluginActive: pluginId },
          metadata: {
            ...(input.metadata ?? {}),
            pluginId,
            runtime: true,
            contributionId: localId,
          },
        };
        const fragment = store.get(id)
          ? store.update(id, fragmentInput)
          : store.create(fragmentInput);
        if (!active.promptFragmentIds.includes(id)) active.promptFragmentIds.push(id);
        return fragment;
      },
      search: (query) => store.search({
        ...query,
        owner: query.owner ?? `plugin:${pluginId}`,
      }),
      injectOnce: (options = {}) => buildPromptInjection({
        store,
        state: {
          activePlugins: [pluginId],
          ...(options.state ?? {}),
          intents: options.intents ?? options.state?.intents ?? [],
        },
        options: {
          budgetTokens: options.budgetTokens,
          limit: options.limit,
          includeHeaders: options.includeHeaders,
          record: options.record ?? false,
          activePlugin: pluginId,
          metadata: { pluginId, source: 'plugin.ctx.prompts.injectOnce' },
        },
      }),
      describeForLLM: () => {
        const fragments = store.search({ owner: `plugin:${pluginId}`, enabled: true, limit: 20 });
        if (fragments.length === 0) return `Plugin ${pluginId} has no active Prompt Bank fragments.`;
        return [
          `Plugin ${pluginId} Prompt Bank fragments:`,
          ...fragments.map(fragment => `- ${fragment.id}: slot=${fragment.targetSlot}, kind=${fragment.kind}, tags=${fragment.tags.join(',') || '-'}`),
        ].join('\n');
      },
    };
  }

  private async loadManifestWidgets(entry: PluginEntry): Promise<string[]> {
    const widgets = entry.manifest.contributes.widgets ?? [];
    if (widgets.length === 0) return [];
    if (!this.widgetHost) throw new Error(`plugin "${entry.manifest.id}" contributes widgets but host has no widget registry`);
    const loaded: string[] = [];
    try {
      for (const widget of widgets) {
        if (!widget.entry) continue;
        const def = await this.widgetHost.registerFromFile(join(entry.path, widget.entry), 'plugin', entry.path);
        loaded.push(def.type);
      }
      return loaded;
    } catch (err) {
      for (const type of loaded) this.widgetHost.unregisterType(type);
      throw err;
    }
  }

  private loadManifestDashboardContributions(entry: PluginEntry, active = this.activeEntry): void {
    if (!active) return;
    const paneSpecs = entry.manifest.contributes.panes ?? [];
    if (paneSpecs.length > 0 && !this.widgetHost) {
      throw new Error(`plugin "${entry.manifest.id}" contributes dashboard panes but host has no widget registry`);
    }
    const paneByLocalId = new Map<string, PaneFocus>();
    for (const spec of paneSpecs) {
      const paneId = pluginPaneId(entry.manifest.id, spec.id);
      paneByLocalId.set(spec.id, paneId);
      paneByLocalId.set(paneId, paneId);
      const widget = this.widgetHost!.spawn({
        type: spec.widget,
        id: `plugin-pane:${paneId}`,
        character: spec.title ?? spec.id,
        config: spec.config ?? {},
      });
      active.ownedWidgets.push(widget.id);
      getGlobalElementRegistry().register('widget', widget.id, { kind: 'widget', id: widget.id });
      active.dashboardPanes.push({
        pluginId: entry.manifest.id,
        paneId,
        widgetInstanceId: widget.id,
        widgetType: spec.widget,
        title: spec.title ?? spec.id,
        canFocus: spec.canFocus !== false,
      });
    }
    active.dashboardViews = (entry.manifest.contributes.views ?? [])
      .map(view => namespacePluginView(entry.manifest.id, view, paneByLocalId));
    active.themeContributions = (entry.manifest.contributes.themes ?? []).map(theme => ({
      pluginId: entry.manifest.id,
      id: pluginThemeId(entry.manifest.id, theme.id),
      localId: theme.id,
      label: theme.label ?? theme.id,
      path: resolve(entry.path, theme.path),
    }));
  }

  private loadManifestPromptContributions(entry: PluginEntry, active = this.activeEntry): void {
    if (!active) return;
    const prompts = entry.manifest.contributes.prompts ?? [];
    if (prompts.length === 0) return;
    const store = getPromptBankStore();
    for (const prompt of prompts) {
      try {
        const content = readPromptContributionContent(entry, prompt);
        const id = pluginPromptFragmentId(entry.manifest.id, prompt.id);
        const input = {
          id,
          name: prompt.name ?? prompt.id,
          scope: prompt.scope ?? 'plugin',
          owner: `plugin:${entry.manifest.id}`,
          kind: prompt.kind ?? 'instruction',
          targetSlot: prompt.targetSlot ?? 'context',
          content,
          priority: prompt.priority ?? 100,
          enabled: prompt.enabled ?? true,
          description: prompt.description,
          tags: prompt.tags ?? [],
          triggers: { ...(prompt.triggers ?? {}), pluginActive: entry.manifest.id },
          constraints: prompt.constraints ?? {},
          metadata: {
            ...(prompt.metadata ?? {}),
            pluginId: entry.manifest.id,
            contributionId: prompt.id,
            ...(prompt.path ? { path: prompt.path } : {}),
          },
        };
        if (store.get(id)) store.update(id, input);
        else store.create(input);
        active.promptFragmentIds.push(id);
      } catch (err: any) {
        this.hooks.log(`⚠ plugin "${entry.manifest.id}" prompt "${prompt.id}" skipped: ${err?.message || err}`);
      }
    }
  }

  private async resolveAITools(entry: PluginEntry, runtimeTools: LLMToolDef[]): Promise<LLMToolDef[]> {
    const manifestByName = new Map((entry.manifest.contributes.aiTools ?? []).map(tool => [tool.name, tool]));
    const resolved = runtimeTools.map(tool => {
      const manifest = manifestByName.get(tool.name);
      if (!manifest) return tool;
      return {
        ...tool,
        description: withCapabilityDiscoveryDescription(manifest.description || tool.description, entry.manifest),
        parameters: manifest.parameters ?? (manifest.schema ? this.loadAIToolSchema(entry, manifest.schema) : tool.parameters),
        ...(manifest.route ? { pluginId: entry.manifest.id, route: manifest.route } : {}),
      };
    });
    const runtimeNames = new Set(runtimeTools.map(tool => tool.name));
    for (const manifest of entry.manifest.contributes.aiTools ?? []) {
      if (runtimeNames.has(manifest.name) || !manifest.handler) continue;
      resolved.push({
        name: manifest.name,
        description: withCapabilityDiscoveryDescription(manifest.description, entry.manifest),
        parameters: manifest.parameters ?? (manifest.schema ? this.loadAIToolSchema(entry, manifest.schema) : { type: 'object', properties: {} }),
        handler: await this.loadAIToolHandler(entry, manifest.handler, manifest.name),
        ...(manifest.route ? { pluginId: entry.manifest.id, route: manifest.route } : {}),
      });
    }
    return resolved;
  }

  private loadAIToolSchema(entry: PluginEntry, schemaPath: string): Record<string, unknown> {
    const path = join(entry.path, schemaPath);
    let parsed: unknown;
    try {
      parsed = JSON.parse(readFileSync(path, 'utf8'));
    } catch (err: any) {
      throw new Error(`plugin "${entry.manifest.id}" failed to load AI tool schema ${schemaPath}: ${err?.message || err}`);
    }
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      throw new Error(`plugin "${entry.manifest.id}" AI tool schema ${schemaPath} must be a JSON object`);
    }
    return parsed as Record<string, unknown>;
  }

  private async loadAIToolHandler(
    entry: PluginEntry,
    handlerPath: string,
    toolName: string,
  ): Promise<LLMToolDef['handler']> {
    const path = join(entry.path, handlerPath);
    const mod = await import(`${path}?t=${Date.now()}`);
    const candidate = mod.default ?? mod.handler ?? mod.tool;
    if (typeof candidate === 'function') return candidate;
    if (candidate?.handler && typeof candidate.handler === 'function') return candidate.handler;
    throw new Error(`plugin "${entry.manifest.id}" AI tool "${toolName}" handler has no function export`);
  }

  private resolveEntry(name: string): PluginEntry | undefined {
    return this.available.get(name)
      ?? [...this.available.values()].find(entry => entry.plugin.name === name || entry.manifest.name === name);
  }
}

function commandToSlashMetadata(command: RegisteredCommand, dispatch: (args: string[]) => Promise<boolean>): SlashCommand {
  return {
    name: command.id,
    aliases: command.aliases,
    description: command.description,
    hidden: command.hidden,
    handler: async (args) => {
      await dispatch(args);
    },
  };
}

function pluginPaneId(pluginId: string, paneId: string): PaneFocus {
  if (paneId.startsWith('plugin:')) return paneId as PaneFocus;
  return `plugin:${pluginId}.${paneId}` as PaneFocus;
}

function pluginThemeId(pluginId: string, localId: string): string {
  if (localId.startsWith('plugin:')) return localId;
  return `plugin:${pluginId}.${localId}`;
}

function pluginPromptFragmentId(pluginId: string, localId: string): string {
  if (localId.startsWith('plugin:')) return localId;
  return `plugin:${pluginId}.${localId}`;
}

function readPromptContributionContent(entry: PluginEntry, contribution: PluginPromptContribution): string {
  if (contribution.content !== undefined) return contribution.content;
  if (!contribution.path) throw new Error('path or content is required');
  return readFileSync(join(entry.path, contribution.path), 'utf8');
}

function namespacePluginView(
  pluginId: string,
  view: PluginViewContribution,
  paneByLocalId: Map<string, PaneFocus>,
): PluginViewContribution {
  const mapPane = (value: unknown): unknown => {
    if (typeof value !== 'string') return value;
    return paneByLocalId.get(value) ?? value;
  };
  const out: Record<string, unknown> = {
    ...view,
    id: view.id.startsWith('plugin:') ? view.id : `plugin:${pluginId}.${view.id}`,
  };
  if (typeof out.primary === 'string') out.primary = mapPane(out.primary);
  if (Array.isArray(out.omitOrder)) out.omitOrder = out.omitOrder.map(mapPane);
  if (Array.isArray(out.rows)) {
    out.rows = out.rows.map(row => {
      if (!row || typeof row !== 'object' || Array.isArray(row)) return row;
      const raw = row as Record<string, unknown>;
      if (!Array.isArray(raw.panes)) return row;
      return {
        ...raw,
        panes: raw.panes.map(pane => {
          if (typeof pane === 'string') return mapPane(pane);
          if (!pane || typeof pane !== 'object' || Array.isArray(pane)) return pane;
          const rawPane = pane as Record<string, unknown>;
          return { ...rawPane, pane: mapPane(rawPane.pane) };
        }),
      };
    });
  }
  return out as PluginViewContribution;
}

const ISOLATED_PLUGIN_MARKER = '__ELANOUS_PLUGIN_INIT__:';
const TRIAL_PIPE_GRACE_MS = 500; // not-policy: only how long the last bytes of an already ended child may take to arrive
/** `graphs/policies/plugin-activation.yaml` → how long one plugin's trial start may take. */
function pluginTrialLimitMs(): number {
  try {
    const file = 'plugin-activation.yaml';
    const doc = parseYaml(withOpsValuesText(file, readFileSync(join(policiesDir(), file), 'utf8'))) as { trial_start_limit_s?: unknown } | null;
    const seconds = Number(doc?.trial_start_limit_s);
    if (Number.isFinite(seconds) && seconds > 0) return seconds * 1000;
  } catch { /* the fallback below */ }
  return 30_000; // not-policy: only when the policy file cannot be read; a start is never left without a limit
}
// The runner says its one line, waits until the line is written, and ends itself: a timer, a watcher or a connection that the
// plugin opened must not keep the trial alive after the answer.
const ISOLATED_ACTIVATION_RUNNER = `
const [entryFile, manifestId, bust] = process.argv.slice(1);
const marker = '${ISOLATED_PLUGIN_MARKER}';
const say = async (answer, code) => {
  await new Promise(done => process.stdout.write('\\n' + marker + JSON.stringify(answer) + '\\n', () => done()));
  process.exit(code);
};
try {
  const mod = await import(entryFile + '?t=' + bust);
  const loaded = mod?.default ?? mod?.plugin;
  if (!loaded || typeof loaded !== 'object' || !(loaded.name || manifestId)) {
    await say({ ok: false, stage: 'load', message: 'no default export' }, 1);
  }
  let state = {};
  if (typeof loaded.initialState === 'function') {
    try {
      const raw = await loaded.initialState();
      state = raw === undefined ? {} : raw;
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      await say({ ok: false, stage: 'initialState', message }, 1);
    }
  }
  const hasHostHooks = Boolean(
    typeof loaded.onActivate === 'function'
    || typeof loaded.onDeactivate === 'function'
    || typeof loaded.buildLayout === 'function'
    || typeof loaded.isBusy === 'function'
    || typeof loaded.onKey === 'function'
    || (Array.isArray(loaded.widgets) && loaded.widgets.length > 0)
    || (Array.isArray(loaded.channelAdapters) && loaded.channelAdapters.length > 0)
    || (Array.isArray(loaded.llmTools) && loaded.llmTools.length > 0)
    || (Array.isArray(loaded.slashCommands) && loaded.slashCommands.length > 0)
    || (loaded.panes && typeof loaded.panes === 'object' && Object.keys(loaded.panes).length > 0)
  );
  const metadata = {
    name: typeof loaded.name === 'string' ? loaded.name : manifestId,
    ...(typeof loaded.version === 'string' ? { version: loaded.version } : {}),
    ...(typeof loaded.description === 'string' ? { description: loaded.description } : {}),
    ...(Array.isArray(loaded.requiredWidgets) ? { requiredWidgets: loaded.requiredWidgets } : {}),
    ...(Array.isArray(loaded.keybindings) ? { keybindings: loaded.keybindings } : {}),
  };
  await say({ ok: true, state, hasHostHooks, metadata }, 0);
} catch (err) {
  const message = err instanceof Error ? err.message : String(err);
  await say({ ok: false, stage: 'load', message }, 1);
}
`;

function inspectPluginEntryMetadata(
  entry: string,
): { ok: true; metadata: Partial<ElanousPlugin> } | { ok: false; reason: string } {
  const source = readFileSync(entry, 'utf8');
  const ext = extname(entry).toLowerCase();
  const loader = ext === '.tsx' ? 'tsx' : ext === '.jsx' ? 'jsx' : (ext === '.js' || ext === '.mjs' || ext === '.cjs') ? 'js' : 'ts';
  const scanned = new Bun.Transpiler({ loader }).scan(source);
  const hasDefault = scanned.exports.includes('default');
  const hasNamedPlugin = scanned.exports.includes('plugin');
  const isNullDefault = hasDefault && /\bexport\s+default\s+(?:null|undefined)\s*(?:;|$)/m.test(source);
  const isNullNamed = !hasDefault && hasNamedPlugin && /\bexport\s+(?:const|let|var)\s+plugin\s*(?::[^=]+)?=\s*(?:null|undefined)\s*(?:;|$)/m.test(source);
  if ((!hasDefault && !hasNamedPlugin) || isNullDefault || isNullNamed) {
    return { ok: false, reason: 'no default export' };
  }
  // Only what is written directly in the exported plugin object. The first «name:» of the file is often a command's or a
  // tool's (three built-in plugins were listed under a command's name); a name the source builds is left to the folder's name.
  const own = ownStringProps(source);
  const metadata: Partial<ElanousPlugin> = {};
  if (own.name) metadata.name = own.name;
  if (own.version) metadata.version = own.version;
  if (own.description !== undefined) metadata.description = own.description;
  return { ok: true, metadata };
}

/** The plain string properties `name`, `version` and `description` at the first level of the exported plugin object
 *  (`export default {…}`, `export const plugin = {…}`, or `const x = {…}; export default x`). Read as text, never run. */
export function ownStringProps(source: string): { name?: string; version?: string; description?: string } {
  const opened = /\bexport\s+default\s*\{/.exec(source) ?? /\bexport\s+(?:const|let|var)\s+plugin\b[^={;]*=\s*\{/.exec(source)
    ?? (() => {
      const named = /\bexport\s+default\s+([A-Za-z_$][\w$]*)\s*;?\s*$/m.exec(source);
      return named ? new RegExp(`\\b(?:const|let|var)\\s+${named[1]!.replace(/\$/g, '\\$')}\\b[^={;]*=\\s*\\{`).exec(source) : null;
    })();
  if (!opened) return {};
  const found: Record<string, string> = {};
  let depth = 1, i = opened.index + opened[0].length;
  const skipString = (quote: string) => { i++; while (i < source.length && source[i] !== quote) i += source[i] === '\\' ? 2 : 1; i++; };
  while (i < source.length && depth > 0) {
    const ch = source[i]!;
    if (ch === '/' && source[i + 1] === '/') { const end = source.indexOf('\n', i); i = end < 0 ? source.length : end; continue; }
    if (ch === '/' && source[i + 1] === '*') { const end = source.indexOf('*/', i + 2); i = end < 0 ? source.length : end + 2; continue; }
    if (ch === "'" || ch === '"' || ch === '`') { skipString(ch); continue; }
    if (ch === '{' || ch === '[' || ch === '(') { depth++; i++; continue; }
    if (ch === '}' || ch === ']' || ch === ')') { depth--; i++; continue; }
    if (depth === 1 && (ch === 'n' || ch === 'v' || ch === 'd')) {
      const prop = /^(name|version|description)\s*:\s*(['"`])((?:\\.|(?!\2)[^\\\n])*)\2\s*(?=[,}\n])/.exec(source.slice(i, i + 2000)); // not-policy: longer than any name, version or one-line description
      const before = i === 0 ? '' : source[i - 1]!;
      if (prop && !/[\w$.]/.test(before) && !(prop[2] === '`' && prop[3]!.includes('${')) && !(prop[1]! in found)) {
        found[prop[1]!] = prop[3]!.replace(/\\(.)/g, '$1');
        i += prop[0].length; continue;
      }
    }
    i++;
  }
  return found;
}

function normalizePluginExport(plugin: Partial<ElanousPlugin>, manifest: PluginManifest): ElanousPlugin {
  return {
    name: plugin.name ?? manifest.name,
    version: plugin.version ?? manifest.version,
    description: plugin.description ?? manifest.description ?? '',
    initialState: plugin.initialState ?? (() => ({})),
    panes: plugin.panes ?? {},
    ...(plugin.slashCommands ? { slashCommands: plugin.slashCommands } : {}),
    ...(plugin.keybindings ? { keybindings: plugin.keybindings } : {}),
    ...(plugin.llmTools ? { llmTools: plugin.llmTools } : {}),
    ...(plugin.channelAdapters ? { channelAdapters: plugin.channelAdapters } : {}),
    ...(plugin.onActivate ? { onActivate: plugin.onActivate } : {}),
    ...(plugin.onDeactivate ? { onDeactivate: plugin.onDeactivate } : {}),
    ...(plugin.isBusy ? { isBusy: plugin.isBusy } : {}),
    ...(plugin.onKey ? { onKey: plugin.onKey } : {}),
    ...(plugin.requiredWidgets ? { requiredWidgets: plugin.requiredWidgets } : {}),
    ...(plugin.widgets ? { widgets: plugin.widgets } : {}),
    ...(plugin.buildLayout ? { buildLayout: plugin.buildLayout } : {}),
  };
}
