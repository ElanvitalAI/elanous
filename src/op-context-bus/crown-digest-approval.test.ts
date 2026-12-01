import { describe, expect, test } from 'bun:test';
import { generateKeyPairSync, sign } from 'node:crypto';
import { mkdtempSync, mkdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { approvalProofPayload } from '../decisions/decision-ledger';
import { crownDigestApprovalRef, crownDigestCardPayload, verifyCrownDigestApproval, publishCrownDigest, raiseCrownDigestCard } from './crown-digest-approval';
import { busPost, readBus } from './bus';
import { buildSeatDigest, dispositions } from './seat-turn';
import { proofWanted } from '../decisions/approval-signer';

const draft = [{ sourceId: 'msg-1', sourceText: '원문', kind: 'decision' as const, target: 'TC', text: '결정' }];

test('raises a real card once for an unchanged source and does not publish without approval', () => {
  const root = mkdtempSync(join(tmpdir(), 'crown-card-'));
  // DecisionLedger resolves Git version metadata from cwd; do not scan the host reflog.
  const previousCwd = process.cwd();
  process.chdir(root);
  try {
  const original = busPost(root, { type: 'ceo-request', from: 'CEO', body: '원문', source: 'test' });
  if (original.kind !== 'posted') throw new Error('missing original');
  const items = [{ ...draft[0]!, sourceId: original.entry.id }];
  expect(() => raiseCrownDigestCard(root, [{ ...items[0]!, sourceText: '변조' }])).toThrow();
  // Reject an unpublishable bus body before a human is asked to approve it.
  expect(() => raiseCrownDigestCard(root, [{ ...items[0]!, text: 'x'.repeat(8_001) }])).toThrow();
  const card = raiseCrownDigestCard(root, items);
  expect(card.status).toBe('open');
  expect(raiseCrownDigestCard(root, items).id).toBe(card.id);
  expect(proofWanted(card, 'a')).toBe(crownDigestApprovalRef(items));
  expect(() => publishCrownDigest(root, card.id, items)).toThrow();
  expect(readBus(root)).toHaveLength(1);
  } finally { process.chdir(previousCwd); }
});

test('publish fails closed, binds originals and resumes without duplicate rows', () => {
  const root = mkdtempSync(join(tmpdir(), 'crown-publish-'));
  mkdirSync(join(root, 'release')); mkdirSync(join(root, 'decisions'));
  const { publicKey, privateKey } = generateKeyPairSync('ed25519');
  writeFileSync(join(root, 'release', 'trust-root.json'), JSON.stringify({ keys: [{ keyId: 'test', publicKey: publicKey.export({ type: 'spki', format: 'pem' }) }] }));
  const original = busPost(root, { type: 'ceo-request', from: 'CEO', body: '원문', source: 'test' });
  if (original.kind !== 'posted') throw new Error('missing original');
  const items = [{ sourceId: original.entry.id, sourceText: '원문', kind: 'commitment' as const, target: 'TC', text: '결정', doneWhen: '검증 완료' }];
  const ref = crownDigestApprovalRef(items);
  expect(proofWanted({ refs: [ref] }, 'a')).toBeNull();
  expect(proofWanted({ refs: [ref], pendingQuestion: crownDigestCardPayload(items) }, 'a')).toBe(ref);
  expect(proofWanted({ refs: [ref], pendingQuestion: crownDigestCardPayload([{ ...items[0]!, text: '변조' }]) }, 'a')).toBeNull();
  expect(proofWanted({ refs: [ref] }, 'b')).toBeNull();
  expect(() => publishCrownDigest(root, 'D-test', items)).toThrow();
  const id = 'D-test', raisedAt = '2026-01-01T00:00:00.000Z';
  const by = { kind: 'human', via: 'telegram', platformUserId: '123' };
  const sig = sign(null, Buffer.from(approvalProofPayload({ ref, cardId: id, raisedAt, choice: 'a', via: by.via, platformUserId: by.platformUserId })), privateKey).toString('hex');
  const raised = { type: 'raised', entry: { id, status: 'open', raisedAt, refs: [ref], pendingQuestion: crownDigestCardPayload(items), history: [], options: [{ key: 'a' }, { key: 'b' }] } };
  const decided = { type: 'decided', id, choice: 'a', by, proof: { keyId: 'test', sig } };
  writeFileSync(join(root, 'decisions', 'decisions.jsonl'), [raised, decided].map(value => JSON.stringify(value)).join('\n') + '\n');
  expect(publishCrownDigest(root, id, items)[0]?.kind).toBe('posted');
  expect(publishCrownDigest(root, id, items)[0]?.kind).toBe('duplicate');
  const bus = readBus(root);
  expect(bus).toHaveLength(3);
  expect(bus[2]?.body).toContain('handled-by COS');
  expect(bus[2]?.refs).toContain(`bus:${original.entry.id}`);
  expect(dispositions(bus).get(original.entry.id)?.handled).toBe(true);
  expect(bus[1]?.refs).toContain('seat:TC');
  expect(bus[1]?.body).toBe(items[0]!.text);
  expect(bus[1]?.owner).toBe(items[0]!.target);
  expect(bus[1]?.doneWhen).toBe(items[0]!.doneWhen);
});

test('one proof covers three originals, publishes once per target and cannot authorize another space', () => {
  const root = mkdtempSync(join(tmpdir(), 'crown-three-'));
  mkdirSync(join(root, 'release')); mkdirSync(join(root, 'decisions'));
  const { publicKey, privateKey } = generateKeyPairSync('ed25519');
  writeFileSync(join(root, 'release', 'trust-root.json'), JSON.stringify({ keys: [{ keyId: 'test', publicKey: publicKey.export({ type: 'spki', format: 'pem' }) }] }));
  const items = ['TC', 'MK', 'UX'].map((target, index) => {
    const sourceText = `원문 ${index}`;
    const result = busPost(root, { type: 'ceo-request', from: 'CEO', body: sourceText, source: 'test' });
    if (result.kind !== 'posted') throw new Error('missing original');
    return { sourceId: result.entry.id, sourceText, kind: index === 0 ? 'decision' as const : 'commitment' as const, target, text: `소화 ${index}`, ...(index === 0 ? {} : { doneWhen: `완료 ${index}` }) };
  });
  expect(() => publishCrownDigest(root, 'D-three', items)).toThrow();
  expect(readBus(root)).toHaveLength(3);
  const id = 'D-three', raisedAt = '2026-01-01T00:00:00.000Z';
  const by = { kind: 'human', via: 'telegram', platformUserId: '123' };
  const ref = crownDigestApprovalRef(items);
  const sig = sign(null, Buffer.from(approvalProofPayload({ ref, cardId: id, raisedAt, choice: 'a', via: by.via, platformUserId: by.platformUserId })), privateKey).toString('hex');
  const raised = { type: 'raised', entry: { id, status: 'open', raisedAt, refs: [ref], pendingQuestion: crownDigestCardPayload(items), history: [], options: [{ key: 'a' }, { key: 'b' }] } };
  const decided = { type: 'decided', id, choice: 'a', by, proof: { keyId: 'test', sig } };
  writeFileSync(join(root, 'decisions', 'decisions.jsonl'), [raised, decided].map(value => JSON.stringify(value)).join('\n') + '\n');
  expect(verifyCrownDigestApproval(root, id, items, 'OTHER')).toBe(false);
  expect(() => publishCrownDigest(root, id, items, 'OTHER')).toThrow();
  expect(publishCrownDigest(root, id, items).map(r => r.kind)).toEqual(['posted', 'posted', 'posted']);
  expect(publishCrownDigest(root, id, items).map(r => r.kind)).toEqual(['duplicate', 'duplicate', 'duplicate']);
  const bus = readBus(root);
  expect(bus).toHaveLength(9);
  expect(items.every(i => bus.some(row => row.body.includes('handled-by COS') && row.refs?.includes(`bus:${i.sourceId}`)))).toBe(true);
  expect(items.every(i => dispositions(bus).get(i.sourceId)?.handled)).toBe(true);
  for (const item of items) {
    const digest = buildSeatDigest(bus, null, { seat: item.target, now: Date.now() });
    expect(digest.counts.todo).toBe(1);
    expect(digest.text).toContain(item.text);
  }
});

describe('crown digest approval', () => {
  test('requires a trusted human proof bound to exact source and target', () => {
    const root = mkdtempSync(join(tmpdir(), 'crown-proof-'));
    mkdirSync(join(root, 'release')); mkdirSync(join(root, 'decisions'));
    const { publicKey, privateKey } = generateKeyPairSync('ed25519');
    writeFileSync(join(root, 'release', 'trust-root.json'), JSON.stringify({ keys: [{ keyId: 'test', publicKey: publicKey.export({ type: 'spki', format: 'pem' }) }] }));
    const id = 'D-test'; const raisedAt = '2026-01-01T00:00:00.000Z';
    const by = { kind: 'human', via: 'telegram', platformUserId: '123' };
    const sig = sign(null, Buffer.from(approvalProofPayload({ ref: crownDigestApprovalRef(draft), cardId: id, raisedAt, choice: 'a', via: by.via, platformUserId: by.platformUserId })), privateKey).toString('hex');
    const raised = { type: 'raised', entry: { id, status: 'open', raisedAt, refs: [crownDigestApprovalRef(draft)], pendingQuestion: crownDigestCardPayload(draft), history: [], options: [{ key: 'a' }, { key: 'b' }] } };
    const decided = { type: 'decided', id, choice: 'a', by, proof: { keyId: 'test', sig } };
    const path = join(root, 'decisions', 'decisions.jsonl');
    writeFileSync(path, JSON.stringify(raised) + '\n');
    expect(verifyCrownDigestApproval(root, id, draft)).toBe(false);
    writeFileSync(path, [raised, decided].map(value => JSON.stringify(value)).join('\n') + '\n');
    expect(verifyCrownDigestApproval(root, id, draft)).toBe(true);
    expect(verifyCrownDigestApproval(root, id, [{ ...draft[0]!, target: 'OP' }])).toBe(false);
    expect(verifyCrownDigestApproval(root, id, [{ ...draft[0]!, sourceText: '변조' }])).toBe(false);
    expect(verifyCrownDigestApproval(root, id, [draft[0]!, draft[0]!])).toBe(false);
    expect(verifyCrownDigestApproval(root, 'other', draft)).toBe(false);
  });
});
