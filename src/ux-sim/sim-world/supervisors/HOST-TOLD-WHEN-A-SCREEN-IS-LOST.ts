import assert from 'node:assert/strict';
import { mkdirSync, renameSync, rmdirSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { join } from 'node:path';
import { Command } from 'commander';
import { registerDeviceCommands } from '../../../cli/device-cli.js';
import { DecisionLedger } from '../../../decisions/decision-ledger.js';
import { deviceLine, type KeptKey, type LineNews } from '../../../device-door/device-line.js';
import { createDeviceList, doorKeys, rightsFor } from '../../../device-door/device-list.js';
import { createHouseDevices } from '../../../device-door/house-devices.js';
import { createDeviceDoor } from '../../../device-door/door.js';
import { createElanousSources } from '../../../device-door/elanous-sources.js';
import { canDoFile } from '../../../device-door/can-do.js';
import { ExecRequestRunner } from '../../../exec-requests/runner.js';
import { ExecRequestStore } from '../../../exec-requests/store.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'HOST-TOLD-WHEN-A-SCREEN-IS-LOST',
  title: 'The host hears when a guest-day screen is lost and sees it return',
  async run(ctx) {
    const persistent = await persistentScenarios[0]!.run(ctx);
    if (!persistent.ok) return persistent;
    const root = join(ctx.universeRoot, 'lost-screens'); mkdirSync(root, { recursive: true });
    mkdirSync(join(root, '.elanous'), { recursive: true });
    mkdirSync(join(canDoFile(root), '..'), { recursive: true });
    writeFileSync(canDoFile(root), JSON.stringify({ guests: true }));
    let now = Date.now(); const notices: string[] = [], undo: (() => void)[] = [];
    const notifyLost = (text: string) => notices.push(text);
    const wait = async (f: () => boolean, expected: string) => {
      for (let i = 0; i < 300; i++) { if (f()) return; await Bun.sleep(10); } // wait-reason: real encrypted socket handshake and deliveries; not-policy: generous local deadline
      throw new Error(`expected ${expected}; observed timeout`);
    };
    try {
      const store = new ExecRequestStore(root);
      const runner = new ExecRequestRunner({ root, store, graphs: async () => [], callLLM: async () => '' });
      const devices = createDeviceList(root, () => now);
      let door = createDeviceDoor({ keys: await doorKeys(root), devices, now: () => now, lookMs: 20, notifyLost: (text) => notices.push(text), sources: createElanousSources({ runner, ledger: new DecisionLedger({ stateDir: root }), root, configDir: root }) }); // not-policy: fast simulation polling
      undo.push(() => door.close());
      const address = `127.0.0.1:${door.listen('127.0.0.1', 0)}`;
      const entries: { news: LineNews[]; stop: () => void; kept: KeptKey }[] = [];
      for (const name of ['호스트', '바 쪽 태블릿', '손님 화면']) {
        const news: LineNews[] = [];
        const line = deviceLine({ address, kind: 'lg', name, news: (m) => news.push(m) }); undo.push(line.stop);
        await wait(() => news.some((m) => m.k === 'digits'), `digits for ${name}`);
        const digits = news.find((m) => m.k === 'digits') as Extract<LineNews, { k: 'digits' }>;
        assert.equal(door.accept(digits.digits, { may: name === '호스트' ? ['see', 'decide'] : ['see'] }).ok, true, `expected ${name} accepted; observed refusal`);
        await wait(() => news.some((m) => m.k === 'keep') && news.some((m) => m.k === 'welcome'), `welcome and key for ${name}`);
        entries.push({ news, stop: line.stop, kept: (news.find((m) => m.k === 'keep') as Extract<LineNews, { k: 'keep' }>).kept });
      }
      const host = entries[0]!, bar = entries[1]!, guest = entries[2]!;
      const hostLines = () => host.news.filter((m): m is Extract<LineNews, { k: 'work' }> => m.k === 'work').at(-1)?.list.filter((w) => w.i.startsWith('lost-screen-')).map((w) => w.name) ?? [];
      const cli = async () => { const out: string[] = []; const program = new Command(); registerDeviceCommands(program, { call: async () => ({ status: 200, body: { state: 'off', devices: door.deviceList() } }), out: (s) => out.push(s), fail: (s) => { throw new Error(s); } }); await program.parseAsync(['node', 'eln', 'device', 'list']); return out; };
      assert.equal((await cli()).filter((s) => s.includes('connected')).length, 3, `expected three connected CLI lines; observed ${JSON.stringify(await cli())}`); // not-policy: three simulated devices
      writeFileSync(canDoFile(root), '{broken'); // the rest of the evening with a file that broke: the host is told all the same
      bar.stop(); await wait(() => !door.deviceList().find((d) => d.id === bar.kept.id)?.connected, 'bar away');
      now += 29_999; await door.look(); assert.deepEqual(notices, [], `expected no early notice; observed ${JSON.stringify(notices)}`); // not-policy: just before threshold
      now += 1; await door.look(); await wait(() => hostLines().length === 1, 'one host line'); // not-policy: the threshold
      assert.deepEqual(notices, ['바 쪽 태블릿이 끊겼습니다'], `expected one named push; observed ${JSON.stringify(notices)}`);
      assert.deepEqual(hostLines(), ['바 쪽 태블릿이 끊겼습니다'], `expected one named host line; observed ${JSON.stringify(hostLines())}`);
      assert.ok((await cli()).some((s) => s.includes('바 쪽 태블릿') && s.includes('away since ')), `expected bar away in CLI; observed ${JSON.stringify(await cli())}`);
      now += 10_000; await door.look(); assert.equal(notices.length, 1, `expected one notice after forty seconds; observed ${notices.length}`); // not-policy: forty seconds in total
      const back = deviceLine({ address, kind: 'lg', name: '바 쪽 태블릿', kept: bar.kept, news: (m) => bar.news.push(m) }); undo.push(back.stop);
      await wait(() => door.deviceList().find((d) => d.id === bar.kept.id)?.connected === true && hostLines().length === 0, 'bar back and host line gone');
      assert.ok((await cli()).some((s) => s.includes('바 쪽 태블릿') && s.includes('connected')), `expected bar connected in CLI; observed ${JSON.stringify(await cli())}`);
      door.end(guest.kept.id); await wait(() => guest.news.some((m) => m.k === 'ended'), 'host-ended guest line closed'); now += 30_000; await door.look(); assert.equal(notices.length, 1, `expected no notice for host-ended device; observed ${JSON.stringify(notices)}`); // not-policy: loss threshold
      host.stop(); back.stop(); await wait(() => door.deviceList().every((d) => !d.connected), 'all remaining devices away');
      now += 30_000; await door.look(); await wait(() => notices.length > 1, 'combined loss notice'); assert.deepEqual(notices.slice(1), ['모든 화면이 끊겼습니다'], `expected one combined notice; observed ${JSON.stringify(notices.slice(1))}`); // not-policy: loss threshold
      const awaySince = door.deviceList().find((d) => d.id === bar.kept.id)?.awaySince;
      assert.ok(awaySince, `expected persisted away timestamp; observed ${JSON.stringify(door.deviceList())}`);
      door.close();
      door = createDeviceDoor({ keys: await doorKeys(root), devices, now: () => now, lookMs: 20, notifyLost, sources: createElanousSources({ runner, ledger: new DecisionLedger({ stateDir: root }), root, configDir: root }) });
      door.listen('127.0.0.1', 0);
      await door.look();
      assert.ok((await cli()).some((s) => s.includes('바 쪽 태블릿') && s.includes(`away since ${awaySince}`)), `expected away timestamp after restart; observed ${JSON.stringify(await cli())}`);
      return { ok: true };
    } catch (error) { return simWorldFailure(error instanceof Error ? error.stack ?? error.message : String(error)); }
    finally { for (const stop of undo.reverse()) stop(); }
  },
}];


export const persistentScenarios: readonly SimWorldScenario[] = [{
  id: 'HOST-TOLD-WHEN-A-SCREEN-IS-LOST',
  title: 'The host sees a connected screen and its loss',
  async run(ctx) {
    const root = join(ctx.universeRoot, 'host-lost-screen');
    const port = await new Promise<number>((resolve, reject) => { const s = createServer(); s.on('error', reject); s.listen(0, '127.0.0.1', () => { const n = (s.address() as { port: number }).port; s.close(() => resolve(n)); }); });
    const runner = new ExecRequestRunner({ root, store: new ExecRequestStore(root), graphs: async () => [], plan: async () => [] });
    const newHouse = () => createHouseDevices({ dir: root, root, runner: () => runner, ledger: new DecisionLedger({ stateDir: root }), federation: () => false, platform: 'darwin', network: async () => ({ id: 'home', address: '127.0.0.1' }), faces: () => 'home', port });
    let house = newHouse();
    const call = async (method: string, path: string, body?: unknown) => { const r = await house.handle(new Request(`http://localhost/v1/house-devices${path}`, { method, ...(body === undefined ? {} : { body: JSON.stringify(body) }) })); return { status: r.status, body: await r.json() as Record<string, unknown> }; };
    const cli = async (...words: string[]) => { const out: string[] = []; const p = new Command().exitOverride(); registerDeviceCommands(p, { call, out: (s) => out.push(s), fail: (s) => { throw new Error(s); } }); await p.parseAsync(['device', ...words], { from: 'user' }); return out.join('\n'); };
    const wait = async <T>(f: () => T | undefined | false, what: string): Promise<T> => { for (let i = 0; i < 500; i++) { const v = f(); if (v) return v; await Bun.sleep(10); } throw new Error(`expected ${what}, observed timeout`); }; // wait-reason: local encrypted device handshake
    let stop: (() => void) | undefined;
    try {
      createDeviceList(root).add('Old screen', 'appletv', rightsFor('appletv'));
      const old = await cli('list');
      assert.match(old, /Old screen \(appletv\).* · away since \d{4}-\d\d-\d\dT/, `expected previously unobserved Old screen away since first observation, observed ${old}`);
      assert.doesNotMatch(old, /connection unknown/, `expected no unknown device status, observed ${old}`);
      await cli('on');
      const news: LineNews[] = []; const line = deviceLine({ address: `127.0.0.1:${port}`, kind: 'appletv', name: 'Bar tablet', news: (m) => news.push(m) }); stop = line.stop;
      const digits = await wait(() => news.find((m) => m.k === 'digits'), 'joining digits');
      await cli('accept', digits.digits);
      await wait(() => news.find((m) => m.k === 'welcome'), 'welcome');
      const connected = await cli('list');
      assert.match(connected, /Bar tablet \(appletv\).* · connected/, `expected connected Bar tablet, observed ${connected}`);
      line.stop(); stop = undefined;
      let away = '';
      for (let i = 0; i < 500; i++) { away = await cli('list'); if (/Bar tablet \(appletv\).* · away since /u.test(away)) break; await Bun.sleep(10); } // wait-reason: local socket close delivery
      assert.match(away, /Bar tablet \(appletv\).* · away since \d{4}-\d\d-\d\dT/, `expected away Bar tablet and timestamp, observed ${away}`);
      house.stop(); house = newHouse();
      const afterRestart = await cli('list');
      assert.equal(afterRestart, away, `expected exact away timestamp after restart, observed ${afterRestart}`);
      const barId = createDeviceList(root).list().find((d) => d.name === 'Bar tablet')!.id, saved = join(root, 'device-connections', `${barId}.json`), moved = `${saved}.saved`;
      renameSync(saved, moved); mkdirSync(saved);
      try { assert.throws(() => createDeviceList(root).connections.get(barId), 'expected an unreadable connection state to fail, not appear as unknown'); }
      finally { rmdirSync(saved); renameSync(moved, saved); }
      await cli('on');
      const reopened = await cli('list');
      assert.equal(reopened, away, `expected exact away timestamp after reopening the door, observed ${reopened}`);
      await noticeScene(join(ctx.universeRoot, 'notices'));
      return { ok: true };
    } catch (error) { return simWorldFailure(error instanceof Error ? error.stack ?? error.message : String(error)); }
    finally { stop?.(); house.stop(); }
  },
}];

async function noticeScene(root: string): Promise<void> {
  mkdirSync(join(root, 'device-door'), { recursive: true });
  writeFileSync(join(root, 'device-door', 'can-do.json'), JSON.stringify({ guests: true }));
  let now = 1_700_000_000_000; // not-policy: a fixed synthetic clock
  const notices: string[] = [], runner = new ExecRequestRunner({ root, store: new ExecRequestStore(root), graphs: async () => [], plan: async () => [] });
  const sources = createElanousSources({ root, configDir: root, runner, ledger: new DecisionLedger({ stateDir: root }), sendPush: async (payload) => { notices.push(payload.body ?? ''); return { attempted: 1, delivered: 1, removed: 0, errors: [] }; } });
  const old = createDeviceList(root, () => now).add('Old screen', 'appletv', rightsFor('appletv'))!;
  const keys = await doorKeys(root), newDoor = () => createDeviceDoor({ keys, devices: createDeviceList(root, () => now), now: () => now, lookMs: 15, sources });
  let door = newDoor();
  const port = door.listen('127.0.0.1', 0), stops: (() => void)[] = [];
  assert.deepEqual(door.connection(old.id), { connected: false, awaySince: '2023-11-14T22:13:20.000Z' }, 'expected unobserved screen away from first observation');
  const wait = async <T>(f: () => T | undefined | false, what: string): Promise<T> => { for (let i = 0; i < 500; i++) { const v = f(); if (v) return v; await Bun.sleep(10); } throw new Error(`expected ${what}, observed timeout`); }; // wait-reason: local device handshake and polling
  const start = async (name: string, decide = false) => {
    const news: LineNews[] = [], line = deviceLine({ address: `127.0.0.1:${port}`, kind: 'appletv', name, news: (m) => news.push(m) }); stops.push(line.stop);
    const digits = await wait(() => news.find((m) => m.k === 'digits'), `${name} digits`);
    assert.equal(door.accept(digits.digits, decide ? { may: ['see', 'decide'], titles: true, answers: true } : {}).ok, true);
    await wait(() => news.find((m) => m.k === 'welcome'), `${name} welcome`);
    const keep = await wait(() => news.find((m) => m.k === 'keep'), `${name} key`);
    return { line, news, kept: keep.kept };
  };
  try {
    let host = await start('Host phone', true); const bar = await start('Bar tablet'); let hall = await start('Hall screen');
    bar.line.stop(); await wait(() => door.connection(bar.kept.id).connected === false, 'bar disconnect');
    now += 29_999; await Bun.sleep(80); assert.deepEqual(notices, [], `expected no notice before 30 seconds, observed ${JSON.stringify(notices)}`);
    now += 1; await wait(() => notices.length > 0, 'one notice at 30 seconds');
    assert.deepEqual(notices, ['Bar tablet has disconnected.'], `expected one named notice, observed ${JSON.stringify(notices)}`);
    const hostWork = await wait(() => host.news.filter((m): m is Extract<LineNews, { k: 'work' }> => m.k === 'work').find((m) => m.list.some((w) => w.name === 'Bar tablet has disconnected.')), 'host device list entry');
    assert.equal(hostWork.list.filter((w) => w.name === 'Bar tablet has disconnected.').length, 1, `expected exactly one Bar tablet host entry, observed ${JSON.stringify(hostWork.list)}`);
    now += 10_000; await Bun.sleep(80); assert.deepEqual(notices, ['Bar tablet has disconnected.'], `expected no repeated notice, observed ${JSON.stringify(notices)}`);
    host.line.stop(); hall.line.stop(); door.close(); door = newDoor(); door.listen('127.0.0.1', port);
    const reconnect = async (kept: typeof bar.kept, name: string) => { const news: LineNews[] = [], line = deviceLine({ address: `127.0.0.1:${port}`, kind: 'appletv', name, kept, news: (m) => news.push(m) }); stops.push(line.stop); await wait(() => news.find((m) => m.k === 'welcome'), `${name} returns after restart`); return { line, news, kept }; };
    host = await reconnect(host.kept, 'Host phone'); hall = await reconnect(hall.kept, 'Hall screen');
    await wait(() => host.news.some((m) => m.k === 'work' && m.list.some((w) => w.name === 'Bar tablet has disconnected.')), 'restored host list entry');
    await Bun.sleep(80); assert.deepEqual(notices, ['Bar tablet has disconnected.'], `expected no repeated notice after restart, observed ${JSON.stringify(notices)}`);
    const backNews: LineNews[] = [], back = deviceLine({ address: `127.0.0.1:${port}`, kind: 'appletv', name: 'Bar tablet', kept: bar.kept, news: (m) => backNews.push(m) }); stops.push(back.stop);
    await wait(() => backNews.find((m) => m.k === 'welcome'), 'bar reconnect');
    await wait(() => { const last = host.news.filter((m): m is Extract<LineNews, { k: 'work' }> => m.k === 'work').at(-1); return last && !last.list.some((w) => w.name === 'Bar tablet has disconnected.'); }, 'host list entry removed');
    assert.equal(door.end(hall.kept.id), true, 'expected host to end Hall screen');
    now += 30_000; await Bun.sleep(80); // wait-reason: let the real door tick after the synthetic threshold
    assert.deepEqual(notices, ['Bar tablet has disconnected.'], `expected no notice for host-ended Hall screen, observed ${JSON.stringify(notices)}`);
    const afterEnd = host.news.filter((m): m is Extract<LineNews, { k: 'work' }> => m.k === 'work').at(-1);
    assert.ok(afterEnd && !afterEnd.list.some((w) => w.name === 'Hall screen has disconnected.'), `expected no host entry for ended Hall screen, observed ${JSON.stringify(afterEnd)}`);
    const extra = [];
    for (let i = 0; i < 7; i++) extra.push(await start(`Extra screen ${i + 1}`)); // not-policy: seven extras make nine connected devices
    const allAway = [{ line: host.line, kept: host.kept }, { line: back, kept: bar.kept }, ...extra];
    assert.equal(allAway.length, 9, `expected nine connected devices, observed ${allAway.length}`);
    assert.ok(allAway.every((d) => door.connection(d.kept.id).connected === true), 'expected all nine devices connected before simultaneous loss');
    for (const device of allAway) device.line.stop();
    await wait(() => allAway.every((d) => door.connection(d.kept.id).connected === false), 'all nine devices away');
    now += 30_000; await wait(() => notices.length === 2, 'one aggregate notice');
    assert.deepEqual(notices, ['Bar tablet has disconnected.', '모든 화면이 끊겼습니다'], `expected one aggregate notice and none for ended Hall screen, observed ${JSON.stringify(notices)}`);
    now += 40_000; await Bun.sleep(80); // wait-reason: let the real door tick again during the same outage
    assert.deepEqual(notices, ['Bar tablet has disconnected.', '모든 화면이 끊겼습니다'], `expected one Korean aggregate notice for nine devices without repeats, observed ${JSON.stringify(notices)}`);
    const again = async (kept: typeof bar.kept, name: string) => { const news: LineNews[] = [], line = deviceLine({ address: `127.0.0.1:${port}`, kind: 'appletv', name, kept, news: (m) => news.push(m) }); stops.push(line.stop); await wait(() => news.find((m) => m.k === 'welcome'), `${name} returns`); return line; };
    await again(host.kept, 'Host phone'); const ordinary = await again(bar.kept, 'Bar tablet');
    writeFileSync(join(root, 'device-door', 'can-do.json'), JSON.stringify({ guests: false }));
    ordinary.stop(); await wait(() => door.connection(bar.kept.id).connected === false, 'ordinary-day disconnect');
    now += 30_000; await Bun.sleep(80);
    assert.deepEqual(notices, ['Bar tablet has disconnected.', '모든 화면이 끊겼습니다'], `expected no ordinary-day notice, observed ${JSON.stringify(notices)}`);
  } finally { for (const stop of stops.reverse()) stop(); door.close(); }
}
