// ⑤ MCP trigger (GRAPH-SCHEDULER §1-1 ⑤, §1-3, §3, §6-1 TRIGGER-MCP).
//
// Two directions share ONE dispatch entrance (`dispatchMcpGraphTrigger` → `dispatchDeclaredGraphExternalEvent` →
// `dispatchGraphTriggerRun`), ONE risk class vocabulary (`read | write | external-send`), ONE first-firing person
// gate (exact pairing: triggerKey · graphPath · danger, fail closed without a person channel), and ONE registry
// ledger (`graph_trigger_mcp_ledger` inside `graph-trigger-registry.db`, alongside `graph_trigger_dispatch_leases`).
//
// ① Inbound MCP:  MCP server `graph.event` / `graph.run` tool · PAT gateway authentication required (fail closed).
// ② Subscribed MCP: external MCP server notifications & resource updates → `mcp.notify:<server>/<method>`.

import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { Database } from 'bun:sqlite';
import { debug } from '../debug/log.js';
import {
  dispatchMcpGraphTrigger,
  MCP_INBOUND_EVENT_TYPE,
  mcpNotifyEventType,
  type ExternalGraphTriggerDanger,
  type GraphExternalTriggerDispatchResult,
  type McpGraphTriggerEnvelope,
} from '../graph-runner/graph-events.js';
import type { GraphRunState } from '../graph-runner/runner.js';
import { effectiveInstanceRoot } from '../instance/resolve.js';
import { matchMcpPat } from '../mcp-gateway/pat-store.js';
import type { McpServerNotification } from './client.js';

export type McpTriggerDirection = 'inbound' | 'subscribed';

export type McpTriggerDisposition =
  | 'started'
  | 'resumed'
  | 'duplicate'
  | 'busy'
  | 'ignored'
  | 'held'
  | 'denied';

export interface McpTriggerFirstFiringRequest {
  readonly triggerKey: string;
  readonly direction: McpTriggerDirection;
  readonly server: string;
  readonly eventType: string;
  readonly graphPath: string;
  readonly danger: ExternalGraphTriggerDanger;
  readonly dedupeKey: string;
  readonly principal: string;
}

/** Person gate for the first firing of a write/external-send MCP trigger (absent = fail closed). */
export type AskMcpGraphFirstFiring = (
  request: McpTriggerFirstFiringRequest,
) => Promise<'approve' | 'deny' | 'timeout'>;

/** Inbound MCP route (`graph.event` / `graph.run` target ↔ graphPath · risk class). */
export interface McpInboundTriggerRoute {
  readonly name: string;
  readonly graphPath: string;
  readonly danger: ExternalGraphTriggerDanger;
  /** Event type declared in graph's loop.trigger.events; defaults to `graph.event`. */
  readonly eventType?: string;
}

/** Subscribed external MCP server notification route (`server` + `method` [+ `resourceUri`] ↔ graphPath · risk class). */
export interface McpSubscribedTriggerRoute {
  readonly server: string;
  readonly method: string;
  readonly resourceUri?: string;
  readonly graphPath: string;
  readonly danger: ExternalGraphTriggerDanger;
}

/** One append-only ledger row stored in `graph-trigger-registry.db` (`graph_trigger_mcp_ledger`). */
export interface McpTriggerLedgerRow {
  readonly id?: number;
  readonly at: string;
  readonly direction: McpTriggerDirection;
  readonly triggerKey: string;
  readonly eventType: string;
  readonly dedupeKey: string;
  readonly graphId: string;
  readonly graphPath: string;
  readonly danger: ExternalGraphTriggerDanger | 'unknown';
  readonly principal: string;
  readonly disposition: McpTriggerDisposition;
  readonly runId: string | null;
  readonly reason: string | null;
}

export type McpDispatchOptions = NonNullable<Parameters<typeof dispatchMcpGraphTrigger>[1]>;

export interface McpTriggerExecutionOptions {
  readonly stateRoot: string;
  readonly registryRoot?: string;
  readonly askGraphFirstFiring?: AskMcpGraphFirstFiring;
  readonly now?: () => number;
  readonly createRunId?: () => string;
  readonly eventNow?: () => Date;
  readonly graphRunOptions?: McpDispatchOptions['graphRunOptions'];
  /** Optional seam for tests/sims; production dispatches through `dispatchMcpGraphTrigger`. */
  readonly dispatch?: (
    envelope: McpGraphTriggerEnvelope,
    options: McpDispatchOptions,
  ) => Promise<GraphExternalTriggerDispatchResult>;
}

export interface McpServerTriggerContext extends McpTriggerExecutionOptions {
  /** Verified PAT name set by trusted PAT gateway transport (`x-elanous-mcp-pat`). Never read from tool args. */
  readonly patName?: string;
  /** Optional raw bearer token verified directly against `patRoot` when not behind the HTTP gateway. */
  readonly patToken?: string;
  /** PAT store root used when verifying `patToken`. */
  readonly patRoot?: string;
  /** Registered inbound MCP routes (`target` name ↔ graph yaml + risk class). */
  readonly routes: readonly McpInboundTriggerRoute[];
}

export type McpTriggerExecutionResult =
  | {
      readonly ok: true;
      readonly direction: McpTriggerDirection;
      readonly disposition: 'started' | 'resumed' | 'duplicate' | 'busy';
      readonly triggerKey: string;
      readonly eventType: string;
      readonly dedupeKey: string;
      readonly graphId: string;
      readonly runId: string;
      readonly danger: ExternalGraphTriggerDanger;
      readonly ledgerId: number;
      readonly state?: GraphRunState;
    }
  | {
      readonly ok: false;
      readonly direction: McpTriggerDirection;
      readonly disposition: 'held' | 'ignored' | 'denied';
      readonly code: 'graph-first-firing' | 'event-not-declared' | 'unauthorized' | 'invalid-trigger';
      readonly triggerKey: string;
      readonly eventType: string;
      readonly dedupeKey: string;
      readonly graphId: string;
      readonly reason: string;
      readonly ledgerId: number;
    };

export const MCP_TRIGGER_TOOL_NAMES = ['graph.event', 'graph.run'] as const;
export type McpTriggerToolName = (typeof MCP_TRIGGER_TOOL_NAMES)[number];

export function isMcpTriggerToolName(name: string): name is McpTriggerToolName {
  return name === 'graph.event' || name === 'graph.run';
}

const SAFE_ROUTE_NAME = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;
const SAFE_TRIGGER_ID = /^[A-Za-z0-9][A-Za-z0-9._:/-]{0,127}$/;
const UNRESOLVED_GRAPH_ID = '';

function isValidDanger(value: unknown): value is ExternalGraphTriggerDanger {
  return value === 'read' || value === 'write' || value === 'external-send';
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

// ─── Registry Ledger (graph-trigger-registry.db) ─────────────────

function openMcpTriggerLedgerDb(registryRoot: string): Database {
  const root = resolve(registryRoot);
  mkdirSync(root, { recursive: true });
  const db = new Database(join(root, 'graph-trigger-registry.db'));
  db.exec('PRAGMA busy_timeout = 5000'); // Source: same bounded SQLite lock wait as graph-trigger-dispatch-lease.ts.
  db.exec(`CREATE TABLE IF NOT EXISTS graph_trigger_mcp_ledger (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    at TEXT NOT NULL,
    direction TEXT NOT NULL,
    trigger_key TEXT NOT NULL,
    event_type TEXT NOT NULL,
    dedupe_key TEXT NOT NULL,
    graph_id TEXT NOT NULL,
    graph_path TEXT NOT NULL,
    danger TEXT NOT NULL,
    principal TEXT NOT NULL,
    disposition TEXT NOT NULL,
    run_id TEXT,
    reason TEXT
  )`);
  return db;
}

/** Append one MCP trigger ledger row to `graph-trigger-registry.db` and emit a `graph.trigger-router` trace line. */
export function recordMcpTriggerLedgerRow(
  registryRoot: string,
  row: Omit<McpTriggerLedgerRow, 'id'>,
): number {
  const db = openMcpTriggerLedgerDb(registryRoot);
  try {
    const info = db.query(`INSERT INTO graph_trigger_mcp_ledger
      (at, direction, trigger_key, event_type, dedupe_key, graph_id, graph_path, danger, principal, disposition, run_id, reason)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(
      row.at,
      row.direction,
      row.triggerKey,
      row.eventType,
      row.dedupeKey,
      row.graphId,
      row.graphPath,
      row.danger,
      row.principal,
      row.disposition,
      row.runId,
      row.reason,
    );
    try {
      debug.log('graph.trigger-router', 'mcp-trigger', {
        direction: row.direction,
        triggerKey: row.triggerKey,
        eventType: row.eventType,
        dedupeKey: row.dedupeKey,
        graphId: row.graphId,
        danger: row.danger,
        principal: row.principal,
        disposition: row.disposition,
        ...(row.runId ? { runId: row.runId } : {}),
        ...(row.reason ? { reason: row.reason } : {}),
      });
    } catch { /* observability must not block trigger dispatch */ }
    return Number(info.lastInsertRowid);
  } finally {
    db.close();
  }
}

/** Query MCP trigger ledger rows from `graph-trigger-registry.db` (oldest first). */
export function listMcpTriggerLedgerRows(
  registryRoot: string,
  filter: {
    readonly direction?: McpTriggerDirection;
    readonly graphId?: string;
    readonly triggerKey?: string;
    readonly disposition?: McpTriggerDisposition;
  } = {},
): McpTriggerLedgerRow[] {
  const db = openMcpTriggerLedgerDb(registryRoot);
  try {
    const clauses: string[] = [];
    const params: string[] = [];
    if (filter.direction) { clauses.push('direction = ?'); params.push(filter.direction); }
    if (filter.graphId) { clauses.push('graph_id = ?'); params.push(filter.graphId); }
    if (filter.triggerKey) { clauses.push('trigger_key = ?'); params.push(filter.triggerKey); }
    if (filter.disposition) { clauses.push('disposition = ?'); params.push(filter.disposition); }
    const where = clauses.length > 0 ? ` WHERE ${clauses.join(' AND ')}` : '';
    const rows = db.query(`SELECT id, at, direction, trigger_key, event_type, dedupe_key, graph_id, graph_path, danger, principal, disposition, run_id, reason
      FROM graph_trigger_mcp_ledger${where} ORDER BY id ASC`).all(...params) as Array<Record<string, unknown>>;
    return rows.map((r) => ({
      id: Number(r.id),
      at: String(r.at),
      direction: String(r.direction) as McpTriggerDirection,
      triggerKey: String(r.trigger_key),
      eventType: String(r.event_type),
      dedupeKey: String(r.dedupe_key),
      graphId: String(r.graph_id),
      graphPath: String(r.graph_path),
      danger: String(r.danger) as ExternalGraphTriggerDanger | 'unknown',
      principal: String(r.principal),
      disposition: String(r.disposition) as McpTriggerDisposition,
      runId: r.run_id === null || r.run_id === undefined ? null : String(r.run_id),
      reason: r.reason === null || r.reason === undefined ? null : String(r.reason),
    }));
  } finally {
    db.close();
  }
}

// ─── First-firing person confirmation store ──────────────────────

function firstFiringFilePath(stateRoot: string): string {
  return join(resolve(stateRoot), 'mcp-trigger-first-firing.json');
}

function readFirstFiringRecord(stateRoot: string): Record<string, unknown> {
  try {
    const parsed: unknown = JSON.parse(readFileSync(firstFiringFilePath(stateRoot), 'utf8'));
    return isPlainObject(parsed) ? parsed : {};
  } catch {
    return {};
  }
}

/** Exact HOOK-IN #39687 pairing rule: approval binds (triggerKey · graphPath · danger).
 *  Repointing the graph or changing the risk class invalidates the stored approval and asks again. */
function isApprovedPairing(
  record: Record<string, unknown>,
  triggerKey: string,
  graphPath: string,
  danger: ExternalGraphTriggerDanger,
): boolean {
  const row = record[triggerKey];
  if (!isPlainObject(row)) return false;
  return row.graphPath === graphPath && row.danger === danger;
}

function saveApprovedPairing(
  stateRoot: string,
  triggerKey: string,
  graphPath: string,
  danger: ExternalGraphTriggerDanger,
  at: string,
): void {
  const root = resolve(stateRoot);
  mkdirSync(root, { recursive: true });
  const record = readFirstFiringRecord(root);
  if (isApprovedPairing(record, triggerKey, graphPath, danger)) return;
  writeFileSync(
    firstFiringFilePath(root),
    `${JSON.stringify({ ...record, [triggerKey]: { graphPath, danger, at } }, null, 2)}\n`,
  );
}

// ─── Shared Gate + Single Dispatch Entrance ──────────────────────

/** Shared gate for BOTH directions (inbound MCP tool & subscribed MCP notification):
 *  danger validation → first-firing person confirmation → single dispatch entrance → registry ledger row. */
export async function executeMcpGraphTrigger(
  input: {
    readonly triggerKey: string;
    readonly principal: string;
    readonly envelope: McpGraphTriggerEnvelope;
  },
  options: McpTriggerExecutionOptions,
): Promise<McpTriggerExecutionResult> {
  const stateRoot = resolve(options.stateRoot || effectiveInstanceRoot());
  const registryRoot = resolve(options.registryRoot ?? stateRoot);
  const { triggerKey, principal, envelope } = input;
  const dedupeKey = `mcp:${envelope.server}:${envelope.id}`;

  if (!isValidDanger(envelope.danger)) {
    const ledgerId = recordMcpTriggerLedgerRow(registryRoot, {
      at: envelope.at,
      direction: envelope.direction,
      triggerKey,
      eventType: envelope.eventType,
      dedupeKey,
      graphId: UNRESOLVED_GRAPH_ID,
      graphPath: envelope.graphPath,
      danger: 'unknown',
      principal,
      disposition: 'denied',
      runId: null,
      reason: 'missing-danger-class',
    });
    return {
      ok: false,
      direction: envelope.direction,
      disposition: 'denied',
      code: 'invalid-trigger',
      triggerKey,
      eventType: envelope.eventType,
      dedupeKey,
      graphId: UNRESOLVED_GRAPH_ID,
      reason: 'missing-danger-class',
      ledgerId,
    };
  }

  // §1-3: write / external-send risk classes require person confirmation on first firing of this
  // (triggerKey · graphPath · danger) pairing. Absent person channel = fail closed (held).
  if (envelope.danger !== 'read' && !isApprovedPairing(readFirstFiringRecord(stateRoot), triggerKey, envelope.graphPath, envelope.danger)) {
    const answer = options.askGraphFirstFiring !== undefined
      ? await options.askGraphFirstFiring({
          triggerKey,
          direction: envelope.direction,
          server: envelope.server,
          eventType: envelope.eventType,
          graphPath: envelope.graphPath,
          danger: envelope.danger,
          dedupeKey,
          principal,
        })
      : 'timeout';
    if (answer !== 'approve') {
      const reason = answer === 'deny' ? 'graph-first-firing-person-denied' : 'graph-first-firing-person-timeout';
      const ledgerId = recordMcpTriggerLedgerRow(registryRoot, {
        at: envelope.at,
        direction: envelope.direction,
        triggerKey,
        eventType: envelope.eventType,
        dedupeKey,
        graphId: UNRESOLVED_GRAPH_ID,
        graphPath: envelope.graphPath,
        danger: envelope.danger,
        principal,
        disposition: 'held',
        runId: null,
        reason,
      });
      return {
        ok: false,
        direction: envelope.direction,
        disposition: 'held',
        code: 'graph-first-firing',
        triggerKey,
        eventType: envelope.eventType,
        dedupeKey,
        graphId: UNRESOLVED_GRAPH_ID,
        reason,
        ledgerId,
      };
    }
  }

  const dispatchFn = options.dispatch ?? dispatchMcpGraphTrigger;
  const dispatchOpts: McpDispatchOptions = {
    registryRoot,
    stateRoot,
    runRoot: stateRoot,
    ...(options.now ? { now: options.now } : {}),
    ...(options.createRunId ? { createRunId: options.createRunId } : {}),
    ...(options.eventNow ? { eventNow: options.eventNow } : {}),
    ...(options.graphRunOptions ? { graphRunOptions: options.graphRunOptions } : {}),
  };

  let result: GraphExternalTriggerDispatchResult;
  try {
    result = await dispatchFn(envelope, dispatchOpts);
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    const ledgerId = recordMcpTriggerLedgerRow(registryRoot, {
      at: envelope.at,
      direction: envelope.direction,
      triggerKey,
      eventType: envelope.eventType,
      dedupeKey,
      graphId: UNRESOLVED_GRAPH_ID,
      graphPath: envelope.graphPath,
      danger: envelope.danger,
      principal,
      disposition: 'denied',
      runId: null,
      reason: `graph-dispatch-failed: ${reason.slice(0, 200)}`,
    });
    return {
      ok: false,
      direction: envelope.direction,
      disposition: 'denied',
      code: 'invalid-trigger',
      triggerKey,
      eventType: envelope.eventType,
      dedupeKey,
      graphId: UNRESOLVED_GRAPH_ID,
      reason: 'graph-dispatch-failed',
      ledgerId,
    };
  }

  if (result.disposition === 'ignored') {
    const ledgerId = recordMcpTriggerLedgerRow(registryRoot, {
      at: envelope.at,
      direction: envelope.direction,
      triggerKey,
      eventType: envelope.eventType,
      dedupeKey,
      graphId: result.graphId,
      graphPath: envelope.graphPath,
      danger: envelope.danger,
      principal,
      disposition: 'ignored',
      runId: null,
      reason: result.reason,
    });
    return {
      ok: false,
      direction: envelope.direction,
      disposition: 'ignored',
      code: 'event-not-declared',
      triggerKey,
      eventType: envelope.eventType,
      dedupeKey,
      graphId: result.graphId,
      reason: result.reason,
      ledgerId,
    };
  }

  if (envelope.danger !== 'read') {
    saveApprovedPairing(stateRoot, triggerKey, envelope.graphPath, envelope.danger, envelope.at);
  }

  const ledgerId = recordMcpTriggerLedgerRow(registryRoot, {
    at: envelope.at,
    direction: envelope.direction,
    triggerKey,
    eventType: envelope.eventType,
    dedupeKey,
    graphId: result.graphId,
    graphPath: envelope.graphPath,
    danger: envelope.danger,
    principal,
    disposition: result.disposition,
    runId: result.runId,
    reason: null,
  });

  return {
    ok: true,
    direction: envelope.direction,
    disposition: result.disposition,
    triggerKey,
    eventType: envelope.eventType,
    dedupeKey,
    graphId: result.graphId,
    runId: result.runId,
    danger: envelope.danger,
    ledgerId,
    ...(result.state ? { state: result.state } : {}),
  };
}

// ─── Direction ①: Inbound MCP (`graph.event` / `graph.run` + PAT auth) ──

/** Resolve a verified PAT identity from transport context (never from tool arguments). */
export function resolveVerifiedMcpPat(ctx: McpServerTriggerContext | undefined): string | null {
  if (!ctx) return null;
  if (typeof ctx.patName === 'string' && SAFE_ROUTE_NAME.test(ctx.patName)) {
    return ctx.patName;
  }
  if (typeof ctx.patToken === 'string' && ctx.patToken.trim() && ctx.patRoot) {
    try {
      const matched = matchMcpPat(ctx.patToken.trim(), (ctx.now ?? Date.now)(), ctx.patRoot);
      return matched ? matched.name : null;
    } catch {
      return null;
    }
  }
  return null;
}

/** MCP tool descriptors for `tools/list` when inbound MCP trigger is active and PAT-authenticated. */
export function mcpTriggerToolDescriptors(): Array<{
  name: McpTriggerToolName;
  description: string;
  inputSchema: Record<string, unknown>;
}> {
  const inputSchema = {
    type: 'object',
    properties: {
      target: { type: 'string', description: 'Registered inbound MCP trigger route name (1:1 bound to a graph and risk class).' },
      id: { type: 'string', description: 'Stable idempotency / call id used to form dedupeKey mcp:<target>:<id>.' },
      event: { type: 'string', description: 'Optional event type; must match the route event type (default graph.event).' },
      payload: { type: 'object', description: 'JSON object payload passed into the triggered graph run.' },
    },
    required: ['target', 'id'],
    additionalProperties: false,
  };
  return [
    {
      name: 'graph.event',
      description: 'Emit a verified inbound MCP graph event through the shared graph trigger entrance (PAT gateway auth, risk class, first-firing person gate).',
      inputSchema,
    },
    {
      name: 'graph.run',
      description: 'Trigger a declared graph run via inbound MCP event dispatch (same PAT gateway auth, risk class, and single entrance as graph.event).',
      inputSchema,
    },
  ];
}

/** Handle an inbound MCP `tools/call` for `graph.event` or `graph.run`. Always fail closed on missing PAT or route. */
export async function invokeInboundMcpGraphTrigger(
  toolName: McpTriggerToolName,
  args: Record<string, unknown>,
  ctx: McpServerTriggerContext,
): Promise<McpTriggerExecutionResult> {
  const nowMs = (ctx.now ?? Date.now)();
  const at = new Date(nowMs).toISOString();
  const stateRoot = resolve(ctx.stateRoot || effectiveInstanceRoot());
  const registryRoot = resolve(ctx.registryRoot ?? stateRoot);
  const rawTarget = typeof args.target === 'string' ? args.target.trim() : '';
  const rawId = typeof args.id === 'string' ? args.id.trim() : '';
  const triggerKey = rawTarget ? `inbound:${rawTarget}` : `inbound:${toolName}`;
  const dedupeKey = rawTarget && rawId ? `mcp:${rawTarget}:${rawId}` : `mcp:${toolName}:unverified`;

  const patName = resolveVerifiedMcpPat(ctx);
  if (!patName) {
    const ledgerId = recordMcpTriggerLedgerRow(registryRoot, {
      at,
      direction: 'inbound',
      triggerKey,
      eventType: MCP_INBOUND_EVENT_TYPE,
      dedupeKey,
      graphId: UNRESOLVED_GRAPH_ID,
      graphPath: '',
      danger: 'unknown',
      principal: 'unauthenticated',
      disposition: 'denied',
      runId: null,
      reason: 'pat-unauthenticated',
    });
    return {
      ok: false,
      direction: 'inbound',
      disposition: 'denied',
      code: 'unauthorized',
      triggerKey,
      eventType: MCP_INBOUND_EVENT_TYPE,
      dedupeKey,
      graphId: UNRESOLVED_GRAPH_ID,
      reason: 'pat-unauthenticated',
      ledgerId,
    };
  }

  const principal = `pat:${patName}`;
  if (!rawTarget || !SAFE_ROUTE_NAME.test(rawTarget)) {
    const ledgerId = recordMcpTriggerLedgerRow(registryRoot, {
      at,
      direction: 'inbound',
      triggerKey,
      eventType: MCP_INBOUND_EVENT_TYPE,
      dedupeKey,
      graphId: UNRESOLVED_GRAPH_ID,
      graphPath: '',
      danger: 'unknown',
      principal,
      disposition: 'denied',
      runId: null,
      reason: 'invalid-target',
    });
    return {
      ok: false,
      direction: 'inbound',
      disposition: 'denied',
      code: 'invalid-trigger',
      triggerKey,
      eventType: MCP_INBOUND_EVENT_TYPE,
      dedupeKey,
      graphId: UNRESOLVED_GRAPH_ID,
      reason: 'invalid-target',
      ledgerId,
    };
  }

  if (!rawId || !SAFE_TRIGGER_ID.test(rawId)) {
    const ledgerId = recordMcpTriggerLedgerRow(registryRoot, {
      at,
      direction: 'inbound',
      triggerKey,
      eventType: MCP_INBOUND_EVENT_TYPE,
      dedupeKey: `mcp:${rawTarget}:invalid-id`,
      graphId: UNRESOLVED_GRAPH_ID,
      graphPath: '',
      danger: 'unknown',
      principal,
      disposition: 'denied',
      runId: null,
      reason: 'invalid-trigger-id',
    });
    return {
      ok: false,
      direction: 'inbound',
      disposition: 'denied',
      code: 'invalid-trigger',
      triggerKey,
      eventType: MCP_INBOUND_EVENT_TYPE,
      dedupeKey: `mcp:${rawTarget}:invalid-id`,
      graphId: UNRESOLVED_GRAPH_ID,
      reason: 'invalid-trigger-id',
      ledgerId,
    };
  }

  const route = ctx.routes.find((r) => r.name === rawTarget);
  if (!route) {
    const ledgerId = recordMcpTriggerLedgerRow(registryRoot, {
      at,
      direction: 'inbound',
      triggerKey,
      eventType: MCP_INBOUND_EVENT_TYPE,
      dedupeKey: `mcp:${rawTarget}:${rawId}`,
      graphId: UNRESOLVED_GRAPH_ID,
      graphPath: '',
      danger: 'unknown',
      principal,
      disposition: 'denied',
      runId: null,
      reason: 'route-not-configured',
    });
    return {
      ok: false,
      direction: 'inbound',
      disposition: 'denied',
      code: 'invalid-trigger',
      triggerKey,
      eventType: MCP_INBOUND_EVENT_TYPE,
      dedupeKey: `mcp:${rawTarget}:${rawId}`,
      graphId: UNRESOLVED_GRAPH_ID,
      reason: 'route-not-configured',
      ledgerId,
    };
  }

  const expectedEventType = route.eventType ?? MCP_INBOUND_EVENT_TYPE;
  const requestedEvent = typeof args.event === 'string' && args.event.trim() ? args.event.trim() : expectedEventType;
  if (requestedEvent !== expectedEventType) {
    const ledgerId = recordMcpTriggerLedgerRow(registryRoot, {
      at,
      direction: 'inbound',
      triggerKey,
      eventType: requestedEvent,
      dedupeKey: `mcp:${rawTarget}:${rawId}`,
      graphId: UNRESOLVED_GRAPH_ID,
      graphPath: route.graphPath,
      danger: isValidDanger(route.danger) ? route.danger : 'unknown',
      principal,
      disposition: 'denied',
      runId: null,
      reason: 'event-type-mismatch',
    });
    return {
      ok: false,
      direction: 'inbound',
      disposition: 'denied',
      code: 'invalid-trigger',
      triggerKey,
      eventType: requestedEvent,
      dedupeKey: `mcp:${rawTarget}:${rawId}`,
      graphId: UNRESOLVED_GRAPH_ID,
      reason: 'event-type-mismatch',
      ledgerId,
    };
  }

  const payload = args.payload === undefined ? {} : args.payload;
  if (!isPlainObject(payload)) {
    const ledgerId = recordMcpTriggerLedgerRow(registryRoot, {
      at,
      direction: 'inbound',
      triggerKey,
      eventType: expectedEventType,
      dedupeKey: `mcp:${rawTarget}:${rawId}`,
      graphId: UNRESOLVED_GRAPH_ID,
      graphPath: route.graphPath,
      danger: isValidDanger(route.danger) ? route.danger : 'unknown',
      principal,
      disposition: 'denied',
      runId: null,
      reason: 'payload-must-be-object',
    });
    return {
      ok: false,
      direction: 'inbound',
      disposition: 'denied',
      code: 'invalid-trigger',
      triggerKey,
      eventType: expectedEventType,
      dedupeKey: `mcp:${rawTarget}:${rawId}`,
      graphId: UNRESOLVED_GRAPH_ID,
      reason: 'payload-must-be-object',
      ledgerId,
    };
  }

  return executeMcpGraphTrigger(
    {
      triggerKey,
      principal,
      envelope: {
        direction: 'inbound',
        server: route.name,
        id: rawId,
        eventType: expectedEventType,
        at,
        payload: { ...payload, mcpInbound: { tool: toolName, target: route.name, patName } },
        graphPath: route.graphPath,
        danger: route.danger,
      },
    },
    ctx,
  );
}

// ─── Direction ②: Subscribed MCP (`mcp.notify:<server>/<method>`) ─

function notificationTriggerId(notification: McpServerNotification): string {
  const params = notification.params;
  for (const key of ['eventId', 'id', 'nonce']) {
    const candidate = params[key];
    if (typeof candidate === 'string' && SAFE_TRIGGER_ID.test(candidate.trim())) {
      return candidate.trim();
    }
  }
  const uri = typeof params.uri === 'string' ? params.uri.trim() : '';
  const version = typeof params.version === 'string' || typeof params.version === 'number'
    ? String(params.version).trim()
    : typeof params.etag === 'string' ? params.etag.trim() : '';
  if (uri && version) {
    const digest = createHash('sha256').update(`${uri}\0${version}`).digest('hex').slice(0, 16);
    return `res-${digest}`;
  }
  return `seq-${notification.sequence}`;
}

export interface McpNotificationTriggerOptions extends McpTriggerExecutionOptions {
  readonly routes: readonly McpSubscribedTriggerRoute[];
  readonly onResult?: (result: McpTriggerExecutionResult, notification: McpServerNotification) => void;
}

/** Match an external MCP server notification against subscribed routes and run it through the shared gate. */
export async function handleMcpClientNotification(
  notification: McpServerNotification,
  options: McpNotificationTriggerOptions,
): Promise<{ readonly matched: false } | { readonly matched: true; readonly result: McpTriggerExecutionResult }> {
  const uri = typeof notification.params.uri === 'string' ? notification.params.uri : undefined;
  const route = options.routes.find((r) =>
    r.server === notification.serverId
    && r.method === notification.method
    && (r.resourceUri === undefined || r.resourceUri === uri),
  );
  if (!route) {
    try {
      debug.log('graph.trigger-router', 'mcp-notify-unmatched', {
        server: notification.serverId,
        method: notification.method,
        ...(uri ? { uri } : {}),
      });
    } catch { /* observability must not block */ }
    return { matched: false };
  }

  const eventType = mcpNotifyEventType(notification.serverId, notification.method);
  const triggerId = notificationTriggerId(notification);
  const triggerKey = route.resourceUri
    ? `subscribed:${route.server}/${route.method}:${route.resourceUri}`
    : `subscribed:${route.server}/${route.method}`;

  const result = await executeMcpGraphTrigger(
    {
      triggerKey,
      principal: `mcp-server:${notification.serverId}`,
      envelope: {
        direction: 'subscribed',
        server: notification.serverId,
        id: triggerId,
        eventType,
        at: notification.receivedAt,
        payload: {
          ...notification.params,
          mcpNotification: {
            server: notification.serverId,
            method: notification.method,
            sequence: notification.sequence,
          },
        },
        graphPath: route.graphPath,
        danger: route.danger,
      },
    },
    options,
  );
  options.onResult?.(result, notification);
  return { matched: true, result };
}

/** Subscribe a live `McpClient` to forward server notifications & resource updates into graph triggers. */
export function attachMcpNotificationTrigger(
  client: {
    readonly serverId: string;
    onNotification(handler: (notification: McpServerNotification) => void | Promise<void>): () => void;
    subscribeResource?(uri: string): Promise<void>;
  },
  options: McpNotificationTriggerOptions,
): {
  /** Send `resources/subscribe` for every route targeting this client that declares a `resourceUri`. */
  subscribeDeclaredResources(): Promise<string[]>;
  /** Wait for all currently in-flight notification dispatches to settle. */
  flush(): Promise<void>;
  /** Detach the notification listener from the client. */
  detach(): void;
} {
  const inFlight = new Set<Promise<unknown>>();
  const detach = client.onNotification((notification) => {
    const task = handleMcpClientNotification(notification, options).finally(() => {
      inFlight.delete(task);
    });
    inFlight.add(task);
    return task.then(() => undefined);
  });

  return {
    async subscribeDeclaredResources(): Promise<string[]> {
      if (!client.subscribeResource) return [];
      const uris = [...new Set(
        options.routes
          .filter((r) => r.server === client.serverId && typeof r.resourceUri === 'string' && r.resourceUri.trim())
          .map((r) => r.resourceUri!.trim()),
      )];
      for (const uri of uris) {
        await client.subscribeResource(uri);
      }
      return uris;
    },
    async flush(): Promise<void> {
      while (inFlight.size > 0) {
        await Promise.allSettled([...inFlight]);
      }
    },
    detach,
  };
}
