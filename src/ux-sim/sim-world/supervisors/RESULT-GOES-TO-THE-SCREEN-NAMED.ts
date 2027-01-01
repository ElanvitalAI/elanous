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
  id: 'RESULT-GOES-TO-THE-SCREEN-NAMED',
  title: 'A drawing travels from the tablet to the named screen',
  async run(ctx) {
    const root = join(ctx.universeRoot, 'bring-to-screen'); mkdirSync(root, { recursive: true });
    const oldSource = getElanousConfigDirOverrideSource(), oldConfig = oldSource ? getElanousConfigDir() : undefined;
    setElanousConfigDir(root); _setPushSubsPathForTest(join(root, 'no-subscriptions.json'));
    const undo: (() => void)[] = [];
    try {
      const wait = async <T>(f: () => T | undefined | false, expected: string): Promise<T> => { for (let n = 0; n < 600; n++) { const value = f(); if (value) return value; await Bun.sleep(10); } throw new Error(`expected ${expected}; observed no matching message within six seconds`); }; // not-policy: simulation timeout; wait-reason: the real runner and socket deliver asynchronously
      const answer = ['yes', '우주를 나는 고래', '<svg viewBox="0 0 160 90">', ...Array.from({ length: 12 }, (_, n) => `<circle cx="${10 + n * 11}" cy="45" r="6" fill="#789A83"/>`), '</svg>'].join('\n'); // not-policy: a made-up picture
      const graphs = await installedGraphs();
      const runner = new ExecRequestRunner({ root, store: new ExecRequestStore(root), graphs: async () => graphs, callLLM: async () => answer });
      const devices = createDeviceList(root), door = createDeviceDoor({ keys: await doorKeys(root), devices, lookMs: 15, sources: createElanousSources({ runner, ledger: new DecisionLedger({ stateDir: root }), root, configDir: root }) }); // not-policy: fast simulation look
      undo.push(() => door.close()); const address = `127.0.0.1:${door.listen('127.0.0.1', 0)}`;
      async function connect(name: string, kind: 'ipad' | 'lg', answers: boolean) {
        const news: LineNews[] = [], line = deviceLine({ address, kind, name, news: (m) => news.push(m) }); undo.push(line.stop);
        const digits = await wait(() => news.find((m) => m.k === 'digits'), `${name} digits`);
        assert.ok(door.accept((digits as { digits: string }).digits, { shared: kind === 'lg', may: kind === 'ipad' ? ['see', 'say'] : ['see'], titles: true, answers }).ok, `expected ${name} accepted; observed refusal`);
        await wait(() => news.some((m) => m.k === 'welcome'), `${name} welcome`);
        return { line, news, latest: () => news.filter((m) => m.k === 'work').at(-1) as Extract<LineNews, { k: 'work' }> | undefined };
      }
      const tablet = await connect('태블릿', 'ipad', true), wall = await connect('벽', 'lg', true), other = await connect('다른 방', 'lg', true), duplicate = await connect('벽', 'lg', true), locked = await connect('잠긴 방', 'lg', false);
      async function say(text: string) { const id = tablet.line.say(text); return await wait(() => tablet.news.find((m) => (m.k === 'ok' || m.k === 'no') && m.id === id), `reply to ${text}`) as Extract<LineNews, { k: 'ok' | 'no' }>; }
      const empty = await say('이거 벽 화면에 보여 줘'); assert.equal(empty.k, 'no', `expected kind refusal without result; observed ${JSON.stringify(empty)}`); assert.ok(empty.text, `expected one line; observed ${JSON.stringify(empty)}`);
      const made = await say('우주를 나는 고래 그려 줘'); assert.equal(made.k, 'ok', `expected drawing accepted; observed ${JSON.stringify(made)}`);
      const run = made.i!; await wait(() => tablet.latest()?.list.find((w) => w.i === run && w.s === 'done' && w.result?.svg), 'finished drawing');
      const denied = await say('이거 잠긴 방 화면에 보여 줘'); assert.equal(denied.k, 'no', `expected denied screen with explanation; observed ${JSON.stringify(denied)}`); assert.ok(denied.text, `expected explanation; observed ${JSON.stringify(denied)}`); assert.ok(!locked.latest()?.list.some((w) => w.front), `expected no front on locked screen; observed ${JSON.stringify(locked.latest())}`);
      const fallback = await say('이거 큰 화면에 보여 줘'); assert.equal(fallback.k, 'ok', `expected default transfer; observed ${JSON.stringify(fallback)}`);
      await wait(() => wall.latest()?.list[0]?.i === run && wall.latest()?.list[0]?.front, 'drawing first on default screen');
      assert.ok(!other.latest()?.list.some((w) => w.front), `expected other screen unchanged; observed ${JSON.stringify(other.latest())}`);
      const named = await say('이거 벽 화면에 보여 줘'); assert.equal(named.k, 'ok', `expected named transfer; observed ${JSON.stringify(named)}`);
      for (const screen of [wall, duplicate]) await wait(() => screen.latest()?.list[0]?.i === run && screen.latest()?.list[0]?.front, 'drawing first on both named screens');
      assert.ok(!other.latest()?.list.some((w) => w.front), `expected other screen unchanged; observed ${JSON.stringify(other.latest())}`);
      return { ok: true };
    } catch (error) { return simWorldFailure(error instanceof Error ? error.stack ?? error.message : String(error)); }
    finally { for (const f of undo.reverse()) f(); if (oldConfig && oldSource) setElanousConfigDir(oldConfig, oldSource); else resetElanousConfigDir(); _setPushSubsPathForTest(null); }
  },
}];
