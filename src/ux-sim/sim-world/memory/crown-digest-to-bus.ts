// Memory-world scene: real COS supervisor, queue, decision proof and bus; only model and human are simulated.
import { generateKeyPairSync, sign } from 'node:crypto';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { loadCard } from '../../../loop-agent/card.js';
import { fileAgentMemory } from '../../../loop-agent/memory.js';
import { supervisorTick } from '../../../loop-agent/v3/supervisor.js';
import { createMailQueueBody, liveMailQueueDeps } from '../../../loop-agent/v3/mail-queue-kind.js';
import { MsgStore } from '../../../msg/msg-store.js';
import { DecisionLedger, approvalProofPayload } from '../../../decisions/decision-ledger.js';
import { DecisionCardService } from '../../../decisions/decision-cards.js';
import { busPost, readBus } from '../../../op-context-bus/bus.js';
import { crownDigestApprovalRef, type CrownDigestItem } from '../../../op-context-bus/crown-digest-approval.js';
import { dispositions, seatBusDigest } from '../../../op-context-bus/seat-turn.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: SimWorldScenario[] = [{
  id: 'ME6-CROWN-DIGEST-TO-BUS',
  title: 'COS 원문 3 → 초안 1 → 시험 승인 1 → 원문별 게시·handled-by, 재초안·무승인 게시 0',
  async run(ctx) {
    const root = ctx.universeRoot;
    const stateRoot = join(root, 'state');
    mkdirSync(join(stateRoot, 'release'), { recursive: true });
    const storePath = join(root, 'messages.db');
    const store = new MsgStore(storePath);
    const errors: string[] = [];
    const check = (condition: boolean, detail: string) => { if (!condition) errors.push(detail); };
    try {
      const { publicKey, privateKey } = generateKeyPairSync('ed25519');
      writeFileSync(join(stateRoot, 'release', 'trust-root.json'), JSON.stringify({ keys: [{ keyId: 'sim', publicKey: publicKey.export({ type: 'spki', format: 'pem' }) }] }));
      const originals: CrownDigestItem[] = ['TC', 'MK', 'UX'].map((target, i) => {
        const sourceText = `대표 원문 ${i + 1}`;
        const posted = busPost(stateRoot, { type: 'ceo-request', from: 'CEO', body: sourceText, source: 'sim' });
        if (posted.kind !== 'posted') throw new Error('original not posted');
        return { sourceId: posted.entry.id, sourceText, kind: i === 0 ? 'decision' : 'commitment', target, text: `소화 ${i + 1}`, ...(i ? { doneWhen: `완료 ${i + 1}` } : {}) };
      });
      const card = loadCard('steward-mail');
      const env = { stateRoot, card };
      let modelCalls = 0;
      const live = liveMailQueueDeps(env, { storePath });
      const body = createMailQueueBody(env, { ...live, stewardTick: async () => 'simulated inherited tick', recommend: async () => {
        modelCalls++;
        return JSON.stringify(originals.map(({ sourceText: _sourceText, ...draft }) => draft));
      } });
      const ports = { memory: fileAgentMemory(stateRoot, card.id, card.supervisor), post: () => 1, beat: () => {} };
      const tick = () => supervisorTick(card, body, ports, new Date());
      await tick();
      const ledger = new DecisionLedger({ stateDir: stateRoot });
      const cards = () => ledger.list({ status: 'all' }).filter(c => c.refs?.includes(crownDigestApprovalRef(originals)));
      check(cards().length === 1, `draft cards=${cards().length}, expected 1`);
      const decision = cards()[0];
      if (!decision) throw new Error('no draft card');
      const payload = JSON.parse(decision.pendingQuestion!) as { items: CrownDigestItem[] };
      check(JSON.stringify(payload.items) === JSON.stringify(originals), 'draft differs from originals');
      // In-memory transport and ephemeral key: execute the real card handler without external publication.
      const service = new DecisionCardService({ ledger, ownerIds: ['sim'], pendingQuestions: () => ({ ok: true, questions: [] }),
        transport: { platform: 'telegram', ownerChats: async () => ['sim'], send: async chat => ({ chat, message: 'sim' }), edit: async () => {}, notify: async () => {} },
        signer: binding => ({ ok: true, proof: { keyId: 'sim', sig: sign(null, Buffer.from(approvalProofPayload(binding)), privateKey).toString('hex') } }),
      });
      await service.tick();
      check((await service.tap('intruder', `dec:${decision.id}:a:ok`)).kind === 'refused', 'non-owner tap not refused');
      check((await service.tap('sim', `dec:${decision.id}:a`)).kind === 'confirm', 'approval did not request confirmation');
      await service.tick();
      check(readBus(stateRoot).length === 3 && ledger.show(decision.id).status === 'open', 'unapproved publication occurred');
      await tick();
      check(modelCalls === 1 && cards().length === 1, `redraft before approval: modelCalls=${modelCalls}, cards=${cards().length}`);
      const approved = await service.tap('sim', `dec:${decision.id}:a:ok`);
      check(approved.kind === 'decided' && !approved.toast.includes('실패'), `approval failed: ${approved.kind}`);
      check(readBus(stateRoot).length === 9, 'approval did not automatically publish exactly 6 rows');
      await service.tick();
      check(readBus(stateRoot).length === 9, 'automatic retry duplicated bus rows');
      await tick();
      check(modelCalls === 1 && cards().length === 1, `redraft after approval: modelCalls=${modelCalls}, cards=${cards().length}`);
      const bus = readBus(stateRoot);
      check(bus.length === 9, `bus rows=${bus.length}, expected 9`);
      for (const item of originals) {
        const rows = bus.filter(row => row.from === 'COS' && row.type === item.kind && row.body === item.text && row.owner === item.target && row.refs.includes(`bus:${item.sourceId}`));
        const markers = bus.filter(row => row.from === 'COS' && row.body.includes('handled-by COS') && row.refs.includes(`bus:${item.sourceId}`));
        check(rows.length === 1, `digest to ${item.target}=${rows.length}, expected 1`);
        check(markers.length === 1 && dispositions(bus).get(item.sourceId)?.handled === true, `handled-by for ${item.target}=${markers.length}`);
        const digest = seatBusDigest(stateRoot, { seat: item.target, now: Date.now(), view: 'addressed' });
        check(digest.counts.todo === 1 && !!digest.text?.includes(item.text) && !!digest.text?.includes(`bus:${item.sourceId}`), `coordinator digest ${item.target}: ${JSON.stringify(digest.counts)}`);
      }
      return errors.length ? { ok: false, reason: 'crown-digest-contract', diff: errors.join('; ') } : { ok: true };
    } finally { store.close(); }
  },
}];
