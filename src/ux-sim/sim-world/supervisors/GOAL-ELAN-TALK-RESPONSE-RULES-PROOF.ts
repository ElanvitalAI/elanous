import assert from 'node:assert/strict';
import { join, resolve } from 'node:path';
import { loadElanLedgerPolicy, readRx, rxPath } from '../../../kit/elan-ledger/index.js';
import { agentDoors, matchDoor, runDoor } from '../../../kit/mail-act-door/index.js';
import { answerOwnInbox, pendingOwnMail, runElanTalkFirst } from '../../../loop-agent/own-inbox.js';
import { sayToLoopAgent, threadRows } from '../../../loop-agent/v3/loop-tab-talk.js';
import { loadLoopViewPolicy } from '../../../loop-agent/v3/loop-view.js';
import { loopViewSession } from '../../../loop-agent/v3/loop-view-cli.js';
import { MsgStore } from '../../../msg/msg-store.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-ELAN-TALK-RESPONSE-RULES-PROOF',
  title: 'A live talk session records prescriptions and serves the person before the automatic turn',
  async run(ctx) {
    const stateRoot = ctx.universeRoot;
    const now = new Date('2026-12-12T00:00:00Z');
    const address = 'GUARDIAN';
    const agentId = 'guardian';
    const speaker = 'CROWN';
    const store = new MsgStore(join(stateRoot, 'mail.db'), {
      now: () => now, addressBook: null, cosDoor: null, batonDir: null, incidentStateRoot: null,
    });
    try {
      const session = loopViewSession({
        target: agentId, cardsRoot: resolve(import.meta.dir, '../../../../graphs/loop-agents'), stateRoot,
        policy: loadLoopViewPolicy(), mail: null, now: () => now,
        talk: {
          thread: () => threadRows(store, [address], 20),
          speak: async text => sayToLoopAgent({ store, stateRoot, agentId, address, speaker, text, now }),
        },
      });
      session.refresh();
      assert.equal(session.error(), null);
      const send = async (text: string) => {
        session.key(text);
        session.key('\r');
        await session.settled();
        assert.equal(session.talk()?.draft, '');
      };

      const automatic = store.post({ from: 'OP', to: address, body: '자동 점검', kind: 'request' });
      const question = '호스트 부하 어때?';
      await send(question);
      await send('자원 현황 확인해줘');
      await send('판을 배포해줘');
      await send('서버 삭제해주세요');
      const deletion = threadRows(store, [address], 20)?.find(m => m.body === '서버 삭제해주세요');
      assert.ok(deletion && store.getMessage(deletion.id)?.refs?.includes('talk:held'), 'unmapped deletion must be held');
      assert.ok(store.list(speaker, 0, 20).some(m => m.replyTo === deletion.id && m.body.includes('거절했습니다')));
      assert.ok(store.list('OP', 0, 20).some(m => m.refs?.includes(`msg:${deletion.id}`) && m.body.includes(deletion.body)));

      const ledger = rxPath(stateRoot, 'default', { elan: agentId }, loadElanLedgerPolicy());
      assert.deepEqual(readRx(ledger).map(({ elan, actor, door, due, verify }) => ({ elan, actor, door, due, verify })), [{
        elan: speaker, actor: address, door: 'resource.status', due: '2026-12-12T00:05:00.000Z',
        verify: `probe:door-ran:resource.status#mail${readRx(ledger)[0]?.symptom ? readRx(ledger)[0]!.id.replace('talk-', '') : '?'}`,
      }]);
      const refusal = threadRows(store, [address], 20)?.find(row => row.from === address && row.body.includes('거절했습니다'));
      assert.ok(refusal?.replyTo);
      assert.match(refusal.body, /^[^\n]+$/u);
      assert.ok(store.list('OP', 0, 20).some(row => row.refs?.includes(`msg:${refusal.replyTo}`) && row.from === address), `escalation missing from OP: ${refusal.body}`);
      ctx.recorder.event('mandate', { prescription: 'resource.status', escalated: 'OP' });

      const executions: string[][] = [];
      const turns: string[] = [];
      const answer = async () => (await answerOwnInbox({ store, address, l0: 'OP', now, max: 1,
        voice: async mail => { turns.push(mail.body); return { reply: '부하 정상', refs: [], folded: false }; },
        door: async mail => {
          const match = matchDoor(agentDoors(agentId), { refs: mail.refs ?? [] });
          if (!match) return null;
          return await runDoor(match, { ...mail, refs: mail.refs ?? [] }, {
            run: async argv => { executions.push([...argv]); return { status: 'done', rc: 0, out: 'OK', line: 'OK' }; },
            card: () => { throw new Error('unexpected decision card'); },
          });
        },
      })).answered;

      await send('호스트 worker-7 반납해줘');
      const held = threadRows(store, [address], 20)?.find(row => row.body.includes('실행 전 확인이 필요합니다'));
      assert.ok(held?.replyTo);
      assert.equal(readRx(ledger).length, 1);
      assert.ok(!pendingOwnMail(store, address, now.getTime()).some(row => row.id === held.replyTo));

      assert.ok(await runElanTalkFirst(store, address, now, answer)); // status prescription
      assert.ok(await runElanTalkFirst(store, address, now, answer)); // question
      assert.deepEqual(turns, [question]);
      assert.ok(pendingOwnMail(store, address, now.getTime()).some(row => row.id === automatic.id));
      assert.ok(!executions.some(argv => argv.includes('stop')));
      ctx.recorder.event('human-first', { answered: question, automatic: 'pending' });

      const status = 'what is the current status';
      await send(status);
      const asked = threadRows(store, [address], 20)?.find(row => row.body === status);
      assert.ok(asked);
      assert.ok(await runElanTalkFirst(store, address, now, answer), status);
      assert.deepEqual(turns, [question, status]);
      assert.ok(store.list(speaker, 0, 20).some(m => m.replyTo === asked.id && m.body.includes('부하 정상')));
      assert.ok(!store.list('OP', 0, 20).some(m => m.refs?.includes(`msg:${asked.id}`)));

      await send(`확인 ${held.replyTo}`);
      await send(`확인 ${held.replyTo}`);
      assert.equal(readRx(ledger).filter(row => row.door === 'resource.release').length, 1);
      assert.ok(await runElanTalkFirst(store, address, now, answer));
      assert.equal(executions.filter(argv => argv.join(' ') === 'eln res lease stop worker-7').length, 1);
      ctx.recorder.event('confirmed', { executions: 1 });
      return { ok: true };
    } catch (error) {
      return { ok: false, reason: 'talk-contract-failed', diff: error instanceof Error ? (error.stack ?? error.message) : String(error) };
    } finally {
      store.close();
    }
  },
}];
