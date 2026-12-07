import type { Message, MessageEnvelope, MsgStore } from './msg-store.js';

/** Write `envelope` under provenance `key` unless that key exists — one IMMEDIATE transaction, so exactly one writer is fresh. */
export function appendOnce(store: MsgStore, key: string, envelope: () => MessageEnvelope): { mail: Message; fresh: boolean } {
  return store.db.transaction(() => {
    const before = store.findByProvenanceKey(key);
    if (before) return { mail: before, fresh: false };
    return { mail: store.appendWithProvenance(envelope(), key), fresh: true };
  }).immediate();
}
