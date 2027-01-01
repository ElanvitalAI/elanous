import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { Command } from 'commander';
import { registerGuestsCheckCommands } from '../../../cli/guests-check-cli.js';
import { DecisionLedger } from '../../../decisions/decision-ledger.js';
import { canDoFile, HOME_GRAPHS } from '../../../device-door/can-do.js';
import { deviceLine, type LineNews } from '../../../device-door/device-line.js';
import { createDeviceList, doorKeys } from '../../../device-door/device-list.js';
import { createDeviceDoor } from '../../../device-door/door.js';
import { createElanousSources } from '../../../device-door/elanous-sources.js';
import { checkReady, GUEST_WISHES, type ReadyDeps } from '../../../device-door/ready-check.js';
import { installedGraphs } from '../../../exec-requests/planner.js';
import { ExecRequestRunner } from '../../../exec-requests/runner.js';
import { ExecRequestStore } from '../../../exec-requests/store.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GUEST-DAY-CHECK-BEFORE-DOORS', title: 'Readiness before the guests arrive',
  async run(ctx) {
    const root = join(ctx.universeRoot, 'guest-check'); mkdirSync(dirname(canDoFile(root)), { recursive: true });
    writeFileSync(canDoFile(root), JSON.stringify({ guests: true, graphs: HOME_GRAPHS }), { mode: 0o600 });
    const devices = createDeviceList(root), runner = new ExecRequestRunner({ root, store: new ExecRequestStore(root), callLLM: async () => 'ready' });
    const door = createDeviceDoor({ keys: await doorKeys(root), devices, sources: createElanousSources({ runner, ledger: new DecisionLedger({ stateDir: root }), root, configDir: root }) });
    const news: LineNews[] = [];
    const line = deviceLine({ address: `127.0.0.1:${door.listen('127.0.0.1', 0)}`, kind: 'lg', name: '거실', news: (m) => news.push(m) });
    try {
      const wait = async (test: () => boolean) => { for (let n = 0; n < 600; n++) { if (test()) return; await Bun.sleep(10); } throw new Error('device did not connect'); }; // wait-reason: the real socket handshake is asynchronous; not-policy: six seconds covers local setup
      await wait(() => news.some((m) => m.k === 'digits'));
      const digits = news.find((m) => m.k === 'digits'); assert.ok(digits && digits.k === 'digits');
      assert.ok(door.accept(digits.digits).ok); await wait(() => news.some((m) => m.k === 'welcome'));
      const graphs = await installedGraphs();
      let away = false, ai = true, net = true, ac = true, awake = true, disk = 2 * 1024 ** 3, missing = '', opened = true, clock = 0; // not-policy: two GiB makes the simulated disk comfortably free
      const deps: ReadyDeps = { root, now: () => clock, graphs: async () => graphs.filter((g) => g.id !== missing),
        door: async () => ({ open: opened && door.isOpen(), devices: devices.list().map((d) => ({ id: d.id, name: d.name, connected: !away })) }),
        ai: async () => { if (!ai) throw new Error('logged out'); return 'ready'; }, internet: async () => net, power: async () => ({ ac, awake }), disk: async () => disk };
      const run = async () => { const lines: string[] = []; let code = -1; const cmd = new Command(); registerGuestsCheckCommands(cmd, deps, (s) => lines.push(s), (n) => { code = n; }); await cmd.parseAsync(['node', 'eln', 'guests', 'check']); return { lines, code }; };
      const good = await run(); assert.equal(good.code, 0); assert.ok(good.lines.every((l) => l.startsWith('🟢')));
      const one = async (id: string, change: () => void, restore: () => void) => { change(); const result = await checkReady(deps); const red = result.lines.filter((l) => !l.ok); assert.equal(result.exitCode, 1); assert.equal(red.length, 1, `${id}: ${JSON.stringify(red)}`); assert.ok(red[0]!.id.startsWith(id), `${id}: ${red[0]!.id}`); assert.match(red[0]!.text, /고칠 것:/u); restore(); };
      await one('door', () => { opened = false; }, () => { opened = true; });
      await one('device:', () => { away = true; }, () => { away = false; });
      await one('guest-mode', () => writeFileSync(canDoFile(root), '{}', { mode: 0o600 }), () => writeFileSync(canDoFile(root), JSON.stringify({ guests: true, graphs: HOME_GRAPHS }), { mode: 0o600 }));
      for (const id of GUEST_WISHES) await one(id, () => { missing = id; }, () => { missing = ''; });
      await one('ai', () => { ai = false; }, () => { ai = true; });
      await one('internet', () => { net = false; }, () => { net = true; });
      await one('power', () => { ac = false; }, () => { ac = true; });
      await one('sleep', () => { awake = false; }, () => { awake = true; });
      await one('disk', () => { disk = 0; }, () => { disk = 2 * 1024 ** 3; }); // not-policy: restore the simulated disk
      away = true; ai = false; const both = await run(); assert.equal(both.code, 1); assert.equal(both.lines.filter((l) => l.startsWith('고칠 것:')).length, 2); assert.ok(both.lines.some((l) => l.includes('거실') && l.includes('devices.json')));
      ai = true; away = false;
      const timed = await checkReady({ ...deps, ai: () => new Promise(() => {}), timeout: async <T>(work: Promise<T>, ms: number) => { if (ms === 15_000) { clock += ms; throw new Error('timeout'); } return work; } }); // not-policy: the required fifteen-second limit is advanced by the fake clock
      assert.equal(timed.exitCode, 1); assert.equal(timed.lines.filter((l) => !l.ok).length, 1); assert.match(timed.lines.find((l) => l.id === 'ai')!.text, /15\.0초/u); assert.equal(timed.lines.length, good.lines.length);
      return { ok: true };
    } catch (error) { return simWorldFailure(error instanceof Error ? error.stack ?? error.message : String(error)); }
    finally { line.stop(); door.close(); }
  },
}];
