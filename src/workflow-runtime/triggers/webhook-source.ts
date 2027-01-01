// Scheduler retirement R2 — concrete TriggerSource for webhooks.
//
// Wraps `buildWebhookRouter` behind the generic `TriggerSource`
// interface. The daemon hosts the router on `/v1/workflows/webhooks/*`
// of the NEXUS HTTP server (see `src/nexus/api/http-server.ts`); this
// module adapts workflow subscriptions → router + collision reporting.
// Graph webhook declarations are registered in the same router as workflow webhook
// declarations. Their callback is supplied by the runtime daemon and advances the
// graph through graphTick, preserving one shipped HTTP entry point.

import { readFileSync } from 'node:fs';
import { parse as parseYaml } from 'yaml';
import { debug } from '../../debug/log.js';
import { isWebhookTriggerNode } from '../schema.js';
import type { WebhookTriggerNode, WorkflowEntry } from '../types.js';
import { findWebhookCollisions } from './registry.js';
import { graphWebhookEntries, type WebhookEntry } from './registry.js';
import {
  buildWebhookRouter,
  type WebhookRouter,
  type WebhookRouterRequest,
  type WebhookRouterResponse,
} from './webhook-router.js';
import type { TriggerEmit, TriggerEmitResult, TriggerSource, TriggerSubscription } from './source.js';

interface Binding {
  entry: WorkflowEntry;
  node: WebhookTriggerNode;
  webhookEntry: WebhookEntry;
  onEmit: TriggerEmit;
}

export type GraphWebhookFire = (request: { method: string; path: string; body: string; deliveryId?: string }) => Promise<TriggerEmitResult>;

export interface WebhookSource extends TriggerSource {
  readonly kind: 'webhook';
  /** Registers a graph's webhooks. Who may come in is the caller's to keep: the Nexus route asks for the owner's key
   *  before it dispatches here. A caller with no gate of its own (`graph tick --webhook`) passes `authRequired`: a file with
   *  any webhook without auth then throws and registers nothing. */
  subscribeGraph(file: string, onFire: GraphWebhookFire, opts?: { authRequired?: boolean }): void;
  /** Route an inbound HTTP request through the registry. Returns a
   *  404 / 401 / 202 / 500 response per spec. Returns null when called
   *  before `start()` (caller should 503). */
  dispatch(req: WebhookRouterRequest): Promise<WebhookRouterResponse | null>;
  /** Detected route collisions ((method, path) registered more than
   *  once). Populated after `start()`. Empty array if none. */
  collisions(): Array<{ method: string; path: string }>;
  /** Always false (TRIGGER-WEBHOOK-ONE-DOOR): a graph webhook's own auth never replaces the owner's key at the Nexus route. */
  isSelfVerifiedGraphRoute(method: string, path: string): boolean;
  subscriptions(): TriggerSubscription[];
}

export interface WebhookSourceOpts {
  /** Secret lookup for `hmac` routes. Default = the NEXUS secret store. */
  resolveSecret?: (ref: string) => string | undefined | Promise<string | undefined>;
}

async function secretStoreLookup(ref: string): Promise<string | undefined> {
  const { getSecretAsync } = await import('../../nexus/config/secrets/index.js');
  return await getSecretAsync(ref);
}

export function createWebhookSource(sourceOpts: WebhookSourceOpts = {}): WebhookSource {
  const bindings: Binding[] = [];
  let router: WebhookRouter | null = null;
  let collisionList: Array<{ method: string; path: string }> = [];

  return {
    kind: 'webhook',
    subscribeGraph(file, onFire, opts) {
      const entries = graphWebhookEntries(parseYaml(readFileSync(file, 'utf8')) as unknown);
      // Judged on the very entries registered below: a second reading of the file could see other ones.
      const open = opts?.authRequired ? entries.filter(entry => !entry.trigger.auth) : [];
      if (open.length) throw new Error(`triggers.webhook without auth is refused (TRIGGER-WEBHOOK-ONE-DOOR): ${open.map(entry => `${entry.trigger.method} ${entry.trigger.path}`).join(', ')}. Add auth (bearer, basic or hmac), or use els HOOK-IN (POST /els/v1/hook/<name>)`);
      for (const entry of entries) {
        const workflowEntry = { workflowName: entry.workflowName, nodeId: entry.nodeId, trigger: entry.trigger };
        const binding: Binding = {
          entry: { source: { source: 'builtin', path: file }, definition: { name: entry.workflowName, nodes: [] } } as unknown as WorkflowEntry,
          node: { id: entry.nodeId, webhookTrigger: entry.trigger } as unknown as WebhookTriggerNode,
          webhookEntry: workflowEntry,
          onEmit: async (_name, _node, payload) => onFire({
            method: String((payload as { method?: unknown }).method ?? entry.trigger.method),
            path: String((payload as { path?: unknown }).path ?? entry.trigger.path),
            body: String((payload as { body?: unknown }).body ?? ''),
            deliveryId: typeof (payload as { headers?: Record<string, string> }).headers?.['x-delivery-id'] === 'string'
              ? (payload as { headers: Record<string, string> }).headers['x-delivery-id'] : undefined,
          }),
        };
        if (!bindings.some(b => b.webhookEntry.workflowName === entry.workflowName && b.webhookEntry.nodeId === entry.nodeId)) bindings.push(binding);
        if (router !== null) router.register(entry);
      }
    },
    subscribe(entry, onEmit) {
      // 2026-05-12 — post-start subscribe now wires into the router
      // via `router.register`, so a workflow YAML dropped after
      // daemon boot can serve `/v1/workflows/webhooks/...` requests
      // without a restart.
      for (const node of entry.definition.nodes ?? []) {
        if (!isWebhookTriggerNode(node)) continue;
        const webhookEntry: WebhookEntry = {
          workflowName: entry.definition.name,
          nodeId: node.id,
          trigger: node.webhookTrigger,
        };
        if (bindings.some(b => b.webhookEntry.workflowName === webhookEntry.workflowName
          && b.webhookEntry.nodeId === webhookEntry.nodeId)) {
          continue;
        }
        bindings.push({ entry, node, webhookEntry, onEmit });
        if (router !== null) router.register(webhookEntry);
      }
    },
    async start() {
      if (router !== null) return;
      const collisions = findWebhookCollisions({
        schedules: [],
        webhooks: bindings.map(b => b.webhookEntry),
      });
      collisionList = collisions.map(c => ({ method: c.method, path: c.path }));
      router = buildWebhookRouter({
        registry: bindings.map(b => b.webhookEntry),
        resolveSecret: sourceOpts.resolveSecret ?? secretStoreLookup,
        onAuthRejected: (webhookEntry, res) => debug.log('workflow.webhook', 'auth-rejected', {
          method: webhookEntry.trigger.method,
          path: webhookEntry.trigger.path,
          status: res.status,
          authType: webhookEntry.trigger.auth?.type,
        }),
        runWorkflow: async (webhookEntry, body, _headers) => {
          const binding = bindings.find(b =>
            b.webhookEntry.workflowName === webhookEntry.workflowName
            && b.webhookEntry.nodeId === webhookEntry.nodeId);
          if (!binding) return { ok: false, error: 'no binding for entry' };
          const result = await binding.onEmit(
            webhookEntry.workflowName,
            webhookEntry.nodeId,
            { kind: 'webhook', method: webhookEntry.trigger.method, path: webhookEntry.trigger.path, body },
          );
          return result.ok && result.runId
            ? { ok: true as const, runId: result.runId }
            : { ok: false as const, error: result.error ?? 'workflow dispatch failed' };
        },
      });
    },
    async stop() {
      router = null;
      bindings.length = 0;
      collisionList = [];
    },
    async dispatch(req) {
      if (!router) return null;
      return await router(req);
    },
    collisions: () => [...collisionList],
    isSelfVerifiedGraphRoute(_method, _path) {
      return false;
    },
    subscriptions: () => bindings.map(b => ({
      kind: 'webhook' as const,
      workflowName: b.webhookEntry.workflowName,
      nodeId: b.webhookEntry.nodeId,
      summary: `${b.webhookEntry.trigger.method} ${b.webhookEntry.trigger.path}`,
    })),
  };
}
