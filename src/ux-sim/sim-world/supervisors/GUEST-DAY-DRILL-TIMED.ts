import assert from 'node:assert/strict';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { DecisionLedger } from '../../../decisions/decision-ledger.js';
import { bounded } from '../../../cli/guests-drill-cli.js';
import { createDeviceList, doorKeys } from '../../../device-door/device-list.js';
import { createDeviceDoor } from '../../../device-door/door.js';
import { createElanousSources } from '../../../device-door/elanous-sources.js';
import { formatDrill, observeDrill, readDrills, startDrill } from '../../../device-door/drill.js';
import { ExecRequestRunner } from '../../../exec-requests/runner.js';
import { ExecRequestStore } from '../../../exec-requests/store.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GUEST-DAY-DRILL-TIMED', title: 'A host times a cold restart',
  async run(ctx) {
    const root = join(ctx.universeRoot, 'guest-drill'); mkdirSync(root, { recursive: true });
    let close = () => {};
    try {
      assert.equal(await bounded(Promise.resolve('ready')), 'ready', 'expected a successful probe to preserve its answer');
      assert.equal(await bounded(Promise.reject(new Error('unavailable'))), undefined, 'expected a failed probe to remain unknown');
      assert.equal(await bounded(new Promise<string>(() => {})), undefined, 'expected an unanswered probe to time out as unknown');
      const make = async () => {
        const runner = new ExecRequestRunner({ root, store: new ExecRequestStore(root), graphs: async () => [], callLLM: async () => 'ready' });
        const door = createDeviceDoor({ keys: await doorKeys(root), devices: createDeviceList(root), sources: createElanousSources({ runner, ledger: new DecisionLedger({ stateDir: root }), root, configDir: root }) });
        door.listen('127.0.0.1', 0); return door;
      };
      assert.equal(observeDrill(root, ['elanous'], 0), null, 'expected no measurement without a drill; observed a run');
      assert.deepEqual(readDrills(root), [], 'expected no saved drills before start; observed records');
      let door = await make(); close = () => door.close();
      const screens = [{ id: 'a', name: '거실' }, { id: 'b', name: '부엌' }, { id: 'c', name: '복도' }];
      startDrill(root, screens, 1000); // not-policy: synthetic wall-clock origin
      door.close(); door = await make();
      assert.equal(door.isOpen(), true, 'expected restarted real door open; observed closed');
      const first = observeDrill(root, ['elanous', 'internet', 'ai', 'door', 'guest-mode', 'screen:a'], 6000)!; // not-policy: first screen returns after five seconds
      assert.equal(first.steps.find((s) => s.id === 'screen:a')?.elapsedMs, 5000, 'expected 거실 at 5s; observed another time'); // not-policy: synthetic time
      const second = observeDrill(root, ['screen:b'], 71000)!; // not-policy: second screen returns after seventy seconds
      assert.equal(second.steps.find((s) => s.id === 'screen:b')?.elapsedMs, 70000, 'expected 부엌 at 70s; observed another time'); // not-policy: synthetic time
      const done = observeDrill(root, [], 601000)!; // not-policy: ten-minute deadline from the start
      assert.ok(formatDrill(done).some((line) => line.includes('복도') && line.includes('돌아오지 않음')), `expected 복도 missing; observed ${formatDrill(done).join('; ')}`);
      assert.equal(done.steps.filter((s) => s.elapsedMs === null).length, 1, `expected one missing step; observed ${JSON.stringify(done.steps)}`);
      startDrill(root, screens, 700000); // not-policy: a later second rehearsal
      const saved = readDrills(root);
      assert.equal(saved.length, 2, `expected two runs; observed ${saved.length}`);
      assert.equal(saved[0]!.steps.find((s) => s.id === 'screen:b')?.elapsedMs, 70000, 'expected first run retained at 70s; observed a different value'); // not-policy: synthetic time
      assert.ok(saved[1]!.steps.every((s) => s.elapsedMs === null), `expected second run reset; observed ${JSON.stringify(saved[1])}`);
      return { ok: true };
    } catch (error) { return simWorldFailure(error instanceof Error ? error.stack ?? error.message : String(error)); }
    finally { close(); }
  },
}];
