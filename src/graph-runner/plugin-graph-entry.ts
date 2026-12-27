import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { parse as parseYaml } from 'yaml';
import { elanousStateRoot } from '../autopilot/state-paths.js';
import { debug } from '../debug/log.js';
import type { HookConfig } from '../els/webhook-in.js';
import { effectiveInstanceRoot } from '../instance/resolve.js';
import { jsonResponse } from '../nexus/api/json-response.js';
import { listInstalledPlugins } from '../plugins/install/plugin-install.js';
import { graphContractValueMatches, type GraphContractSchema } from './capabilities.js';
import type { HookInGraphTriggerDanger } from './graph-events.js';
import { loadGraphPluginFromDir } from './graph-manifest-loader.js';
import { graphTick } from './graph-tick.js';
import { dispatchGraphTriggerRun } from '../loops/graph-trigger-dispatch.js';
import { getGraphTriggerDispatchBinding } from '../loops/graph-trigger-dispatch-lease.js';
import { registerGraphTriggerRun } from '../loops/registry.js';

const GRAPH_ID = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;
const HOOK_NAME = /^[A-Za-z0-9_-]{1,64}$/;
const HOOK_SECRET_REF = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;
// Source: the existing Nexus scrap request Idempotency-Key contract.
const API_REQUEST_KEY = /^[A-Za-z0-9][A-Za-z0-9._:-]{7,127}$/;
const validGraphId = (value: unknown): value is string =>
  typeof value === 'string' && GRAPH_ID.test(value) && !['.', '..'].includes(value);

function documentGraphId(graph: Record<string, unknown>): unknown {
  const head = graph.apiVersion === 'elanous.dev/graph/v2' && graph.graph && typeof graph.graph === 'object' && !Array.isArray(graph.graph)
    ? graph.graph as Record<string, unknown> : undefined;
  return head ? head.id : graph.graph_id;
}

/** Only installed graph plugins can acquire a daemon or API entry. */
export function installedGraphFiles(root = elanousStateRoot()): string[] {
  const files: string[] = [];
  for (const plugin of listInstalledPlugins(root)) {
    const manifest = join(plugin.path, 'plugin.json');
    if (!existsSync(manifest)) continue;
    try {
      const raw = JSON.parse(readFileSync(manifest, 'utf8')) as { extensions?: { 'ai.elanous'?: { graphManifests?: unknown } } };
      if (!raw.extensions?.['ai.elanous']?.graphManifests) continue;
      files.push(...Object.values(loadGraphPluginFromDir(plugin.path).graphs).map(graph => graph.file));
    } catch (error) {
      debug.log('graph.entry', 'plugin-invalid', { plugin: plugin.name, error: String(error) }, { level: 'warn' });
    }
  }
  return [...new Set(files)].sort();
}

function validSchema(value: unknown, depth = 0): value is GraphContractSchema {
  if (!value || typeof value !== 'object' || Array.isArray(value) || depth > 8) return false;
  const schema = value as Record<string, unknown>;
  if (Object.keys(schema).some(key => !['type', 'required', 'properties', 'items', 'enum'].includes(key)) ||
    typeof schema.type !== 'string' || !['object', 'array', 'string', 'number', 'integer', 'boolean', 'null'].includes(schema.type)) return false;
  if (schema.required !== undefined && (schema.type !== 'object' || !Array.isArray(schema.required) ||
    !schema.required.every(key => typeof key === 'string' && key.length > 0))) return false;
  if (schema.properties !== undefined && (schema.type !== 'object' || !schema.properties ||
    typeof schema.properties !== 'object' || Array.isArray(schema.properties) ||
    !Object.values(schema.properties).every(child => validSchema(child, depth + 1)))) return false;
  if (schema.items !== undefined && (schema.type !== 'array' || !validSchema(schema.items, depth + 1))) return false;
  return schema.enum === undefined || (Array.isArray(schema.enum) && schema.enum.length > 0);
}

/** API routes use a fixed path derived from graph_id and run inside the local instance. */
export function graphApiTrigger(document: unknown): { graphId: string; inputSchema: GraphContractSchema } | undefined {
  if (!document || typeof document !== 'object' || Array.isArray(document)) throw new Error('invalid graph YAML');
  const graph = document as Record<string, unknown>;
  const triggers = graph.triggers;
  if (triggers === undefined) return undefined;
  if (!triggers || typeof triggers !== 'object' || Array.isArray(triggers)) throw new Error('graph triggers must be an object');
  const api = (triggers as Record<string, unknown>).api;
  if (api === undefined) return undefined;
  const graphId = documentGraphId(graph);
  if (!validGraphId(graphId))
    throw new Error('graph API trigger requires a valid graph_id');
  if (!api || typeof api !== 'object' || Array.isArray(api)) throw new Error('graph triggers.api must be an object');
  const declaration = api as Record<string, unknown>;
  if (Object.keys(declaration).sort().join(',') !== 'auth,input_schema,run_scope' ||
    declaration.auth !== 'operator' || declaration.run_scope !== 'instance' ||
    !validSchema(declaration.input_schema) || declaration.input_schema.type !== 'object')
    throw new Error('graph triggers.api requires auth: operator, run_scope: instance and an object input_schema');
  return { graphId, inputSchema: declaration.input_schema };
}

export interface PluginGraphApiDeps {
  graphFiles?: readonly string[];
  stateRoot?: string;
  dispatch?: typeof dispatchGraphTriggerRun;
}

/** Called only after the NEXUS operator credential gate. */
export async function handlePluginGraphApiRun(request: Request, rawId: string, deps: PluginGraphApiDeps = {}): Promise<Response> {
  let graphId: string;
  try { graphId = decodeURIComponent(rawId); } catch { return jsonResponse({ error: 'bad_request' }, 400); }
  if (!validGraphId(graphId)) return jsonResponse({ error: 'bad_request' }, 400);
  const matches: Array<{ file: string; document: unknown }> = [];
  for (const file of deps.graphFiles ?? installedGraphFiles()) {
    let document: unknown;
    try { document = parseYaml(readFileSync(file, 'utf8')) as unknown; }
    catch (error) {
      debug.log('graph.entry', 'graph-unreadable', { file, error: String(error) }, { level: 'warn' });
      continue;
    }
    if (document && typeof document === 'object' && !Array.isArray(document) &&
      documentGraphId(document as Record<string, unknown>) === graphId) matches.push({ file, document });
  }
  if (matches.length === 0) return jsonResponse({ error: 'not-found' }, 404);
  if (matches.length !== 1) return jsonResponse({ error: 'ambiguous-graph-id' }, 409);
  let declaration: ReturnType<typeof graphApiTrigger>;
  try { declaration = graphApiTrigger(matches[0]!.document); }
  catch (error) { return jsonResponse({ error: 'invalid-graph-trigger', reason: String(error) }, 503); }
  if (!declaration) return jsonResponse({ error: 'not-found' }, 404);
  const rawBody = await request.text();
  const requestKey = request.headers.get('idempotency-key')?.trim() ?? '';
  if (!API_REQUEST_KEY.test(requestKey)) return jsonResponse({ error: 'idempotency-key-required' }, 400);
  const hash = (value: string): string => createHash('sha256').update(value).digest('hex');
  const triggerId = `api:${graphId}`;
  const dedupeKey = hash(requestKey);
  // The shared registry atomically pins one run ID per trigger/key. Include body bytes in that ID so
  // a retry with altered input cannot silently reuse the first request's run.
  const expectedRunId = `api-${hash(JSON.stringify([graphId, requestKey, hash(rawBody)]))}`;
  const stateRoot = deps.stateRoot ?? effectiveInstanceRoot();
  // A saved key owns its original body even when a later body is invalid JSON or violates the schema.
  // Compare before parsing so those retries cannot mask a 409 with a 400/422.
  try {
    const existing = getGraphTriggerDispatchBinding({ graphId, triggerId, dedupeKey }, { registryRoot: stateRoot });
    if (existing && existing.runId !== expectedRunId) {
      debug.log('graph.entry', 'api-idempotency-conflict', { graphId, triggerId });
      return jsonResponse({ error: 'idempotency-conflict' }, 409);
    }
  } catch (error) {
    debug.log('graph.entry', 'api-register-failed', { graphId, error: String(error) }, { level: 'warn' });
    return jsonResponse({ error: 'trigger-registration-failed' }, 503);
  }
  if (rawBody.length > 1_000_000) return jsonResponse({ error: 'body-too-large' }, 413);
  let input: unknown;
  try { input = JSON.parse(rawBody); } catch { return jsonResponse({ error: 'invalid-json' }, 400); }
  if (!graphContractValueMatches(declaration.inputSchema, input)) return jsonResponse({ error: 'input-schema-mismatch' }, 422);
  let runId: string;
  try {
    runId = registerGraphTriggerRun({ graphId, triggerId, dedupeKey }, {
      registryRoot: stateRoot, stateRoot, createRunId: () => expectedRunId,
    }).runId;
  } catch (error) {
    debug.log('graph.entry', 'api-register-failed', { graphId, error: String(error) }, { level: 'warn' });
    return jsonResponse({ error: 'trigger-registration-failed' }, 503);
  }
  if (runId !== expectedRunId) {
    debug.log('graph.entry', 'api-idempotency-conflict', { graphId, triggerId });
    return jsonResponse({ error: 'idempotency-conflict' }, 409);
  }
  void (deps.dispatch ?? dispatchGraphTriggerRun)({
    graphId, graphPath: matches[0]!.file, triggerId, dedupeKey, payload: input,
  }, { registryRoot: stateRoot, stateRoot, runRoot: stateRoot, graphRunOptions: { quiet: true } })
    .catch(error => debug.log('graph.entry', 'api-run-failed', { graphId, runId, error: String(error) }, { level: 'warn' }));
  return jsonResponse({ graphId, runId }, 202);
}

export interface PluginGraphHookInSpec {
  readonly graphId: string;
  readonly hook: string;
  readonly secretRef: string;
  readonly danger: HookInGraphTriggerDanger;
  readonly sources?: readonly string[];
}

const VALID_HOOK_DANGERS: readonly HookInGraphTriggerDanger[] = ['read', 'write', 'external-send'];

/**
 * TRIGGER-WEBHOOK-ONE-DOOR: parse a plugin graph YAML's HOOK-IN webhook declarations.
 * Accepts `triggers.hook_in` (or HOOK-IN-shaped `triggers.webhook` with `hook`, `secret_ref`, `danger`).
 * Fails closed on legacy workflow-runtime `webhook-router` declarations (`method`/`path`/`auth`).
 */
export function graphHookInTriggers(document: unknown): PluginGraphHookInSpec[] {
  if (!document || typeof document !== 'object' || Array.isArray(document)) throw new Error('invalid graph YAML');
  const graph = document as Record<string, unknown>;
  const triggers = graph.triggers;
  if (triggers === undefined) return [];
  if (!triggers || typeof triggers !== 'object' || Array.isArray(triggers)) throw new Error('graph triggers must be an object');
  const rawHookIn = (triggers as Record<string, unknown>).hook_in;
  const rawWebhook = (triggers as Record<string, unknown>).webhook;
  const combined: unknown[] = [];
  if (rawHookIn !== undefined) combined.push(...(Array.isArray(rawHookIn) ? rawHookIn : [rawHookIn]));
  if (rawWebhook !== undefined) combined.push(...(Array.isArray(rawWebhook) ? rawWebhook : [rawWebhook]));
  if (combined.length === 0) return [];
  const graphId = documentGraphId(graph);
  if (!validGraphId(graphId)) throw new Error('graph hook_in trigger requires a valid graph_id');
  const seen = new Set<string>();
  const specs: PluginGraphHookInSpec[] = [];
  for (const [index, entry] of combined.entries()) {
    const label = `graph triggers.hook_in[${index}]`;
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) throw new Error(`${label} must be an object`);
    const row = entry as Record<string, unknown>;
    if (row.path !== undefined || row.method !== undefined || row.auth !== undefined) {
      throw new Error(
        `${label}: webhook-router graph path retired (TRIGGER-WEBHOOK-ONE-DOOR); declare hook, secret_ref and danger for els HOOK-IN`,
      );
    }
    const hook = typeof row.hook === 'string' ? row.hook.trim() : '';
    if (!HOOK_NAME.test(hook)) throw new Error(`${label}.hook must match ${HOOK_NAME}`);
    const secretRef = typeof row.secret_ref === 'string' ? row.secret_ref.trim() : '';
    if (!secretRef || !HOOK_SECRET_REF.test(secretRef) || secretRef.includes('..')) {
      throw new Error(`${label}.secret_ref must be a single safe filename under els state dir`);
    }
    const danger = VALID_HOOK_DANGERS.find((d) => d === row.danger);
    if (!danger) throw new Error(`${label}.danger must be read, write or external-send`);
    let sources: readonly string[] | undefined;
    if (row.sources !== undefined) {
      if (!Array.isArray(row.sources) || !row.sources.every((s) => typeof s === 'string' && s.trim().length > 0)) {
        throw new Error(`${label}.sources must be an array of non-empty strings`);
      }
      sources = row.sources.map((s) => s.trim());
    }
    if (seen.has(hook)) throw new Error(`graph triggers.hook_in duplicate hook name: ${hook}`);
    seen.add(hook);
    specs.push({ graphId, hook, secretRef, danger, ...(sources !== undefined ? { sources } : {}) });
  }
  return specs;
}

/**
 * TRIGGER-WEBHOOK-ONE-DOOR: resolve installed plugin graph webhook declarations into els HOOK-IN configs.
 * Collisions across two plugin graphs fail closed (neither graph receives the collided hook name).
 */
export function installedPluginGraphHooks(graphFiles: readonly string[] = installedGraphFiles()): Map<string, HookConfig> {
  const hooks = new Map<string, HookConfig>();
  const collided = new Set<string>();
  for (const file of graphFiles) {
    let document: unknown;
    try {
      document = parseYaml(readFileSync(file, 'utf8')) as unknown;
    } catch (error) {
      debug.log('graph.entry', 'graph-unreadable', { file, error: String(error) }, { level: 'warn' });
      continue;
    }
    let specs: PluginGraphHookInSpec[];
    try {
      specs = graphHookInTriggers(document);
    } catch (error) {
      debug.log('graph.entry', 'graph-hook-in-invalid', { file, error: String(error) }, { level: 'warn' });
      continue;
    }
    for (const spec of specs) {
      if (collided.has(spec.hook)) continue;
      if (hooks.has(spec.hook)) {
        hooks.delete(spec.hook);
        collided.add(spec.hook);
        debug.log('graph.entry', 'hook-in-name-collision', { hook: spec.hook }, { level: 'warn' });
        continue;
      }
      hooks.set(spec.hook, {
        secretRef: spec.secretRef,
        graph: file,
        danger: spec.danger,
        ...(spec.sources !== undefined ? { sources: spec.sources } : {}),
      });
    }
  }
  return hooks;
}

/** Build a `resolvePluginHook` callback for els HOOK-IN (`HookDeps` / `HttpV1Deps`). */
export function createPluginGraphHookResolver(
  graphFiles?: readonly string[],
): (name: string) => HookConfig | undefined {
  return (name: string): HookConfig | undefined => {
    const resolved = installedPluginGraphHooks(graphFiles);
    return resolved.get(name);
  };
}

/**
 * Retired (TRIGGER-WEBHOOK-ONE-DOOR): workflow-runtime webhook-router no longer dispatches plugin graphs.
 * Plugin graph webhooks route exclusively through els HOOK-IN (`POST /els/v1/hook/<name>` -> `hook.in`).
 */
export async function handlePluginGraphWebhook(
  _file: string,
  _request: { method: string; path: string; body: string; deliveryId?: string },
  _tick: typeof graphTick = graphTick,
  _deps: { stateRoot?: string; dispatch?: typeof dispatchGraphTriggerRun } = {},
): Promise<{ ok: boolean; runId?: string; error?: string }> {
  return {
    ok: false,
    error: 'webhook-router graph path retired (TRIGGER-WEBHOOK-ONE-DOOR): route plugin graph webhooks through els HOOK-IN (POST /els/v1/hook/<name>)',
  };
}
