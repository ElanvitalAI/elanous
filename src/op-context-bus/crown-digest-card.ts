import { createHash } from 'node:crypto';

/** This exact JSON is shown in the approval card's pendingQuestion. */
export interface CrownDigestItem {
  sourceId: string;
  sourceText: string;
  kind: 'decision' | 'commitment' | 'handoff';
  target: string;
  text: string;
  doneWhen?: string;
}
export function crownDigestApprovalRef(items: readonly CrownDigestItem[], space = 'OP'): string {
  if (!Array.isArray(items) || items.length === 0 || items.some((item) =>
    !item || typeof item.sourceId !== 'string' || !item.sourceId.trim() ||
    typeof item.sourceText !== 'string' || !item.sourceText.trim() ||
    typeof item.target !== 'string' || !item.target.trim() ||
    typeof item.text !== 'string' || !item.text.trim() || item.text.length > 8_000 ||
    (item.kind !== 'decision' && item.kind !== 'commitment' && item.kind !== 'handoff') ||
    (item.doneWhen !== undefined && typeof item.doneWhen !== 'string') ||
    (item.kind === 'commitment' && !item.doneWhen?.trim())) ||
    new Set(items.map((item) => item.sourceId)).size !== items.length) throw new Error('invalid crown digest draft');
  const payload = items.map((item) => [item.sourceId, item.sourceText, item.kind, item.target, item.text, item.doneWhen ?? null]);
  const busSpace = space.trim().toUpperCase().replace(/[^A-Z0-9_-]/g, '_') || 'OP';
  const binding = busSpace === 'OP' ? payload : { space: busSpace, items: payload };
  return `crown-digest-v1:${createHash('sha256').update(JSON.stringify(binding)).digest('hex')}`;
}
export function crownDigestCardPayload(items: readonly CrownDigestItem[], space = 'OP'): string {
  crownDigestApprovalRef(items, space);
  return JSON.stringify({ space, items });
}
/** Reject invisible hashes, malformed payloads and mismatching card contents. */
export function crownDigestCardRef(entry: { refs?: readonly string[]; pendingQuestion?: string }): string | null {
  try {
    if (!entry.pendingQuestion) return null;
    const payload = JSON.parse(entry.pendingQuestion) as { space: string; items: CrownDigestItem[] };
    if (typeof payload.space !== 'string' || crownDigestCardPayload(payload.items, payload.space) !== entry.pendingQuestion) return null;
    const ref = crownDigestApprovalRef(payload.items, payload.space);
    return entry.refs?.includes(ref) ? ref : null;
  } catch { return null; }
}
