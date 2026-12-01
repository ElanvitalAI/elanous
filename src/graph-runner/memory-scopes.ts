// GRAPH-MEMORY-SCOPES — unified 3-layer memory scope facade & production SQLite port adapter (instance · template · global + promote).
// Connects GraphMemoryStore (SQLite memory.sqlite) to GraphMemoryPort/GraphMemoryBinding so runner.ts handlers and memory.*
// nodes share one isolated, fail-closed 3-layer store without duplicating scope/isolation/promotion policy.
import {
  assertGraphMemoryIdentity,
  GraphMemoryStore,
  parseGraphMemoryDeclaration,
  type GraphMemoryAction,
  type GraphMemoryDeclaration,
  type GraphMemoryIdentity,
  type GraphMemoryItem,
  type GraphMemoryScope,
} from './graph-memory.js';
import {
  applyHandlerMemory,
  readNodeMemory,
  type GraphMemoryBinding,
  type GraphMemoryPort,
  type HandlerMemoryRequest,
  type MemoryIsolationMode,
  type MemoryWriteGate,
  type PortMemoryRow,
  type PortMemoryScope,
  type TemplateKey,
} from './graph-memory-port.js';

export {
  applyHandlerMemory,
  assertGraphMemoryIdentity,
  GraphMemoryStore,
  parseGraphMemoryDeclaration,
  readNodeMemory,
  type GraphMemoryAction,
  type GraphMemoryBinding,
  type GraphMemoryDeclaration,
  type GraphMemoryIdentity,
  type GraphMemoryItem,
  type GraphMemoryPort,
  type GraphMemoryScope,
  type HandlerMemoryRequest,
  type MemoryIsolationMode,
  type MemoryWriteGate,
  type PortMemoryRow,
  type PortMemoryScope,
  type TemplateKey,
};

export interface SqliteGraphMemoryPortOptions {
  readonly root: string;
  readonly identity: GraphMemoryIdentity;
  readonly now?: () => Date;
}

export interface SqliteGraphMemoryBindingOptions extends SqliteGraphMemoryPortOptions {
  readonly seatKey?: string;
  readonly mode?: MemoryIsolationMode;
  readonly writeGate?: MemoryWriteGate;
}

/** Map an optional seat template key (`seat:<SEAT>`) to a store-safe template graph id (`seat.<SEAT>`). */
export function templateGraphIdFor(graphId: string, templateKey?: TemplateKey): string {
  return templateKey ? `${templateKey.namespace}.${templateKey.id}` : graphId;
}

function toPortRow(item: GraphMemoryItem): PortMemoryRow {
  return { id: item.id, scope: item.scope, runId: item.runId, key: item.key, text: item.text };
}

function assertTenantMatch(tenant: string, identity: GraphMemoryIdentity): void {
  if (tenant !== identity.memberId) {
    throw new Error('memory refused: tenant mismatch');
  }
}

/**
 * Production SQLite-backed GraphMemoryPort bridging GraphMemoryStore (memory.sqlite) to the runner's port contract.
 * Opens/closes the WAL-mode SQLite handle per call so long-running or aborted graph runs never leak file descriptors.
 */
export function createSqliteGraphMemoryPort(options: SqliteGraphMemoryPortOptions): GraphMemoryPort {
  assertGraphMemoryIdentity(options.identity);
  if (!options.root) throw new Error('graph memory root is required');
  const { root, identity } = options;
  const clock = options.now ?? (() => new Date());

  return {
    async read(input) {
      assertTenantMatch(input.tenant, identity);
      const store = new GraphMemoryStore(root);
      try {
        return store.listVisible({
          identity,
          graphId: input.graphId,
          runId: input.runId,
          scopes: input.scopes,
          ...(input.seatKey ? { seatKey: input.seatKey } : {}),
          templateGraphId: templateGraphIdFor(input.graphId, input.templateKey),
          now: clock(),
        }).map(toPortRow);
      } finally {
        store.close();
      }
    },

    async write(input) {
      assertTenantMatch(input.tenant, identity);
      const store = new GraphMemoryStore(root);
      try {
        const item = store.write({
          identity,
          graphId: input.graphId,
          runId: input.runId,
          nodeId: input.nodeId,
          key: input.key,
          text: input.text,
          ...(input.ttlMs === undefined ? {} : { ttlMs: input.ttlMs }),
          ...(input.seatKey ? { seatKey: input.seatKey } : {}),
          now: clock(),
        });
        return toPortRow(item);
      } finally {
        store.close();
      }
    },

    async promote(input) {
      assertTenantMatch(input.tenant, identity);
      const approver = input.approval?.by?.trim();
      if (!approver) throw new Error('memory promote refused: approval-required');
      const store = new GraphMemoryStore(root);
      try {
        const item = store.promote({
          identity,
          graphId: input.graphId,
          runId: input.runId,
          nodeId: input.nodeId,
          sourceId: input.sourceId,
          to: input.to,
          reason: `approved-by-${approver}`,
          validated: true,
          approved: true,
          ...(input.to === 'template' ? { targetGraphId: templateGraphIdFor(input.graphId, input.templateKey) } : {}),
          ...(input.seatKey ? { seatKey: input.seatKey } : {}),
          now: clock(),
        });
        return toPortRow(item);
      } finally {
        store.close();
      }
    },
  };
}

/** Build a production GraphMemoryBinding backed by the local SQLite GraphMemoryStore. */
export function createSqliteGraphMemoryBinding(options: SqliteGraphMemoryBindingOptions): GraphMemoryBinding {
  return {
    port: createSqliteGraphMemoryPort(options),
    tenant: options.identity.memberId,
    ...(options.seatKey ? { seatKey: options.seatKey } : {}),
    ...(options.mode ? { mode: options.mode } : {}),
    ...(options.writeGate ? { writeGate: options.writeGate } : {}),
  };
}

/**
 * Single runner.ts hook: honor an explicit host-injected GraphMemoryBinding (`deps.memory`); otherwise,
 * when an authenticated `deps.memoryIdentity` is supplied, bind the production SQLite 3-layer store automatically.
 */
export function resolveRunnerMemoryBinding(
  deps: { readonly memory?: GraphMemoryBinding; readonly memoryIdentity?: GraphMemoryIdentity } | undefined,
  root: string,
): GraphMemoryBinding | undefined {
  if (deps?.memory) return deps.memory;
  if (!deps?.memoryIdentity) return undefined;
  return createSqliteGraphMemoryBinding({ root, identity: deps.memoryIdentity });
}
