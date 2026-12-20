import { test, expect } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { MsgStore } from '../msg/msg-store.js';
import { withOrderDoorPolicies } from '../msg/order-doors.js';
import { foldOwnBacklog, undoBacklogFold } from './own-inbox-pass.js';
import { disposeInboxBacklog, undoInboxDisposition } from './own-inbox.js';

test('fold and disposition undo stale decisions and ACKs; missing policy retries; fresh disposition is not stale', async () => {
  const root = mkdtempSync(join(tmpdir(), 'order-fold-'));
  const store = new MsgStore(join(root, 'messages.db'));
  const now = new Date();
  const later = new Date(now.getTime() + 7 * 3600000);
  const post = () => store.post({ from: 'OP', to: 'TRAIN-MANAGER', kind: 'request', intent: 'request', needsAck: true, refs: ['act:land-order-pin'], body: 'Order' }, { dedupe: false }).id;
  const decisions = (id: number) => store.listReceipts({ messageId: id }).filter(r => r.state === 'accepted' || r.state === 'rejected');
  try {
    const old = post();
    const fold = foldOwnBacklog({ store, address: 'TRAIN-MANAGER', now: later });
    expect(decisions(old).some(r => r.reason?.includes('stale-order:land-order-pin'))).toBe(true);
    expect(undoBacklogFold(store, fold.run).acks).toBe(1);
    expect(decisions(old)).toHaveLength(0);
    expect(store.explicitAck('TRAIN-MANAGER', old)).toBeNull();
    const disposed = disposeInboxBacklog({ store, address: 'TRAIN-MANAGER', now: later });
    expect(decisions(old).some(r => r.reason?.includes('stale-order:land-order-pin'))).toBe(true);
    expect(undoInboxDisposition(store, disposed.entry!.run).acks).toBe(1);
    expect(decisions(old)).toHaveLength(0);
    expect(store.explicitAck('TRAIN-MANAGER', old)).toBeNull();
    await withOrderDoorPolicies(join(root, 'missing'), async () => {
      foldOwnBacklog({ store, address: 'TRAIN-MANAGER', now: later });
      expect(store.explicitAck('TRAIN-MANAGER', old)).toBeNull();
      expect(decisions(old)).toHaveLength(0);
    });
    foldOwnBacklog({ store, address: 'TRAIN-MANAGER', now: later });
    expect(decisions(old).some(r => r.reason?.includes('stale-order:land-order-pin'))).toBe(true);
    const fresh = post();
    store.post({ from: 'TRAIN-MANAGER', to: 'OP', kind: 'reply', replyTo: fresh, body: 'Done' });
    disposeInboxBacklog({ store, address: 'TRAIN-MANAGER', now });
    expect(store.explicitAck('TRAIN-MANAGER', fresh)).toBe('acked');
    expect(decisions(fresh).some(r => r.reason?.includes('stale-order:'))).toBe(false);
  } finally { store.close(); rmSync(root, { recursive: true, force: true }); }
});
