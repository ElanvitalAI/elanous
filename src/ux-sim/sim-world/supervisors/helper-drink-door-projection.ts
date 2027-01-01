// ELAN-ASK-RUN-8481EEF9-5C1F-4610-A82B-2454741A8994-1 — HELPER-DRINK-DOOR-PROJECTION — Open drink projection excludes refusals
import assert from 'node:assert/strict';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { createTrial, trialAnswer } from '../../../../scripts/device-door/trial.js';
import { deviceLine, type LineNews } from '../../../device-door/device-line.js';
import { createDeviceDoor } from '../../../device-door/door.js';
import { openDrinksList } from '../../../device-door/drinks-list.js';
import { createElanousSources } from '../../../device-door/elanous-sources.js';
import { doorKeys } from '../../../device-door/device-list.js';
import { ExecRequestRunner } from '../../../exec-requests/runner.js';
import { ExecRequestStore } from '../../../exec-requests/store.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'HELPER-DRINK-DOOR-PROJECTION',
    title: 'Open drink projection excludes refusals',
    async run(ctx) {
      const root = join(ctx.universeRoot, 'drink-door');
      mkdirSync(root, { recursive: true });
      const undo: (() => void)[] = [];

      try {
        // not-policy: 600 polls of 10 ms bound a local asynchronous journey.
        const wait = async <T>(f: () => T | undefined | false, what: string): Promise<T> => {
          for (let n = 0; n < 600; n++) {
            const v = f();
            if (v) return v;
            await Bun.sleep(10);
          }
          throw new Error(`expected ${what}; observed timeout`);
        }; // wait-reason: real sockets, runner, and graph approvals run asynchronously

        const trial = await createTrial(root, 15);
        trial.door.close();
        const askGraph = trial.graphs[0]!;
        const runner = new ExecRequestRunner({
          root,
          store: new ExecRequestStore(root),
          callLLM: trialAnswer,
          graphs: async () => [askGraph],
          plan: async () => [{ seat: 'COO', title: '음료 준비', graphId: askGraph.id, inputs: {} }],
        });
        const sources = createElanousSources({
          runner,
          ledger: trial.ledger,
          root,
          configDir: root,
        });
        // not-policy: poll the local door quickly in this simulation.
        const door = createDeviceDoor({ root, keys: await doorKeys(root), devices: trial.devices, lookMs: 15, sources });
        undo.push(() => door.close());
        const address = `127.0.0.1:${door.listen('127.0.0.1', 0)}`;

        const joinDevice = async (name: string, kind: 'ipad' | 'watch', decide: boolean) => {
          const news: LineNews[] = [];
          const line = deviceLine({ address, kind, name, news: (m) => news.push(m) });
          undo.push(line.stop);
          const code = await wait(() => news.find((m) => m.k === 'digits'), `${name} joining digits`);
          const accepted = door.accept(code.digits, { may: decide ? ['see', 'say', 'decide'] : ['see', 'say'], titles: true, answers: true });
          assert.equal(accepted.ok, true, `expected ${name} pairing accepted; observed ${JSON.stringify(accepted)}`);
          await wait(() => news.find((m) => m.k === 'welcome'), `${name} welcome`);
          const list = () => news.filter((m): m is Extract<LineNews, { k: 'work' }> => m.k === 'work').at(-1)?.list ?? [];
          return { line, news, list };
        };

        const windowGuest = await joinDevice('창가', 'ipad', false);
        const terraceGuest = await joinDevice('테라스', 'ipad', false);
        const host = await joinDevice('손목', 'watch', true);

        const submitDrink = async (guest: Awaited<ReturnType<typeof joinDevice>>, text: string, label: string) => {
          const id = guest.line.say(text);
          const ok = await wait(
            () => guest.news.find((m): m is Extract<LineNews, { k: 'ok' | 'no' }> => m.k === 'ok' && m.id === id),
            `${label} accepted`,
          );
          const workId = ok?.i;
          if (!workId) throw new Error(`${label} accepted without a work id`);
          const q = await wait(
            () => host.list().find((w) => w.parent === workId && w.s === 'ask'),
            `host receives ${label} question`,
          );
          const requestedAt = Date.parse(runner.store.get(workId)!.createdAt);
          return { workId, q, requestedAt };
        };

        const first = await submitDrink(windowGuest, '커피 두 잔 주세요', 'window coffee');
        await Bun.sleep(5); // wait-reason: distinct millisecond timestamps in ExecRequestStore
        const second = await submitDrink(terraceGuest, 'two coffees please', 'terrace coffee');
        await Bun.sleep(5); // wait-reason: distinct millisecond timestamps in ExecRequestStore
        const third = await submitDrink(windowGuest, '주스 하나랑 차 두 잔 주세요', 'window juice and tea');

        assert.ok(
          first.requestedAt < second.requestedAt && second.requestedAt < third.requestedAt,
          `expected strictly increasing timestamps, got ${first.requestedAt}, ${second.requestedAt}, ${third.requestedAt}`,
        );

        const beforeRefusal = await door.openDrinks();
        ctx.recorder.event('open-drinks-before-refusal', { count: beforeRefusal.length });
        assert.deepEqual(
          beforeRefusal,
          [
            { key: first.q.i, kind: '커피', cups: 2, place: '창가', requestedAt: first.requestedAt },
            { key: second.q.i, kind: '커피', cups: 2, place: '테라스', requestedAt: second.requestedAt },
            { key: third.q.i, kind: '주스', cups: 1, place: '창가', requestedAt: third.requestedAt },
            { key: third.q.i, kind: '차', cups: 2, place: '창가', requestedAt: third.requestedAt },
          ],
          'U1: expected door openDrinks to return open drink questions oldest first with kind, cups, place, and request time',
        );

        // Host refuses the terrace drink through the real door and real graph-approval refusal handling
        host.line.rule(second.q.i, second.q.stamp!, false);
        await wait(
          () => !host.list().some((w) => w.i === second.q.i && w.s === 'ask'),
          'host refusal removes terrace drink question',
        );

        const afterRefusal = await door.openDrinks();
        ctx.recorder.event('open-drinks-after-refusal', { count: afterRefusal.length });
        assert.deepEqual(
          afterRefusal,
          [
            { key: first.q.i, kind: '커피', cups: 2, place: '창가', requestedAt: first.requestedAt },
            { key: third.q.i, kind: '주스', cups: 1, place: '창가', requestedAt: third.requestedAt },
            { key: third.q.i, kind: '차', cups: 2, place: '창가', requestedAt: third.requestedAt },
          ],
          'E2: expected host-refused drink excluded from door openDrinks projection',
        );

        // Unread failure check: broken source must fail loudly
        await assert.rejects(
          () => openDrinksList({ asks: async () => { throw new Error('door unreadable'); }, work: async () => [] }),
          /could not read open drinks/,
        );

        return { ok: true };
      } catch (e) {
        return simWorldFailure(e instanceof Error ? e.stack ?? e.message : String(e));
      } finally {
        for (const f of undo.reverse()) f();
      }
    },
  },
];
