import assert from 'node:assert/strict';
import { installedGraphs } from '../../../exec-requests/planner.js';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { createServer } from 'node:net';
import { Command } from 'commander';
import { observeGuestDoor, registerGuestsCheckCommands } from '../../../cli/guests-check-cli.js';
import { setElanousConfigDir, resetElanousConfigDir } from '../../../elanous-config-dir.js';
import { canDoFile, HOME_GRAPHS } from '../../../device-door/can-do.js';
import { createDeviceList, rightsFor } from '../../../device-door/device-list.js';
import { deviceLine, type LineNews } from '../../../device-door/device-line.js';
import { createHouseDevices } from '../../../device-door/house-devices.js';
import { ExecRequestRunner } from '../../../exec-requests/runner.js';
import { ExecRequestStore } from '../../../exec-requests/store.js';
import { checkReady, type ReadyDeps } from '../../../device-door/ready-check.js';
import { simCli } from '../../in-process-cli.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GUEST-DAY-CHECK-BEFORE-DOORS-REST-OPEN', title: 'Guest readiness observes the live door without changing it',
  async run(ctx) {
    const root = join(ctx.universeRoot, 'readiness');
    mkdirSync(dirname(canDoFile(root)), { recursive: true });
    writeFileSync(canDoFile(root), JSON.stringify({ guests: true, graphs: HOME_GRAPHS }), { mode: 0o600 });
    writeFileSync(join(root, 'acp-token'), 'scene-token', { mode: 0o600 });
    const runner = new ExecRequestRunner({ root, store: new ExecRequestStore(root), callLLM: async () => 'ready' });
    const port = await new Promise<number>((resolve, reject) => { const probe = createServer(); probe.on('error', reject); probe.listen(0, '127.0.0.1', () => { const address = probe.address(); if (!address || typeof address === 'string') { reject(new Error('No port')); return; } probe.close(() => resolve(address.port)); }); });
    const house = createHouseDevices({ dir: root, root, runner: () => runner, federation: () => false, platform: 'darwin', network: async () => ({ id: 'home', address: '127.0.0.1' }), port });
    const server = Bun.serve({ hostname: '127.0.0.1', port: 0, fetch: (request) => house.handle(request) });
    const old = process.env.ELANOUS_NEXUS_URL;
    process.env.ELANOUS_NEXUS_URL = `http://127.0.0.1:${server.port}`;
    setElanousConfigDir(root);
    let line: ReturnType<typeof deviceLine> | undefined;
    try {
      const startup = await simCli(['--help'], { mode: 'spawn', allowPaths: [[]], stateRoot: join(root, 'cli-state') });
      assert.equal(startup.exitCode, 0, `shipped CLI failed to start: ${startup.stderr}`);
      assert.ok(startup.stdout.includes('Usage:'), 'shipped CLI must print usage');
      let missing = '', ai = true, internet = true, ac = true, awake = true, disk = 2 * 1024 ** 3;
      const deps: ReadyDeps = { root, door: observeGuestDoor, graphs: async () => (await installedGraphs()).filter((graph) => graph.id !== missing), ai: async () => ai ? 'ready' : '', internet: async () => internet, power: async () => ({ ac, awake }), disk: async () => disk };
      const run = async () => { const lines: string[] = []; let code = -1; const program = new Command(); registerGuestsCheckCommands(program, deps, (line) => lines.push(line), (n) => { code = n; }); await program.parseAsync(['guests', 'check'], { from: 'user' }); return { lines, code }; };
      // A closed door is observed without making a key or opening a listener.
      const closed = await run(); assert.equal(closed.code, 1); assert.equal(closed.lines.filter((s) => s.startsWith('고칠 것:')).length, 2, `expected the closed door and no joined screen; observed ${JSON.stringify(closed.lines)}`);
      assert.equal((await observeGuestDoor()).open, false);
      const made = createDeviceList(root).add('Living room', 'lg', rightsFor('lg')); assert.ok(made);
      const away = await run(); assert.equal(away.code, 1);
      const failures = away.lines.filter((s) => s.startsWith('고칠 것:')); assert.equal(failures.length, 2);
      assert.ok(failures.some((s) => s.includes('Living room') && s.includes(join(root, 'devices.json'))));
      const again = await run(), timeless = (said: typeof away) => ({ ...said, lines: said.lines.map((text) => text.replace(/\d+\.\d초/u, '')) }); assert.deepEqual(timeless(again), timeless(away)); // how long the AI took differs by itself
      // The actual open door must also be reported, not a hard-coded closed value.
      const opened = await house.handle(new Request('http://local/v1/house-devices/door', { method: 'POST', body: JSON.stringify({ on: true }) }));
      assert.equal(opened.status, 200);
      assert.equal((await observeGuestDoor()).open, true);
      const openAway = await run(); assert.equal(openAway.code, 1); assert.equal(openAway.lines.filter((s) => s.startsWith('고칠 것:')).length, 1);
      assert.ok(openAway.lines.some((s) => s.includes('Living room') && s.includes(join(root, 'devices.json'))));
      // Join a second device through the real door, and remove the deliberately away record.
      assert.equal(createDeviceList(root).end(made.id), true);
      writeFileSync(canDoFile(root), '{}', { mode: 0o600 });
      const news: LineNews[] = [];
      line = deviceLine({ address: `127.0.0.1:${port}`, kind: 'lg', name: 'Living room', news: (event) => news.push(event) });
      const wait = async (test: () => boolean) => { for (let n = 0; n < 600; n++) { if (test()) return; await Bun.sleep(10); } throw new Error(`device handshake timed out: ${JSON.stringify(news)}`); }; // wait-reason: socket handshake is asynchronous; not-policy: local simulation deadline
      await wait(() => news.some((event) => event.k === 'digits'));
      const digits = news.find((event) => event.k === 'digits'); assert.ok(digits && digits.k === 'digits');
      const accepted = await house.handle(new Request('http://local/v1/house-devices/accept', { method: 'POST', body: JSON.stringify({ digits: digits.digits }) }));
      assert.equal((await accepted.json() as { ok: boolean }).ok, true);
      await wait(() => news.some((event) => event.k === 'welcome'));
      writeFileSync(canDoFile(root), JSON.stringify({ guests: true, graphs: HOME_GRAPHS }), { mode: 0o600 });
      const good = await run(); assert.equal(good.code, 0); const all = 17; assert.equal(good.lines.length, all); assert.ok(good.lines.every((s) => s.startsWith('🟢')));
      let clock = 0; const waits: number[] = [];
      const timed = await checkReady({ ...deps, ai: () => new Promise<string>(() => {}), now: () => clock,
        timeout: async <T>(work: Promise<T>, ms: number): Promise<T> => {
          waits.push(ms);
          if (ms === 15_000) { clock = 15_000; throw new Error('timeout'); }
          return work;
        } });
      assert.equal(waits.filter(ms => ms === 15_000).length, 1, 'AI deadline must be 15000 ms');
      assert.equal(timed.exitCode, 1);
      assert.deepEqual(timed.lines.map((l) => l.id.replace(/^device:.*/u, 'device')), ['door', 'device', 'guest-mode', 'short-text', 'guest-drawing', 'guest-book', 'guest-translation', 'guest-toast', 'guest-words', 'offer', 'occasion', 'facts', 'ai', 'internet', 'power', 'sleep', 'disk'], 'every line of the check by its name: none may go when a new one comes');
      assert.equal(timed.lines.filter(item => !item.ok).length, 1);
      assert.ok(timed.lines.some(item => item.id === 'ai' && !item.ok && item.text.includes('15.0')));
      const one = async (label: string, action: () => void, restore: () => void, expected: string, remedy: string) => {
        action(); try { const result = await run(); const red = result.lines.filter((s) => s.startsWith('고칠 것:')); assert.equal(result.code, 1, label); assert.equal(result.lines.length, all, label); assert.equal(red.length, 1, label); assert.ok(red[0]!.includes(expected), `${label}: ${red[0]}`); assert.ok(red[0]!.includes(remedy), label); } finally { restore(); }
      };
      await one('guest mode', () => writeFileSync(canDoFile(root), '{}', { mode: 0o600 }), () => writeFileSync(canDoFile(root), JSON.stringify({ guests: true, graphs: HOME_GRAPHS }), { mode: 0o600 }), '손님 모드', '손님 모드를 켜세요');
      for (const id of ['short-text', 'guest-drawing', 'guest-book', 'guest-translation', 'guest-toast']) await one(id, () => { missing = id; }, () => { missing = ''; }, id, '그래프 설치를 확인하세요');
      await one('AI', () => { ai = false; }, () => { ai = true; }, 'ai:', 'AI 로그인을 확인하세요');
      await one('internet', () => { internet = false; }, () => { internet = true; }, 'internet:', '인터넷 연결을 확인하세요');
      await one('power', () => { ac = false; }, () => { ac = true; }, 'power:', '전원 어댑터를 연결하세요');
      await one('sleep', () => { awake = false; }, () => { awake = true; }, 'sleep:', '잠자기를 끄세요');
      await one('disk', () => { disk = 0; }, () => { disk = 2 * 1024 ** 3; }, 'disk:', '저장 공간을 확보하세요');
      assert.equal((await run()).code, 0);
      return { ok: true };
    } catch (error) { return simWorldFailure(error instanceof Error ? error.stack ?? error.message : String(error)); }
    finally { line?.stop(); house.stop(); server.stop(true); resetElanousConfigDir(); if (old === undefined) delete process.env.ELANOUS_NEXUS_URL; else process.env.ELANOUS_NEXUS_URL = old; }
  },
}];
