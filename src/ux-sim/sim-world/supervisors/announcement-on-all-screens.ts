import assert from 'node:assert/strict';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { Command } from 'commander';
import { registerGuestsSayCommand } from '../../../cli/guests-say-cli.js';
import { getElanousConfigDir, getElanousConfigDirOverrideSource, resetElanousConfigDir, setElanousConfigDir } from '../../../elanous-config-dir.js';
import { deviceLine, type LineNews } from '../../../device-door/device-line.js';
import { createDeviceList, doorKeys } from '../../../device-door/device-list.js';
import { createDeviceDoor } from '../../../device-door/door.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'ALL-SCREENS-SAY-ONE-THING', title: 'A deciding screen speaks to all',
  async run(ctx) {
    const root = join(ctx.universeRoot, 'announcement'); mkdirSync(root, { recursive: true });
    let now = Date.now(); const started: string[] = [];
    const oldSource = getElanousConfigDirOverrideSource(), oldConfig = oldSource ? getElanousConfigDir() : undefined;
    setElanousConfigDir(root);
    const door = createDeviceDoor({ keys: await doorKeys(root), devices: createDeviceList(root), root, now: () => now, lookMs: 20, sources: {
      work: async () => [{ id: 'drawing', text: 'Drawing', status: 'running', start: 1, summary: '', seats: [], picture: '<svg />' }],
      asks: async () => [], start: async (text) => { started.push(text); return 'wish'; }, answer: async () => 'gone',
    } }); // not-policy: test look interval
    const lines: ReturnType<typeof deviceLine>[] = [];
    const wait = async <T>(f: () => T | undefined | false, what: string): Promise<T> => { for (let n = 0; n < 300; n++) { const v = f(); if (v) return v; await Bun.sleep(10); } throw new Error(`Expected ${what}; observed timeout`); }; // wait-reason: local sockets need time to settle
    try {
      const address = `127.0.0.1:${door.listen('127.0.0.1', 0)}`;
      const connect = async (decide: boolean) => {
        const news: LineNews[] = []; const line = deviceLine({ address, kind: 'lg', name: 'Screen', news: (m) => news.push(m) }); lines.push(line);
        const digits = await wait(() => news.find((m) => m.k === 'digits'), 'pairing digits');
        assert.equal(door.accept((digits as { digits: string }).digits, { may: decide ? ['see', 'say', 'decide'] : ['see', 'say'], titles: true, answers: true }).ok, true);
        await wait(() => news.find((m) => m.k === 'welcome'), 'welcome');
        return { line, news, latest: () => news.filter((m) => m.k === 'work').at(-1) };
      };
      const host = await connect(true), guest = await connect(false), third = await connect(false);
      const cli = new Command(); registerGuestsSayCommand(cli);
      await cli.parseAsync(['guests', 'say', 'Gather at seven', '--for', '2s'], { from: 'user' });
      for (const screen of [host, guest, third]) await wait(() => screen.latest()?.list.some((w) => w.front && w.result?.text === 'Gather at seven'), 'CLI announcement on screen');
      now += 3_000; // not-policy: past requested duration despite real CLI processing time
      for (const screen of [host, guest, third]) await wait(() => { const list = screen.latest()?.list; return list && !list.some((w) => w.front) && list.some((w) => w.i === 'drawing' && w.s === 'run'); }, 'drawing after CLI expiry');
      now = Date.now();
      const defaultCli = new Command(); registerGuestsSayCommand(defaultCli);
      await defaultCli.parseAsync(['guests', 'say', 'Default time'], { from: 'user' });
      for (const screen of [host, guest, third]) await wait(() => screen.latest()?.list.some((w) => w.front && w.result?.text === 'Default time'), 'default CLI announcement');
      now += 59_000; // not-policy: before the default expiry
      await Bun.sleep(80); // wait-reason: the door must look again
      for (const screen of [host, guest, third]) assert.equal(screen.latest()?.list[0]?.result?.text, 'Default time', 'default sentence must remain before expiry');
      now += 2_000; // not-policy: past the default expiry
      for (const screen of [host, guest, third]) await wait(() => { const list = screen.latest()?.list; return list && !list.some((w) => w.front) && list.some((w) => w.i === 'drawing'); }, 'drawing after default expiry');
      host.line.say('모두에게 Gather at seven');
      for (const screen of [host, guest, third]) await wait(() => screen.latest()?.list.some((w) => w.front && w.result?.text === 'Gather at seven'), 'announcement on screen');
      host.line.say('모두에게 Time for a toast');
      for (const screen of [host, guest, third]) await wait(() => screen.latest()?.list.some((w) => w.front && w.result?.text === 'Time for a toast'), 'replacement on screen');
      const late = await connect(false);
      await wait(() => late.latest()?.list.some((w) => w.front && w.result?.text === 'Time for a toast'), 'late screen announcement');
      guest.line.say('모두에게 My wish');
      await wait(() => started.includes('모두에게 My wish'), 'ordinary guest wish');
      now += 60_000; // not-policy: exact default expiry boundary
      for (const screen of [host, guest, third, late]) await wait(() => { const list = screen.latest()?.list; return list && !list.some((w) => w.front) && list.some((w) => w.i === 'drawing' && w.s === 'run'); }, 'current drawing after expiry');
      return { ok: true };
    } catch (error) { return simWorldFailure(error instanceof Error ? error.stack ?? error.message : String(error)); }
    finally { lines.forEach((line) => line.stop()); door.close(); if (oldConfig && oldSource) setElanousConfigDir(oldConfig, oldSource); else resetElanousConfigDir(); }
  },
}];
