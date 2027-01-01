import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { acquireLockSync } from '../storage/file-lock.js';
import { crownDigestApprovalRef, crownDigestCardRef, type CrownDigestItem } from './crown-digest-card.js';
export { crownDigestApprovalRef, crownDigestCardPayload } from './crown-digest-card.js';
export type { CrownDigestItem } from './crown-digest-card.js';
import { busPost, readBus, type BusPostResult } from './bus.js';
import {
  DecisionLedger,
  checkHumanApprovalProof,
  readDecisionTrustRoots,
} from '../decisions/decision-ledger';
import { crownDigestCardPayload } from './crown-digest-card.js';

/** Create an approval card for an unchanged draft, serializing concurrent creators. */
export function raiseCrownDigestCard(stateRoot: string, items: readonly CrownDigestItem[], space = 'OP') {
  const ref = crownDigestApprovalRef(items, space);
  const payload = crownDigestCardPayload(items, space);
  const originals = new Map(readBus(stateRoot, space).filter(i => i.type === 'ceo-request').map(i => [i.id, i.body]));
  if (items.some(i => originals.get(i.sourceId) !== i.sourceText)) throw new Error('crown digest source mismatch');
  const lockDir = join(stateRoot, 'decisions');
  mkdirSync(lockDir, { recursive: true, mode: 0o700 });
  const release = acquireLockSync(join(lockDir, 'crown-digest-card.lock'), { breakDeadHolder: true });
  try {
  const ledger = new DecisionLedger({ stateDir: stateRoot });
  const cards = ledger.list({ status: 'all' }).filter(entry => crownDigestCardRef(entry));
  const existing = cards.find(entry => crownDigestCardRef(entry) === ref);
  if (existing) return existing;
  // A different model response or a changed batch must not create another card
  // for a source already presented to the owner, including after a decision.
  // Compare the bound payload, not untrusted refs, and scope by normalized bus.
  const normalizedSpace = space.trim().toUpperCase().replace(/[^A-Z0-9_-]/g, '_') || 'OP';
  const ids = new Set(items.map(item => item.sourceId));
  for (const card of cards) {
    const previous = JSON.parse(card.pendingQuestion!) as { space: string; items: CrownDigestItem[] };
    const previousSpace = previous.space.trim().toUpperCase().replace(/[^A-Z0-9_-]/g, '_') || 'OP';
    if (previousSpace === normalizedSpace && previous.items.some(item => ids.has(item.sourceId))) {
      throw new Error('crown digest source already drafted');
    }
  }
  return ledger.raise({
    title: 'CEO 원문 소화 버스 게시 승인', category: 'irreversible',
    scqa: { s: 'CEO 원문을 소화했습니다', c: '승인된 초안만 버스에 게시합니다', q: '이 초안을 게시합니까?', a: '표시된 초안을 승인하거나 거절합니다' },
    options: [
      { key: 'a', label: '승인', consequence: '표시된 초안을 버스에 게시' },
      { key: 'b', label: '거절', consequence: '게시하지 않음', refuses: true },
    ],
    recommendation: { option: 'a', why: '원문과 초안을 확인한 뒤 승인합니다' },
    raisedBy: { agent: 'COS' }, refs: [ref, ...items.map(i => `bus:${i.sourceId}`)], pendingQuestion: payload,
  });
  } finally { release(); }
}

/**
 * Fail closed: load the persisted decision ourselves, verify the configured trust
 * roots and bind the signed proof to the complete draft and explicit approval.
 * This is a verifier only; it does not itself authorize or perform bus writes.
 */
export function verifyCrownDigestApproval(
  stateRoot: string,
  decisionId: string,
  items: readonly CrownDigestItem[],
  space = 'OP',
): boolean {
  try {
    const ref = crownDigestApprovalRef(items, space);
    const entry = new DecisionLedger({ stateDir: stateRoot }).list({ status: 'decided' }).find((candidate) => candidate.id === decisionId);
    return !!entry && entry.status === 'decided' && entry.choice === 'a' && crownDigestCardRef(entry) === ref &&
      checkHumanApprovalProof(entry, ref, readDecisionTrustRoots(stateRoot)).ok;
  } catch {
    return false;
  }
}

/** Publish only a human-approved, exact draft whose originals still exist on this bus.
 * Stable per-source keys let an interrupted batch resume without adding duplicates. */
export function publishCrownDigest(
  stateRoot: string, decisionId: string, items: readonly CrownDigestItem[], space = 'OP',
): BusPostResult[] {
  if (!verifyCrownDigestApproval(stateRoot, decisionId, items, space)) throw new Error('crown digest approval required');
  const originals = new Map(readBus(stateRoot, space).filter(i => i.type === 'ceo-request').map(i => [i.id, i.body]));
  if (items.some(i => originals.get(i.sourceId) !== i.sourceText)) throw new Error('crown digest source mismatch');
  // Preflight the entire batch before any write; bus enforces the same body limit.
  if (items.some(i => i.text.length > 8000)) throw new Error('crown digest text too long');
  const published = items.map(i => busPost(stateRoot, {
    type: i.kind, from: 'COS', body: i.text, owner: i.target,
    ...(i.kind === 'commitment' ? { doneWhen: i.doneWhen! } : {}),
    refs: [`bus:${i.sourceId}`, `seat:${i.target}`, `decision:${decisionId}`],
    key: `crown-digest-source:${i.sourceId}`,
  }, { space }));
  // The bus is append-only: mark each original by a separate durable decision,
  // only after every digest item has been published. Retrying repairs partial markers.
  for (const i of items) busPost(stateRoot, {
    type: 'decision', from: 'COS', body: 'handled-by COS — 승인된 소화 게시 완료',
    refs: [`bus:${i.sourceId}`, `decision:${decisionId}`],
    key: `crown-digest-handled:${i.sourceId}`,
  }, { space });
  return published;
}
