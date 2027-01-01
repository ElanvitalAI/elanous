import assert from 'node:assert/strict';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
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
  id: 'GUEST-WISH-CAN-BE-TAKEN-BACK',
  title: 'A tablet takes back its own drawing while it is being painted',
  async run(ctx) {
    const root = join(ctx.universeRoot, 'guest-take-back'); mkdirSync(root, { recursive: true });
    const oldSource = getElanousConfigDirOverrideSource(), oldConfig = oldSource ? getElanousConfigDir() : undefined;
    setElanousConfigDir(root); _setPushSubsPathForTest(join(root, 'no-subscriptions.json'));
    const undo: (() => void)[] = [];
    let release = () => {};
    try {
      const wait = async <T>(find: () => T | undefined | false, expected: string): Promise<T> => {
        for (let n = 0; n < 600; n += 1) { // not-policy: allow six seconds for a busy local simulation
          const got = find(); if (got) return got;
          await Bun.sleep(10); // wait-reason: the real door and runner advance asynchronously
        }
        throw new Error(`expected ${expected}; observed no matching event within six seconds`);
      };
      const gate = new Promise<void>(resolve => { release = resolve; });
      let calls = 0, again: Promise<void> | undefined;
      const shapes = Array.from({ length: 12 }, (_, n) => `<circle cx="${10 + n * 11}" cy="45" r="6" fill="#789A83"/>`); // not-policy: a small drawing fixture
      const answer = ['yes', '우주를 나는 고래', '<svg viewBox="0 0 160 90">', ...shapes, '</svg>'].join('\n');
      const graphs = await installedGraphs(), store = new ExecRequestStore(root);
      const runner = new ExecRequestRunner({ root, store, graphs: async () => graphs, callLLM: async (_prompt, _thinking, soFar) => {
        const call = ++calls;
        soFar?.(answer.split('\n').slice(0, 5).join('\n') + '\n'); // not-policy: a visible partial picture
        if (call === 1) await gate; else if (again) await again;
        return answer;
      } });
      const sources = createElanousSources({ runner, ledger: new DecisionLedger({ stateDir: root }), root, configDir: root });
      const door = createDeviceDoor({ keys: await doorKeys(root), devices: createDeviceList(root), lookMs: 15, sources }); // not-policy: short local look interval
      undo.push(() => door.close());
      const address = `127.0.0.1:${door.listen('127.0.0.1', 0)}`;
      const joinLine = async (name: string) => {
        const news: LineNews[] = [], line = deviceLine({ address, kind: 'ipad', name, news: m => news.push(m) }); undo.push(line.stop);
        const digits = await wait(() => news.find(m => m.k === 'digits'), `${name} pairing digits`);
        const accepted = door.accept((digits as { digits: string }).digits, { may: ['see', 'say'], titles: true, answers: true });
        assert.equal(accepted.ok, true, `expected ${name} accepted; observed ${JSON.stringify(accepted)}`);
        await wait(() => news.some(m => m.k === 'welcome'), `${name} welcome`);
        return { line, news };
      };
      const tablet = await joinLine('tablet'), other = await joinLine('other');
      const lastWork = (news: LineNews[]) => news.filter((m): m is Extract<LineNews, { k: 'work' }> => m.k === 'work').at(-1)?.list;
      const reply = (news: LineNews[], id: string) => news.find(m => (m.k === 'ok' || m.k === 'no') && m.id === id) as Extract<LineNews, { k: 'ok' | 'no' }> | undefined;
      const say = tablet.line.say('우주를 나는 고래 그려 줘');
      const taken = await wait(() => reply(tablet.news, say), 'drawing accepted');
      assert.equal(taken.k, 'ok', `expected drawing accepted; observed ${JSON.stringify(taken)}`);
      const run = taken.i; assert.ok(run, `expected drawing request id; observed ${JSON.stringify(taken)}`);
      await wait(() => lastWork(tablet.news)?.some(w => w.i === run && w.result?.svg), 'partial drawing on tablet');
      await wait(() => lastWork(other.news)?.some(w => w.i === run), 'drawing on other screen');
      assert.equal(other.line.send({ k: 'stop', id: 'foreign-stop', i: run }), true, 'expected foreign stop sent; observed disconnected line');
      const foreign = await wait(() => reply(other.news, 'foreign-stop'), 'foreign stop refused');
      assert.equal(foreign.k, 'no', `expected foreign stop refused; observed ${JSON.stringify(foreign)}`);
      assert.equal(store.get(run)?.status, 'running', `expected foreign wish still running; observed ${store.get(run)?.status}`);
      assert.equal(tablet.line.send({ k: 'stop', id: 'own-stop', i: run }), true, 'expected own stop sent; observed disconnected line');
      const stopped = await wait(() => reply(tablet.news, 'own-stop'), 'own stop accepted');
      assert.equal(stopped.k, 'ok', `expected own stop accepted; observed ${JSON.stringify(stopped)}`);
      await wait(() => !lastWork(tablet.news)?.some(w => w.i === run || w.parent === run), 'tablet forgets request');
      await wait(() => !lastWork(other.news)?.some(w => w.i === run || w.parent === run), 'other screen forgets request');
      const ended = store.get(run); assert.ok(ended && ended.status !== 'running' && ended.status !== 'planning', `expected ended request; observed ${ended?.status}`);
      assert.equal((await sources.asks()).some(a => a.work === run), false, 'expected no questions for stopped request; observed an open question');
      release();
      const nextId = tablet.line.say('우주를 나는 고래 그려 줘'), next = await wait(() => reply(tablet.news, nextId), 'second drawing accepted');
      assert.equal(next.k, 'ok', `expected second drawing accepted; observed ${JSON.stringify(next)}`);
      const nextRun = next.i; assert.ok(nextRun, `expected second drawing id; observed ${JSON.stringify(next)}`);
      await wait(() => lastWork(tablet.news)?.some(w => w.i === nextRun && w.s === 'done'), 'second drawing completed');
      assert.equal(tablet.line.send({ k: 'stop', id: 'finished-stop', i: nextRun }), true, 'expected finished stop sent; observed disconnected line');
      const finished = await wait(() => reply(tablet.news, 'finished-stop'), 'finished request response');
      assert.equal(finished.k, 'no', `expected finished request left alone; observed ${JSON.stringify(finished)}`);
      assert.ok(finished.text, `expected explanation that work is finished; observed ${JSON.stringify(finished)}`);
      assert.equal(store.get(nextRun)?.status, 'done', `expected finished request still done; observed ${store.get(nextRun)?.status}`);
      const never = new Promise<void>(resolve => { undo.push(resolve); }); again = never;
      for (const word of ['cancel', 'キャンセル', '取消']) {
        const askedId = tablet.line.say('우주를 나는 고래 그려 줘'), asked = await wait(() => reply(tablet.news, askedId), 'drawing accepted again');
        const live = asked.i; assert.ok(live, `expected a drawing id; observed ${JSON.stringify(asked)}`);
        await wait(() => store.get(live)?.status === 'running', 'drawing under way');
        const wordId = tablet.line.say(word), heard = await wait(() => reply(tablet.news, wordId), `${word} heard`);
        assert.equal(heard.k, 'ok', `expected ${word} to take the drawing back; observed ${JSON.stringify(heard)}`);
        assert.equal(store.get(live)?.status, 'failed', `expected the drawing ended by ${word}; observed ${store.get(live)?.status}`);
      }
      const emptyId = tablet.line.say('취소'), empty = await wait(() => reply(tablet.news, emptyId), 'kind line when nothing is running');
      assert.ok(empty.text, `expected one kind line with nothing running; observed ${JSON.stringify(empty)}`);
      return { ok: true };
    } catch (error) { return simWorldFailure(error instanceof Error ? error.stack ?? error.message : String(error)); }
    finally { release(); for (const f of undo.reverse()) f(); if (oldConfig && oldSource) setElanousConfigDir(oldConfig, oldSource); else resetElanousConfigDir(); _setPushSubsPathForTest(null); }
  },
}];
