// GUEST-WISH-WAITS-FOR-THE-INTERNET-REST-OPEN — Device wishes that fail while the internet is away retry once when it returns, time out after ten minutes, and survive restart
import assert from 'node:assert/strict';
import { mkdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { DecisionLedger } from '../../../decisions/decision-ledger.js';
import { deviceLine, type KeptKey, type LineNews } from '../../../device-door/device-line.js';
import { createDeviceList, doorKeys } from '../../../device-door/device-list.js';
import { createDeviceDoor } from '../../../device-door/door.js';
import { createElanousSources } from '../../../device-door/elanous-sources.js';
import { getElanousConfigDir, getElanousConfigDirOverrideSource, resetElanousConfigDir, setElanousConfigDir } from '../../../elanous-config-dir.js';
import { INTERNET_AWAY, NO_ANSWER } from '../../../exec-requests/ask-model.js';
import { installedGraphs } from '../../../exec-requests/planner.js';
import { ExecRequestRunner } from '../../../exec-requests/runner.js';
import { ExecRequestStore } from '../../../exec-requests/store.js';
import { _setPushSubsPathForTest } from '../../../web-push/subscriptions.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'GUEST-WISH-WAITS-FOR-THE-INTERNET-REST-OPEN',
    title: 'Device wishes that fail while the internet is away retry once when it returns, time out after ten minutes, and survive restart',
    async run(ctx) {
      const root = join(ctx.universeRoot, 'guest-wish-wait');
      mkdirSync(root, { recursive: true });
      const oldSource = getElanousConfigDirOverrideSource(), oldConfig = oldSource ? getElanousConfigDir() : undefined;
      setElanousConfigDir(root);
      _setPushSubsPathForTest(join(root, 'no-subscriptions.json'));
      const undo: (() => void)[] = [];
      try {
        const wait = async <T>(find: () => T | undefined | false, what: string): Promise<T> => {
          for (let i = 0; i < 800; i++) {
            const found = find();
            if (found) return found;
            await Bun.sleep(10);
          }
          throw new Error(`Expected ${what}; observed no matching state within 8s`);
        }; // wait-reason: local websocket and runner finish asynchronously

        const graphs = await installedGraphs();
        const drawing = graphs.find((g) => g.path.endsWith('/guest-drawing.yaml'));
        assert.ok(drawing, 'guest-drawing graph must be installed');

        let clock = Date.parse('2026-12-30T10:00:00.000Z');
        let offline = true;
        const starts: string[] = [];
        const proven = new Set<string>();
        const fakeInternet = { away: () => offline, isAway: async () => offline };

        const boot = async () => {
          const store = new ExecRequestStore(root);
          const runner = new ExecRequestRunner({
            root,
            store,
            graphs: async () => [drawing],
            plan: async (text) => {
              starts.push(text);
              return [{ seat: 'CMO', title: text, graphId: drawing.id, inputs: { ask: text } }];
            },
            callLLM: async (prompt) => {
              if (prompt.includes('broken')) throw new Error(NO_ANSWER);
              if (offline) throw new Error(INTERNET_AWAY);
              return ['yes', '푸른 고래', '<svg viewBox="0 0 160 90"><circle cx="20" cy="45" r="6" fill="#789A83"/></svg>'].join('\n');
            },
          });
          const keys = await doorKeys(root);
          const devices = createDeviceList(root, () => clock);
          const sources = createElanousSources({ runner, ledger: new DecisionLedger({ stateDir: root }), root, configDir: root, internet: fakeInternet });
          const door = createDeviceDoor({ keys, devices, sources, root, lookMs: 15, now: () => clock });
          const address = `127.0.0.1:${door.listen('127.0.0.1', 0)}`;
          return { door, runner, address };
        };

        // 1. First Elanous boot: connect a device and send an offline wish + a non-internet failing wish
        const first = await boot();
        const stopFirstDoor = () => first.door.close();
        undo.push(stopFirstDoor);

        const news1: LineNews[] = [];
        let kept: KeptKey | undefined;
        const line1 = deviceLine({
          address: first.address,
          kind: 'ipad',
          name: 'table-1',
          news: (m) => {
            news1.push(m);
            if (m.k === 'keep') kept = m.kept;
          },
        });
        undo.push(line1.stop);

        const digits = await wait(() => news1.find((m) => m.k === 'digits'), 'pairing digits');
        assert.ok(first.door.accept((digits as { digits: string }).digits, { may: ['see', 'say'], titles: true, answers: true }).ok, 'pairing accepted');
        await wait(() => news1.find((m) => m.k === 'welcome'), 'welcome');
        assert.ok(kept, 'device key saved');

        const works1 = () => news1.flatMap((m) => m.k === 'work' ? m.list : []);

        // C1: wish fails because internet is away -> stays waiting (not failed)
        const offlineWish = 'Write a short note';
        const say1 = line1.say(offlineWish);
        const ok1 = await wait(() => news1.find((m) => m.k === 'ok' && m.id === say1), 'offline wish accepted');
        const workId1 = (ok1 as { i: string }).i;
        await wait(() => first.runner.store.get(workId1)?.status === 'failed', 'initial offline failure recorded');
        await wait(() => works1().find((w) => w.i === workId1 && w.s === 'wait'), 'offline wish shown as wait');
        assert.equal(starts.filter((x) => x === offlineWish).length, 1, 'C1 initial wish started once');
        ctx.recorder.event('wish-waiting-offline', { workId: workId1 });

        // C2: wish fails for another reason -> ends as failed, never retried
        const brokenWish = 'broken request';
        const say2 = line1.say(brokenWish);
        const ok2 = await wait(() => news1.find((m) => m.k === 'ok' && m.id === say2), 'broken wish accepted');
        const workId2 = (ok2 as { i: string }).i;
        await wait(() => works1().find((w) => w.i === workId2 && w.s === 'failed' && w.why === NO_ANSWER), 'C2 non-internet failure shown as failed');
        ctx.recorder.event('wish-other-failure', { workId: workId2 });

        // C4: restart Elanous during the wait
        line1.stop();
        first.door.close();
        clock += 2 * 60_000;

        const second = await boot();
        undo.push(() => second.door.close());
        await Bun.sleep(80);
        assert.equal(starts.filter((x) => x === offlineWish).length, 1, 'C4 no duplicate execution during offline restart');
        assert.equal(starts.filter((x) => x === brokenWish).length, 1, 'C2 no retry after restart');
        const news2: LineNews[] = [];
        const line2 = deviceLine({ address: second.address, kind: 'ipad', name: 'table-1', kept, news: (m) => news2.push(m) });
        undo.push(line2.stop);
        const works2 = () => news2.filter((m) => m.k === 'work').at(-1)?.list ?? [];
        await wait(() => works2().find((w) => w.i === workId1 && w.s === 'wait'), 'C4 pending wish restored after restart');
        proven.add('C4');

        // Internet returns -> C1 retries exactly once and finishes as done
        offline = false;
        await wait(() => starts.filter((x) => x === offlineWish).length === 2, 'C1 retried once when internet returned');
        await Bun.sleep(80);
        assert.equal(starts.filter((x) => x === offlineWish).length, 2, 'C1 retried at most once');
        assert.equal(starts.filter((x) => x === brokenWish).length, 1, 'C2 still not retried when internet returned');
        proven.add('C2');

        const retried = await wait(() => second.runner.store.list().find((r) => r.id !== workId1 && r.text === offlineWish), 'retried request in store');
        const retriedDone = await wait(() => works2().find((w) => w.i === retried.id && w.s === 'done'), 'C1 retried wish finishes as done');
        assert.equal(retriedDone.s, 'done', 'C1 retried wish ends as done');
        assert.equal(works2().some((w) => w.i === workId1), false, 'C1 superseded failed attempt hidden');
        proven.add('C1');
        ctx.recorder.event('wish-retried-done', { starts: starts.filter((x) => x === offlineWish).length });

        // C3: timed outage -> after ten minutes, wish ends with the sentence of today (INTERNET_AWAY)
        offline = true;
        const timeoutWish = 'Timed outage wish';
        const say3 = line2.say(timeoutWish);
        const ok3 = await wait(() => news2.find((m) => m.k === 'ok' && m.id === say3), 'timeout wish accepted');
        const workId3 = (ok3 as { i: string }).i;
        await wait(() => second.runner.store.get(workId3)?.status === 'failed', 'timeout wish initial offline failure');
        await wait(() => {
          try {
            const raw = JSON.parse(readFileSync(join(root, 'device-door', 'waiting-wishes.json'), 'utf8')) as { wishes?: { id?: string; waitSince?: number }[] };
            return raw.wishes?.some((w) => w.id === workId3 && typeof w.waitSince === 'number') ?? false;
          } catch { return false; }
        }, 'timeout wish waitSince recorded');
        await wait(() => works2().find((w) => w.i === workId3 && w.s === 'wait'), 'timeout wish waiting');

        clock += 9 * 60_000;
        await Bun.sleep(60); // wait-reason: let door tick evaluate the nine-minute clock before checking status
        await wait(() => {
          const item = works2().find((w) => w.i === workId3);
          if (item?.s === 'failed') throw new Error('C3 timed out before ten minutes');
          return item?.s === 'wait';
        }, 'C3 still waiting before ten minutes');

        clock += 60_000;
        await wait(() => works2().find((w) => w.i === workId3 && w.s === 'failed' && w.why === '인터넷이 잠깐 끊겼어요. 돌아오면 다시 말씀해 주세요.'), 'C3 ends with the existing internet-away sentence at ten minutes');
        offline = false;
        await Bun.sleep(80);
        assert.equal(starts.filter((x) => x === timeoutWish).length, 1, 'C3 timed-out wish never retries after internet returns');
        proven.add('C3');
        assert.deepEqual([...proven].sort(), ['C1', 'C2', 'C3', 'C4'], 'U1 every open piece ran through the shipped device entry');
        ctx.recorder.event('wish-timed-out', { workId: workId3 });

        return { ok: true };
      } catch (error) {
        return simWorldFailure(error instanceof Error ? error.stack ?? error.message : String(error));
      } finally {
        for (const f of undo.reverse()) {
          try { f(); } catch { /* cleanup */ }
        }
        if (oldConfig && oldSource) setElanousConfigDir(oldConfig, oldSource);
        else resetElanousConfigDir();
      }
    },
  },
];
