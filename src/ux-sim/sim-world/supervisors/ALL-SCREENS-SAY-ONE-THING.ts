import assert from 'node:assert/strict';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { Command } from 'commander';
import { registerGuestsSayCommand } from '../../../cli/guests-say-cli.js';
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
import { simWorldScenarios as previousScenarios } from './announcement-on-all-screens.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'ALL-SCREENS-SAY-ONE-THING', title: 'The host speaks on every screen while work continues',
  async run(ctx) {
    const previous = await previousScenarios[0]!.run(ctx);
    if (!previous.ok) return previous;
    const root = join(ctx.universeRoot, 'all-screens'); mkdirSync(root, { recursive: true });
    const oldSource = getElanousConfigDirOverrideSource(), oldConfig = oldSource ? getElanousConfigDir() : undefined;
    setElanousConfigDir(root); _setPushSubsPathForTest(join(root, 'no-subscriptions.json'));
    const undo: (() => void)[] = [];
    let release = () => {};
    try {
      const wait = async <T>(find: () => T | undefined | false, expected: string): Promise<T> => {
        for (let n = 0; n < 600; n += 1) { const got = find(); if (got) return got; await Bun.sleep(10); } // wait-reason: real door and runner operate asynchronously; not-policy: bounded simulation wait
        throw new Error(`Expected ${expected}; observed no matching event within six seconds`);
      };
      let now = Date.now();
      const graphs = await installedGraphs();
      const gate = new Promise<void>((resolve) => { release = resolve; });
      const runner = new ExecRequestRunner({ root, store: new ExecRequestStore(root), graphs: async () => graphs, callLLM: async (_prompt, _thinking, soFar) => {
        soFar?.('yes\n우주를 나는 고래\n<svg viewBox="0 0 160 90">\n<circle cx="20" cy="20" r="6" fill="#789A83"/>\n');
        await gate;
        // source: src/exec-requests/guest-drawing.ts — a finished picture needs at least six shapes.
        return ['yes', '우주를 나는 고래', '<svg viewBox="0 0 160 90">', ...Array.from({ length: 8 }, (_, n) => `<circle cx="${10 + n * 15}" cy="40" r="6" fill="#789A83"/>`), '</svg>'].join('\n');
      } });
      const door = createDeviceDoor({ root, keys: await doorKeys(root), devices: createDeviceList(root), now: () => now, lookMs: 15, sources: createElanousSources({ runner, ledger: new DecisionLedger({ stateDir: root }), root, configDir: root }) }); // wait-reason: fast simulated door looks; not-policy: simulation polling interval
      undo.push(() => door.close());
      const address = `127.0.0.1:${door.listen('127.0.0.1', 0)}`;
      const connect = async (decide: boolean) => {
        const news: LineNews[] = [], line = deviceLine({ address, kind: 'lg', name: '화면', news: (m) => news.push(m) }); undo.push(line.stop);
        const digits = await wait(() => news.find((m) => m.k === 'digits'), 'join digits');
        const accepted = door.accept((digits as { digits: string }).digits, { may: decide ? ['see', 'say', 'decide'] : ['see', 'say'], titles: true, answers: true });
        assert.equal(accepted.ok, true, `Expected admission; observed ${JSON.stringify(accepted)}`);
        await wait(() => news.some((m) => m.k === 'welcome'), 'welcome');
        const latest = () => news.filter((m) => m.k === 'work').at(-1) as Extract<LineNews, { k: 'work' }> | undefined;
        const say = async (text: string) => { const id = line.say(text); return wait(() => news.find((m) => (m.k === 'ok' || m.k === 'no') && m.id === id), `reply to ${text}`); };
        return { news, latest, say };
      };
      const guest = await connect(false), host = await connect(true), third = await connect(false);
      const drawing = await guest.say('우주를 나는 고래 그려 줘');
      assert.ok(drawing.k === 'ok' && drawing.i, `Expected drawing work id; observed ${JSON.stringify(drawing)}`);
      const run = drawing.i;
      await wait(() => guest.latest()?.list.find((w) => w.i === run && w.s === 'run' && w.result?.svg !== undefined), 'a drawing being painted');
      const cli = new Command(); registerGuestsSayCommand(cli);
      await cli.parseAsync(['guests', 'say', '7시에 모두 앞으로 모여 주세요', '--for', '60s'], { from: 'user' });
      const shown = async (screen: typeof guest, text: string) => wait(() => screen.latest()?.list.find((w) => w.i === 'announcement' && w.front && w.result?.text === text), `front sentence ${text}; observed ${JSON.stringify(screen.latest()?.list)}`);
      for (const screen of [guest, host, third]) { await shown(screen, '7시에 모두 앞으로 모여 주세요'); assert.ok(screen.latest()?.list.some((w) => w.i === run && w.s === 'run'), `Expected drawing underneath; observed ${JSON.stringify(screen.latest()?.list)}`); }
      const reply = await host.say('모두에게 이제 건배할게요');
      assert.equal(reply.k, 'ok', `Expected host announcement accepted; observed ${JSON.stringify(reply)}`);
      for (const screen of [guest, host, third]) await shown(screen, '이제 건배할게요');
      const late = await connect(false); await shown(late, '이제 건배할게요');
      const wish = await guest.say('모두에게 꽃을 그려 줘');
      assert.ok(wish.k === 'ok' && wish.i, `Expected ordinary guest wish with work id; observed ${JSON.stringify(wish)}`);
      await shown(guest, '이제 건배할게요');
      now += 60_001; // not-policy: move the made-up clock just beyond the default announcement duration
      for (const screen of [guest, host, third, late]) await wait(() => { const list = screen.latest()?.list; return list && !list.some((w) => w.i === 'announcement') && list.some((w) => w.i === run && w.s === 'run'); }, `announcement expired and current drawing remains; observed ${JSON.stringify(screen.latest()?.list)}`);
      release();
      await wait(() => guest.latest()?.list.find((w) => w.i === run && w.s === 'done'), 'drawing finishes after announcement');
      return { ok: true };
    } catch (error) { return simWorldFailure(error instanceof Error ? error.stack ?? error.message : String(error)); }
    finally { release(); for (const f of undo.reverse()) f(); if (oldConfig && oldSource) setElanousConfigDir(oldConfig, oldSource); else resetElanousConfigDir(); _setPushSubsPathForTest(null); }
  },
}];
