// GUEST-COMPUTER-STAYS-AWAKE — The computer of the evening does not fall asleep while guests are here
import assert from 'node:assert/strict';
import { mkdirSync } from 'node:fs';
import { createServer } from 'node:net';
import { join } from 'node:path';
import { DecisionLedger } from '../../../decisions/decision-ledger.js';
import { deviceLine, type LineNews } from '../../../device-door/device-line.js';
import { guestsOff, guestsOn, guestsStatus } from '../../../device-door/guest-day.js';
import { createHouseDevices } from '../../../device-door/house-devices.js';
import type { StayAwakeBackend } from '../../../device-door/stay-awake.js';
import { ExecRequestRunner } from '../../../exec-requests/runner.js';
import { ExecRequestStore } from '../../../exec-requests/store.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

interface FakeHolder {
  readonly id: number;
  readonly platform: 'darwin' | 'win32';
  readonly pid: number;
  readonly onLost: () => void;
}

const freePort = (): Promise<number> =>
  new Promise((resolve) => {
    const server = createServer().listen(0, '127.0.0.1', () => {
      const port = (server.address() as { port: number }).port;
      server.close(() => resolve(port));
    });
  });

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'GUEST-COMPUTER-STAYS-AWAKE',
    title: 'The computer of the evening does not fall asleep while guests are here',
    async run(ctx) {
      const root = join(ctx.universeRoot, 'guest-stays-awake');
      mkdirSync(root, { recursive: true });
      const holders: FakeHolder[] = [];
      let nextHolder = 0;

      const makeOs = (pid: number): StayAwakeBackend => ({
        acquire(platform, _pid, onLost) {
          const entry: FakeHolder = { id: ++nextHolder, platform, pid, onLost };
          holders.push(entry);
          return () => {
            const idx = holders.indexOf(entry);
            if (idx >= 0) holders.splice(idx, 1);
          };
        },
      });
      const crashPid = (pid: number): void => {
        for (let i = holders.length - 1; i >= 0; i--) {
          if (holders[i]!.pid === pid) {
            const [removed] = holders.splice(i, 1);
            removed!.onLost();
          }
        }
      };
      // wait-reason: the real house-devices watcher polls on a short local interval
      const wait = async (check: () => boolean, what: string): Promise<void> => {
        for (let n = 0; n < 300; n++) {
          if (check()) return;
          await Bun.sleep(10); // not-policy: bounded local wait for watcher tick
        }
        throw new Error(`expected ${what}, observed holders=${JSON.stringify(holders.map((h) => ({ platform: h.platform, pid: h.pid })))}`);
      };

      const port1 = await freePort();
      const runner = new ExecRequestRunner({ root, store: new ExecRequestStore(root), graphs: async () => [], plan: async () => [] });
      const house1 = createHouseDevices({
        dir: root,
        root,
        runner: () => runner,
        ledger: new DecisionLedger({ stateDir: root }),
        platform: 'darwin',
        federation: () => false,
        network: async () => ({ id: 'home', address: '127.0.0.1' }),
        port: port1,
        lookMs: 15, // not-policy: fast local sim watcher
        stayAwake: makeOs(1001),
      });
      const stops: (() => void)[] = [() => house1.stop()];

      try {
        house1.start();
        const open1 = await house1.handle(new Request('http://owner.invalid/v1/house-devices/door', { method: 'POST', body: JSON.stringify({ on: true }) }));
        assert.equal(open1.status, 200, 'expected owner door open');

        // Pair one real screen through the real door.
        const news: LineNews[] = [];
        const line = deviceLine({ address: `127.0.0.1:${port1}`, kind: 'lg', name: '거실', news: (m) => news.push(m) });
        stops.push(line.stop);
        let digits: string | undefined;
        await wait(() => { const d = news.find((m) => m.k === 'digits'); digits = d?.k === 'digits' ? d.digits : undefined; return !!digits; }, 'pairing digits');
        const accepted = await house1.handle(new Request('http://owner.invalid/v1/house-devices/accept', { method: 'POST', body: JSON.stringify({ digits }) }));
        assert.equal(accepted.status, 200, 'expected device accepted');
        await wait(() => news.some((m) => m.k === 'welcome'), 'welcome on screen');

        // C1: off initially, then guestsOn starts exactly one holder; duplicate guestsOn keeps one; guestsOff ends it.
        assert.equal(holders.length, 0, `expected 0 holders before guest day, observed ${holders.length}`);
        assert.equal(guestsStatus(root), 'Guests are not here.');

        guestsOn(root, 'Evening party');
        await wait(() => holders.length === 1, '1 holder after guestsOn');
        assert.equal(holders[0]!.pid, 1001);
        assert.equal(holders[0]!.platform, 'darwin');

        guestsOn(root, 'Evening party (second call)');
        await Bun.sleep(50); // not-policy: let multiple watcher ticks run to verify no duplicate holder
        assert.equal(holders.length, 1, `expected duplicate guestsOn to keep exactly 1 holder, observed ${holders.length}`);

        const acStatus = guestsStatus(root, { onBattery: () => false });
        assert.ok(acStatus.includes('잠들지 않게 하고 있습니다'), `expected stay-awake status, observed ${acStatus}`);
        assert.equal(acStatus.includes('the lid and the battery still decide'), false, `expected no battery notice on AC, observed ${acStatus}`);

        // E2: laptop on battery reports that the lid and battery still decide.
        const battStatus = guestsStatus(root, { onBattery: () => true });
        assert.ok(battStatus.includes('잠들지 않게 하고 있습니다'), `expected stay-awake status on battery, observed ${battStatus}`);
        assert.ok(battStatus.includes('the lid and the battery still decide'), `expected battery notice, observed ${battStatus}`);

        guestsOff(root);
        await wait(() => holders.length === 0, '0 holders after guestsOff');
        assert.equal(guestsStatus(root), 'Guests are not here.');
        ctx.recorder.step('c1-activate-dedup-deactivate');

        // C2 + E1 + U1: guest day on -> hard crash ends holder -> restart holds again -> off ends it.
        guestsOn(root, 'Evening party');
        await wait(() => holders.length === 1, '1 holder before crash');
        crashPid(1001);
        assert.equal(holders.length, 0, `expected 0 holders immediately after crash, observed ${holders.length}`);
        house1.stop();

        const port2 = await freePort();
        const house2 = createHouseDevices({
          dir: root,
          root,
          runner: () => runner,
          ledger: new DecisionLedger({ stateDir: root }),
          platform: 'darwin',
          federation: () => false,
          network: async () => ({ id: 'home', address: '127.0.0.1' }),
          port: port2,
          lookMs: 15, // not-policy: fast local sim watcher
          stayAwake: makeOs(1002),
        });
        stops.push(() => house2.stop());
        house2.start();
        await wait(() => holders.length === 1, '1 holder after restart during guest day');
        assert.equal(holders[0]!.pid, 1002);

        guestsOff(root);
        await house2.handle(new Request('http://owner.invalid/v1/house-devices', { method: 'GET' }));
        await wait(() => holders.length === 0, '0 holders after guestsOff on restarted Elanous');
        ctx.recorder.step('c2-e1-u1-crash-restart-off');

        // Windows platform check.
        const winHouse = createHouseDevices({
          dir: root,
          root,
          runner: () => runner,
          ledger: new DecisionLedger({ stateDir: root }),
          platform: 'win32',
          federation: () => false,
          network: async () => ({ id: 'home', address: '127.0.0.1' }),
          port: await freePort(),
          lookMs: 15, // not-policy: fast local sim watcher
          stayAwake: makeOs(1003),
        });
        stops.push(() => winHouse.stop());
        guestsOn(root, 'Windows evening');
        winHouse.start();
        await wait(() => holders.length === 1 && holders[0]!.platform === 'win32', '1 win32 holder');
        guestsOff(root);
        await winHouse.handle(new Request('http://owner.invalid/v1/house-devices', { method: 'GET' }));
        await wait(() => holders.length === 0, '0 holders after win32 guestsOff');

        ctx.recorder.event('stay-awake-verified', { holdersAtEnd: holders.length });
        return { ok: true };
      } catch (error) {
        return simWorldFailure(error instanceof Error ? error.stack ?? error.message : String(error));
      } finally {
        for (const stop of stops.reverse()) stop();
      }
    },
  },
  {
    id: 'GOAL-LAND-REPAIR-63698-PROOF',
    title: 'Guest computer scene records valid walk rounds',
    async run(ctx) {
      let steps = 0;
      const recorder = {
        ...ctx.recorder,
        step(node: string, round?: number | null) {
          if (round != null && typeof round !== 'number') throw new Error(`Invalid walk round for ${node}`);
          steps++;
          ctx.recorder.step(node, round);
        },
      };
      const result = await simWorldScenarios[0]!.run({ ...ctx, recorder });
      if (!result.ok) return result;
      if (steps !== 2) return simWorldFailure(`Expected 2 recorded steps, got ${steps}`);
      return { ok: true };
    },
  },
];
