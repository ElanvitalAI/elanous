// Simulates the real COS queue/supervisor and bus/decision ledgers; only the model and inherited tick are deterministic ports.
import { expect, test } from 'bun:test';
import { generateKeyPairSync, sign } from 'node:crypto';
import { appendFileSync, mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { loadCard } from '../loop-agent/card.js';
import { fileAgentMemory } from '../loop-agent/memory.js';
import { supervisorTick } from '../loop-agent/v3/supervisor.js';
import { createMailQueueBody, liveMailQueueDeps } from '../loop-agent/v3/mail-queue-kind.js';
import { MsgStore } from '../msg/msg-store.js';
import { DecisionLedger, approvalProofPayload } from '../decisions/decision-ledger.js';
import { busPost, readBus } from './bus.js';
import { publishCrownDigest, crownDigestApprovalRef, type CrownDigestItem } from './crown-digest-approval.js';
import { dispositions } from './seat-turn.js';

test('real COS tick drafts three originals, needs signed approval, and retries idempotently', async () => {
  const root = mkdtempSync(join(tmpdir(), 'crown-queue-sim-'));
  const stateRoot = join(root, 'state');
  mkdirSync(join(stateRoot, 'release'), { recursive: true });
  const store = new MsgStore(join(root, 'messages.db'));
  try {
    const { publicKey, privateKey } = generateKeyPairSync('ed25519');
    writeFileSync(join(stateRoot, 'release', 'trust-root.json'), JSON.stringify({ keys: [{ keyId: 'sim', publicKey: publicKey.export({ type: 'spki', format: 'pem' }) }] }));
    const originals = ['TC', 'MK', 'UX'].map((target, i) => {
      const sourceText = `대표 원문 ${i + 1}`;
      const posted = busPost(stateRoot, { type: 'ceo-request', from: 'CEO', body: sourceText, source: 'sim' });
      if (posted.kind !== 'posted') throw new Error('original not posted');
      return { sourceId: posted.entry.id, sourceText, kind: i === 0 ? 'decision' as const : 'commitment' as const, target, text: `소화 ${i + 1}`, ...(i ? { doneWhen: `완료 ${i + 1}` } : {}) };
    });
    const card = loadCard('steward-mail');
    const env = { stateRoot, card };
    let modelCalls = 0;
    const live = liveMailQueueDeps(env, { storePath: join(root, 'messages.db') });
    const raiseCrownDraft = (items: Parameters<NonNullable<typeof live.raiseCrownDraft>>[0], space: string) => {
      // The real ledger resolves Git metadata from cwd; isolate only its synchronous call.
      const previousCwd = process.cwd();
      process.chdir(root);
      try { return live.raiseCrownDraft!(items, space); }
      finally { process.chdir(previousCwd); }
    };
    const body = createMailQueueBody(env, { ...live, raiseCrownDraft, stewardTick: async () => 'simulated inherited tick', recommend: async () => {
      modelCalls++;
      return JSON.stringify(originals.map(({ sourceText: _sourceText, ...draft }) => draft));
    } });
    const ports = { memory: fileAgentMemory(stateRoot, card.id, card.supervisor), post: () => 1, beat: () => {} };
    const tick = () => supervisorTick(card, body, ports, new Date());
    await tick();
    const ledger = new DecisionLedger({ stateDir: stateRoot });
    const cards = ledger.list({ status: 'all' }).filter(c => c.refs?.includes(crownDigestApprovalRef(originals)));
    expect(cards).toHaveLength(1);
    const decision = cards[0]!;
    if (!decision.raisedAt) throw new Error('draft card missing raisedAt');
    const payload = JSON.parse(decision.pendingQuestion!) as { items: CrownDigestItem[] };
    expect(payload.items).toEqual(originals);
    expect(() => publishCrownDigest(stateRoot, decision.id, payload.items)).toThrow();
    expect(readBus(stateRoot)).toHaveLength(3);
    await tick();
    expect(modelCalls).toBe(1);
    expect(ledger.list({ status: 'all' }).filter(c => c.refs?.includes(crownDigestApprovalRef(originals)))).toHaveLength(1);

    // Synthetic test-only human proof over the actual persisted card, not a real approval.
    const by = { kind: 'human', via: 'telegram', platformUserId: 'sim' };
    const ref = crownDigestApprovalRef(payload.items);
    const sig = sign(null, Buffer.from(approvalProofPayload({ ref, cardId: decision.id, raisedAt: decision.raisedAt, choice: 'a', via: by.via, platformUserId: by.platformUserId })), privateKey).toString('hex');
    appendFileSync(join(stateRoot, 'decisions', 'decisions.jsonl'), JSON.stringify({ type: 'decided', id: decision.id, choice: 'a', by, proof: { keyId: 'sim', sig } }) + '\n');
    expect(() => publishCrownDigest(stateRoot, decision.id, [{ ...payload.items[0]!, target: 'OP' }, ...payload.items.slice(1)])).toThrow();
    expect(publishCrownDigest(stateRoot, decision.id, payload.items).map(r => r.kind)).toEqual(['posted', 'posted', 'posted']);
    expect(publishCrownDigest(stateRoot, decision.id, payload.items).map(r => r.kind)).toEqual(['duplicate', 'duplicate', 'duplicate']);
    await tick();
    expect(modelCalls).toBe(1);
    const bus = readBus(stateRoot);
    expect(bus).toHaveLength(9);
    for (const item of originals) {
      expect(bus.filter(row => row.from === 'COS' && row.body === item.text && row.owner === item.target && row.refs.includes(`bus:${item.sourceId}`))).toHaveLength(1);
      expect(dispositions(bus).get(item.sourceId)?.handled).toBe(true);
    }
  } finally { store.close(); }
});
