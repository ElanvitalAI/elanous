// Low-volume Design observations use the same durable store as `elanous logs`.
// The store commits its receipt and log row in a single transaction.
import { createHash } from 'node:crypto';
import { LogStore } from '../mss/logging/log-store.js';

export interface DesignEvent {
  operationId: string;
  action: 'home' | 'create' | 'edit' | 'apply';
  outcome: 'success' | 'refused';
  reason?: string;
}

export function designEventKey(event: DesignEvent): string {
  if (!event.operationId) throw new Error('Design operation ID is required');
  return 'design:' + createHash('sha256').update(event.operationId).digest('hex');
}

export function recordDesignEvent(event: DesignEvent): void {
  const store = new LogStore();
  try {
    const safeReasons = new Set(['invalid-json', 'invalid-board', 'id-mismatch', 'stale-revision', 'not-found', 'invalid-id', 'invalid-system', 'apply-failed', 'no-repository', 'no-directory', 'unreadable', 'exists', 'save-failed', 'invalid-asset-pack', 'invalid-prompt', 'no-llm']);
    const reason = event.outcome === 'refused' && event.reason && safeReasons.has(event.reason)
      ? event.reason : event.outcome === 'refused' ? 'other' : undefined;
    store.insertBatch([{ surface: 'design', federatedId: designEventKey(event), rec: {
      ts: new Date().toISOString(), level: 'info', category: 'design', event: `design.${event.action}`,
      data: { action: event.action, outcome: event.outcome, ...(reason ? { reason } : {}) },
    } }]);
  } finally { store.close(); }
}
