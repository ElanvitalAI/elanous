// HOST-QUESTION-REMINDS-THEN-SECOND-PERSON-REST-E1 — An answer at any time stops host-question reminders and second-person follow-ups at once
import assert from 'node:assert/strict';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { DecisionLedger } from '../../../decisions/decision-ledger.js';
import { deviceLine, type LineNews } from '../../../device-door/device-line.js';
import { createDeviceList, doorKeys } from '../../../device-door/device-list.js';
import { createDeviceDoor } from '../../../device-door/door.js';
import { createElanousSources } from '../../../device-door/elanous-sources.js';
import { createHostQuestionRemind } from '../../../device-door/host-question-remind.js';
import { ExecRequestRunner } from '../../../exec-requests/runner.js';
import { ExecRequestStore } from '../../../exec-requests/store.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'HOST-QUESTION-REMINDS-THEN-SECOND-PERSON-REST-E1',
    title: 'An answer at any time stops host-question reminders and second-person follow-ups at once',
    async run(ctx) {
      const root = join(ctx.universeRoot, 'host-question-rest-e1');
      mkdirSync(root, { recursive: true });
      const undo: (() => void)[] = [];
      let now = Date.UTC(2026, 11, 30, 6, 0, 0);
      const wait = async (f: () => boolean, what: string) => {
        for (let i = 0; i < 300; i += 1) {
          if (f()) return;
          await Bun.sleep(10);
        }
        throw new Error(`expected ${what}; observed timeout`);
      };

      try {
        const ledger = new DecisionLedger({ stateDir: root });
        const store = new ExecRequestStore(root);
        const runner = new ExecRequestRunner({ root, store, graphs: async () => [], callLLM: async () => '' });
        const devices = createDeviceList(root, () => now);
        const door = createDeviceDoor({
          keys: await doorKeys(root),
          devices,
          now: () => now,
          lookMs: 20,
          root,
          sources: createElanousSources({ runner, ledger, root, configDir: root }),
        });
        undo.push(() => door.close());

        const address = `127.0.0.1:${door.listen('127.0.0.1', 0)}`;
        const connect = async (name: string, may: ('see' | 'say' | 'decide')[], kind: 'phone' | 'lg' = 'phone') => {
          const news: Record<string, unknown>[] = [];
          const line = deviceLine({ address, kind, name, news: (m) => news.push(m as unknown as Record<string, unknown>) });
          undo.push(line.stop);
          await wait(() => news.some((m) => m.k === 'digits'), `digits for ${name}`);
          const digits = (news.find((m) => m.k === 'digits') as { digits: string }).digits;
          const got = door.accept(digits, { may, titles: true, answers: true, shared: kind === 'lg' });
          assert.equal(got.ok, true, `expected ${name} accepted`);
          await wait(() => news.some((m) => m.k === 'welcome'), `welcome for ${name}`);
          return { id: got.ok ? got.id : '', line, news };
        };

        const host1 = await connect('Host Phone', ['see', 'decide'], 'phone');
        const host2 = await connect('Second Person Phone', ['see', 'decide'], 'phone');
        const guestTv = await connect('Living Room TV', ['see'], 'lg');
        const keepAlive = async () => {
          for (const d of [host1, host2, guestTv]) {
            const id = d.line.rule('keep-alive', '0', true);
            await wait(() => d.news.some((m) => (m.k === 'ok' || m.k === 'no') && m.id === id), 'keep-alive');
          }
        };

        // 1. Answer before reminder: no remind and no second-person escalation ever sent.
        const c1 = ledger.raise({
          title: 'Turn on porch lights?',
          category: 'scope',
          scqa: { s: 'Guest arrived', c: 'Lights are off' },
          options: [{ key: 'a', label: 'Yes', consequence: 'Turn lights on' }, { key: 'b', label: 'No', consequence: 'Keep off' }],
          recommendation: { option: 'a', why: 'Guest safety' },
          raisedBy: { agent: 'OP' },
          crossCheckSkipped: 'sim',
        });
        const askKey1 = `d:${c1.id}`;
        await door.look();
        await wait(() => host1.news.some((m) => m.k === 'work' && JSON.stringify(m).includes(askKey1)), 'ask 1 on host1');
        const workMsg1 = host1.news.filter((m) => m.k === 'work').at(-1) as unknown as Extract<LineNews, { k: 'work' }>;
        const item1 = workMsg1.list.find((w) => w.i === askKey1);
        assert.ok(item1?.stamp, 'expected ask 1 stamp');
        now += 15_000;
        const reply1Id = host1.line.rule(askKey1, item1!.stamp!, true);
        await wait(() => host1.news.some((m) => (m.k === 'ok' || m.k === 'no') && m.id === reply1Id), 'answer 1 ok');
        now += 45_000;
        await keepAlive();
        now += 45_000;
        await door.look();
        await Bun.sleep(60);
        const earlyFollowUps = [...host1.news, ...host2.news].filter((m) => (m.k === 'remind' || m.k === 'escalate') && m.i === askKey1);
        assert.equal(earlyFollowUps.length, 0, `expected zero follow-ups after early answer; got ${JSON.stringify(earlyFollowUps)}`);

        // 2. Answer after reminder, before second-person escalation: escalation never fires.
        const c2 = ledger.raise({
          title: 'Play jazz in hallway?',
          category: 'scope',
          scqa: { s: 'Guests waiting', c: 'Hallway is quiet' },
          options: [{ key: 'a', label: 'Yes', consequence: 'Play jazz' }, { key: 'b', label: 'No', consequence: 'Stay quiet' }],
          recommendation: { option: 'a', why: 'Warm welcome' },
          raisedBy: { agent: 'OP' },
          crossCheckSkipped: 'sim',
        });
        const askKey2 = `d:${c2.id}`;
        await keepAlive();
        await door.look();
        await wait(() => host1.news.some((m) => m.k === 'work' && JSON.stringify(m).includes(askKey2)), 'ask 2 on host1');
        now += 35_000;
        await keepAlive();
        await wait(() => [...host1.news, ...host2.news].some((m) => m.k === 'remind' && m.i === askKey2), 'remind for ask 2');
        const workMsg2 = host1.news.filter((m) => m.k === 'work').at(-1) as unknown as Extract<LineNews, { k: 'work' }>;
        const item2 = workMsg2.list.find((w) => w.i === askKey2);
        assert.ok(item2?.stamp, 'expected ask 2 stamp');
        const reply2Id = host1.line.rule(askKey2, item2!.stamp!, true);
        await wait(() => host1.news.some((m) => (m.k === 'ok' || m.k === 'no') && m.id === reply2Id), 'answer 2 ok');
        now += 30_000;
        await keepAlive();
        now += 30_000;
        await door.look();
        await Bun.sleep(60);
        const escalations2 = [...host1.news, ...host2.news].filter((m) => m.k === 'escalate' && m.i === askKey2);
        assert.equal(escalations2.length, 0, `expected zero escalations after mid-stage answer; got ${JSON.stringify(escalations2)}`);

        // 3. Answer after second-person escalation: both fired once, then nothing further.
        const c3 = ledger.raise({
          title: 'Open patio door?',
          category: 'scope',
          scqa: { s: 'Evening breeze', c: 'Patio door is closed' },
          options: [{ key: 'a', label: 'Yes', consequence: 'Open door' }, { key: 'b', label: 'No', consequence: 'Keep closed' }],
          recommendation: { option: 'a', why: 'Fresh air' },
          raisedBy: { agent: 'OP' },
          crossCheckSkipped: 'sim',
        });
        const askKey3 = `d:${c3.id}`;
        await keepAlive();
        await door.look();
        await wait(() => host1.news.some((m) => m.k === 'work' && JSON.stringify(m).includes(askKey3)), 'ask 3 on host1');
        now += 35_000;
        await keepAlive();
        await wait(() => [...host1.news, ...host2.news].some((m) => m.k === 'remind' && m.i === askKey3), 'remind for ask 3');
        now += 35_000;
        await keepAlive();
        await wait(() => [...host1.news, ...host2.news].some((m) => m.k === 'escalate' && m.i === askKey3), 'escalate for ask 3');
        const workMsg3 = host2.news.filter((m) => m.k === 'work').at(-1) as unknown as Extract<LineNews, { k: 'work' }>;
        const item3 = workMsg3.list.find((w) => w.i === askKey3);
        assert.ok(item3?.stamp, 'expected ask 3 stamp');
        const reply3Id = host2.line.rule(askKey3, item3!.stamp!, true);
        await wait(() => host2.news.some((m) => (m.k === 'ok' || m.k === 'no') && m.id === reply3Id), 'answer 3 ok');
        now += 30_000;
        await keepAlive();
        now += 30_000;
        await door.look();
        await Bun.sleep(60);
        const all3 = [...host1.news, ...host2.news].filter((m) => (m.k === 'remind' || m.k === 'escalate') && m.i === askKey3);
        assert.equal(all3.length, 2, `expected exactly one remind and one escalate for ask 3; got ${JSON.stringify(all3)}`);

        // 4. Queued work is cancelled immediately on answer before queue flush.
        const queued: { fn: () => void; cancelled: boolean }[] = [];
        const queuedSent: string[] = [];
        const tracker = createHostQuestionRemind({
          now: () => now,
          remindAfterMs: 1_000,
          escalateAfterMs: 2_000,
          schedule: (fn) => {
            const job = { fn, cancelled: false };
            queued.push(job);
            return () => { job.cancelled = true; };
          },
          sendRemind: (a) => { queuedSent.push(`remind:${a.key}`); },
          sendEscalate: (a) => { queuedSent.push(`escalate:${a.key}`); },
        });
        const q4 = { key: 'q4', title: 'Queued test', reversible: true, can: ['yes', 'no'] as const, as: 'v1' };
        tracker.sync([q4], now);
        tracker.step(now + 1_000, door.deviceList().map((d) => ({ ...d, hash: '0'.repeat(64) })));
        assert.equal(tracker.pendingCount('q4'), 1, 'expected queued remind before answer');
        tracker.cancel('q4');
        assert.equal(tracker.pendingCount('q4'), 0, 'expected queued remind cancelled immediately on answer');
        for (const job of queued) if (!job.cancelled) job.fn();
        assert.deepEqual(queuedSent, [], 'expected no queued follow-up sent after answer');

        // 5. Shared guest TV never received any host-question remind or escalate.
        const tvLeaks = guestTv.news.filter((m) => m.k === 'remind' || m.k === 'escalate');
        assert.equal(tvLeaks.length, 0, `expected zero host-question follow-ups on shared guest TV; got ${JSON.stringify(tvLeaks)}`);

        ctx.recorder.event('host-question-remind-stop', {
          earlyFollowUps: earlyFollowUps.length,
          escalationsAfterRemindAnswer: escalations2.length,
          postEscalateTotal: all3.length,
          queuedSentAfterCancel: queuedSent.length,
          tvLeaks: tvLeaks.length,
        });
        return { ok: true };
      } catch (error) {
        return simWorldFailure(error instanceof Error ? error.stack ?? error.message : String(error));
      } finally {
        for (const stop of undo.reverse()) stop();
      }
    },
  },
];
