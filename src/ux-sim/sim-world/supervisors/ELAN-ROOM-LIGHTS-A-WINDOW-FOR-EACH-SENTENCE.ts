import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { DecisionLedger } from '../../../decisions/decision-ledger.js';
import { deviceLine, type LineNews } from '../../../device-door/device-line.js';
import { createDeviceList, doorKeys } from '../../../device-door/device-list.js';
import { createDeviceDoor } from '../../../device-door/door.js';
import { createElanousSources } from '../../../device-door/elanous-sources.js';
import { installedGraphs } from '../../../exec-requests/planner.js';
import { ExecRequestRunner } from '../../../exec-requests/runner.js';
import { ExecRequestStore } from '../../../exec-requests/store.js';
import { getElanousConfigDir, getElanousConfigDirOverrideSource, resetElanousConfigDir, setElanousConfigDir } from '../../../elanous-config-dir.js';
import { _setPushSubsPathForTest } from '../../../web-push/subscriptions.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'ELAN-ROOM-LIGHTS-A-WINDOW-FOR-EACH-SENTENCE',
  title: 'Twelve finished wishes reach the room through the device door',
  async run(ctx) {
    const root = join(ctx.universeRoot, 'room-lights'); mkdirSync(root, { recursive: true });
    const oldSource = getElanousConfigDirOverrideSource(), oldConfig = oldSource ? getElanousConfigDir() : undefined;
    setElanousConfigDir(root); _setPushSubsPathForTest(join(root, 'no-subscriptions.json'));
    const undo: (() => void)[] = [];
    try {
      // wait-reason: real encrypted socket and graph runner publish asynchronously.
      const wait = async <T>(find: () => T | undefined | false, what: string): Promise<T> => {
        for (let n = 0; n < 1200; n++) { const got = find(); if (got) return got; await Bun.sleep(10); } // not-policy: bounded test polling
        throw new Error(`expected ${what}; observed no matching event`);
      };
      const graphs = await installedGraphs(), store = new ExecRequestStore(root);
      const pieces = ['문턱을 넘은 발걸음', '잔에 담긴 따뜻함', '처음 나눈 인사', '오래 지킨 곁', '함께 덜어 먹는 마음', '웃음이 번지는 방', '창밖의 겨울 저녁', '비어 있는 새 자리', '내일 아침의 불빛', '여기까지 이어진 길', '가까이 사는 이웃', '집으로 가는 길'];
      let calls = 0;
      const runner = new ExecRequestRunner({ root, store, graphs: async () => graphs,
        callLLM: async () => JSON.stringify({ answer: calls++ % 13 === 12 ? '함께한 오늘을 위해 잔을 듭니다' : pieces[(calls - 1) % 13] }) }); // not-policy: twelve distinct simulated voices and one closing
      let now = Date.now();
      const door = createDeviceDoor({ keys: await doorKeys(root), devices: createDeviceList(root, () => now), lookMs: 15, now: () => now,
        sources: createElanousSources({ runner, ledger: new DecisionLedger({ stateDir: root }), root, configDir: root }) }); // not-policy: fast test polling
      undo.push(() => door.close());
      const news: LineNews[] = [], line = deviceLine({ address: `127.0.0.1:${door.listen('127.0.0.1', 0)}`, kind: 'appletv', name: 'TV', news: m => news.push(m) });
      undo.push(line.stop);
      const digits = await wait(() => news.find(m => m.k === 'digits'), 'pairing digits');
      const accepted = door.accept((digits as { digits: string }).digits, { may: ['see', 'say'], titles: false, answers: false });
      assert.ok(accepted.ok, `expected pairing accepted; observed ${JSON.stringify(accepted)}`);
      await wait(() => news.find(m => m.k === 'welcome'), 'device welcome');
      const lists = () => news.flatMap(m => m.k === 'work' ? [m.list] : []);
      const ids: string[] = [];
      for (let n = 0; n < 12; n++) { // not-policy: twelve sample wishes
        if (n === 10) now += 61_000; // not-policy: advance the simulated clock past the door's one-minute limit
        const id = line.say('모두를 위한 건배사 하나 해 주세요');
        const reply = await wait(() => news.find(m => (m.k === 'ok' || m.k === 'no') && m.id === id), `acceptance of wish ${n + 1}`);
        assert.equal(reply.k, 'ok', `expected wish accepted; observed ${JSON.stringify(reply)}`);
        const work = (reply as { i?: string }).i;
        assert.ok(work, `expected work identifier; observed ${JSON.stringify(reply)}`);
        ids.push(work);
        await wait(() => lists().at(-1)?.find(w => w.i === work && w.s === 'done'), `finished wish ${n + 1}`);
      }
      const received = await wait(() => { const list = lists().at(-1); return list && ids.every(id => list.some(w => w.i === id && w.s === 'done')) ? list : undefined; }, 'twelve finished wishes together on the television');
      const count = received.filter(w => !w.parent && w.s === 'done').length;
      assert.equal(count, 12, `expected 12 finished top-level wishes; observed ${count}`);
      const file = join(root, 'received-work.json'); writeFileSync(file, JSON.stringify(received));
      const result = Bun.spawnSync(['swift', 'test', '--package-path', resolve('apps/stage-devices/apple')], {
        env: { ...process.env, STAGE_LIGHT_RECEIPT: file }, stdout: 'pipe', stderr: 'pipe',
      });
      assert.equal(result.exitCode, 0, `expected Swift package to count 12 lights; observed exit ${result.exitCode}: ${result.stderr.toString()} ${result.stdout.toString()}`);
      return { ok: true };
    } catch (error) { return simWorldFailure(error instanceof Error ? error.stack ?? error.message : String(error)); }
    finally { for (const close of undo.reverse()) close(); if (oldConfig && oldSource) setElanousConfigDir(oldConfig, oldSource); else resetElanousConfigDir(); _setPushSubsPathForTest(null); }
  },
}];
