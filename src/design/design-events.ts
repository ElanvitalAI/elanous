// Low-volume Design observations use the same durable store as `elanous logs`.
// The store commits its receipt and log row in a single transaction.
import { createHash } from 'node:crypto';
import { LogStore } from '../mss/logging/log-store.js';

export interface DesignEvent {
  operationId: string;
  action: 'home' | 'create' | 'edit' | 'apply' | 'docs.opened' | 'docs.saved' | 'docs.refused' | 'docs.reader-failed' | 'docs.made' | 'docs.synced';
  outcome: 'success' | 'refused';
  reason?: string;
  path?: string;
  kind?: string;
  bytes?: number;
  ms?: number;
  message?: string;
  set?: number;
  files?: number;
  sent?: number;
  received?: number;
  keptBoth?: number;
}

export function designEventKey(event: DesignEvent): string {
  if (!event.operationId) throw new Error('Design operation ID is required');
  return 'design:' + createHash('sha256').update(event.operationId).digest('hex');
}

export function recordDesignEvent(event: DesignEvent): void {
  const store = new LogStore();
  try {
    const safeReasons = new Set(['invalid-json', 'invalid-board', 'id-mismatch', 'stale-revision', 'not-found', 'invalid-id', 'invalid-system', 'apply-failed', 'no-repository', 'no-directory', 'unreadable', 'exists', 'save-failed', 'invalid-asset-pack', 'invalid-prompt', 'no-llm', 'changed', 'reader-failed']);
    const reason = event.outcome === 'refused' && event.reason && safeReasons.has(event.reason)
      ? event.reason : event.outcome === 'refused' ? 'other' : undefined;
    const data = {
      action: event.action, outcome: event.outcome,
      ...(reason ? { reason } : {}), ...(event.path ? { path: event.path } : {}), ...(event.kind ? { kind: event.kind } : {}),
      ...(event.bytes !== undefined ? { bytes: event.bytes } : {}), ...(event.ms !== undefined ? { ms: event.ms } : {}),
      ...(event.message ? { message: event.message } : {}), ...(event.set !== undefined ? { set: event.set } : {}),
      ...(event.files !== undefined ? { files: event.files } : {}), ...(event.sent !== undefined ? { sent: event.sent } : {}),
      ...(event.received !== undefined ? { received: event.received } : {}), ...(event.keptBoth !== undefined ? { keptBoth: event.keptBoth } : {}),
    };
    store.insertBatch([{ surface: 'design', federatedId: designEventKey(event), rec: {
      ts: new Date().toISOString(), level: 'info', category: 'design', event: `design.${event.action}`,
      data,
    } }]);
  } finally { store.close(); }
}
