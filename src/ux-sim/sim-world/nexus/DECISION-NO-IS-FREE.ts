import assert from 'node:assert/strict';
import { DecisionLedger, type DecisionOption } from '../../../decisions/decision-ledger.js';
import { handleDecisions } from '../../../nexus/api/decisions-route.js';
import { roomsDecisions } from '../../../rooms/room-decisions.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const PAGE = 'Mozilla/5.0 (iPhone; CPU iPhone OS 27_2 like Mac OS X) Mobile/15E148', APP = 'Elanous/5 CFNetwork/3860 Darwin/27.2.0', COMPUTER = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) Safari/605.1.15';
/** Made up: the callers. The ledger, the route and the gate of a room are the real ones. */
export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'DECISION-NO-IS-FREE',
  title: 'The refusal a card names always goes through from a phone; a choice that cannot be taken back needs the finger; a card that names none says so',
  async run(ctx) {
    try {
      const ledger = new DecisionLedger({ stateDir: ctx.universeRoot, resolveVersion: () => ({ released: null, dev: null, codename: null }) as never, postDecisionNotice: () => 0 });
      const card = (title: string, options: DecisionOption[], category: 'money' | 'other' = 'money') => ledger.raise({ title, category, scqa: { s: '상황', c: '문제' }, options,
        recommendation: { skipped: true, reason: '사람 판단' }, raisedBy: { agent: 'scene' }, crossCheckSkipped: 'scene' }).id;
      const YES = { key: 'a', label: '승인', consequence: '한다' }, NO = { key: 'b', label: '보류', consequence: '안 한다' };
      const say = async (id: string, choice: string, agent: string, more: object = {}) => {
        const answer = await handleDecisions(new Request(`http://x/v1/decisions/${id}/decide`, { method: 'POST', headers: { 'user-agent': agent }, body: JSON.stringify({ choice, ...more }) }), { ledger, authorize: () => true, ownerProof: () => true, signer: null });
        return { status: answer.status, body: await answer.json() as { error?: string; code?: string; confirmToken?: string } };
      };
      const open = (id: string) => ledger.show(id).status === 'open';

      // The card names its refusal, in whatever words: a page and an app of a phone may give it, at once.
      for (const agent of [PAGE, APP]) { const id = card('이번 달 요금', [YES, { ...NO, refuses: true }]); assert.equal((await say(id, 'b', agent)).status, 200); assert.equal(ledger.show(id).choice, 'b'); }
      // The other choice needs the finger, and then the second question every irreversible card asks.
      const pay = card('이번 달 요금', [YES, { ...NO, refuses: true }]);
      assert.deepEqual([(await say(pay, 'a', PAGE)).body.error, (await say(pay, 'a', PAGE, { owner: 'checked' })).status], ['finger-needed', 403]);
      const old = await say(pay, 'a', APP); assert.deepEqual([old.status, old.body.code], [422, 'finger-needed']); assert.ok(!old.body.error!.includes('거절도')); assert.ok(open(pay));
      const asked = await say(pay, 'a', APP, { owner: 'checked' }); assert.equal(asked.status, 428); assert.ok(open(pay));
      assert.equal((await say(pay, 'a', APP, { owner: 'checked', confirmToken: asked.body.confirmToken })).status, 200); assert.equal(ledger.show(pay).choice, 'a');

      // No mark: the label «거절» alone is not believed, and the person hears that a no is asked for too.
      const bare = card('이번 달 요금', [YES, { ...NO, label: '거절' }]);
      assert.deepEqual([(await say(bare, 'b', PAGE)).status, (await say(bare, 'b', PAGE)).body.error], [403, 'finger-needed-both-ways']);
      const app = await say(bare, 'b', APP); assert.deepEqual([app.status, app.body.code], [422, 'finger-needed']); assert.ok(app.body.error!.startsWith('거절도 확인이 필요한 질문이에요')); assert.ok(open(bare));
      assert.equal((await say(bare, 'b', COMPUTER)).status, 428, 'a computer asks twice, as before');
      // Words of danger in the title of an ordinary card follow the same rule; a harmless card is free.
      const words = card('오래된 파일을 지울까요?', [YES, { ...NO, refuses: true }], 'other'); assert.equal((await say(words, 'a', PAGE)).status, 403); assert.equal((await say(words, 'b', PAGE)).status, 200);
      assert.equal((await say(card('어느 색?', [YES, NO], 'other'), 'a', PAGE)).status, 200);

      // The same card in a room, and nobody can mark every choice as the refusal.
      const gate = roomsDecisions(ledger), inRoom = (ref: string, key: string) => gate.needsFinger!({ decisionRef: ref } as never, { key, label: '' });
      const again = card('이번 달 요금', [YES, { ...NO, refuses: true }]);
      assert.deepEqual([inRoom(again, 'a'), inRoom(again, 'b'), inRoom(bare, 'b')], ['choice', false, 'every-choice']);
      assert.throws(() => card('x', [{ ...YES, refuses: true }, { ...NO, refuses: true }]), /not every option/);
      return { ok: true } as const;
    } catch (error) { return simWorldFailure(error instanceof Error ? error.stack ?? error.message : String(error)); }
  },
}];
