import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { appendOnce } from '../msg/append-once.js';
import { openMsgStore } from '../msg/msg-store.js';

/** Deliver a durable, idempotent request to the operator; a later tick repairs an interrupted delivery. */
export function machineRetryHandoff(root: string, source: string, item: string, reason: string, guidance: string) {
  mkdirSync(join(root, 'msg'), { recursive: true });
  const store = openMsgStore(join(root, 'msg', 'messages.db'));
  const key = `machine-retry:${source}:${item}`;
  try {
    appendOnce(store, key, () => ({ from: 'LAND', to: 'OP', intent: 'request', needsAck: true,
      refs: [key], body: `Machine verification needs human action for ${item}. Reason: ${reason}. ${guidance}` }));
  } finally { store.close(); }
}
