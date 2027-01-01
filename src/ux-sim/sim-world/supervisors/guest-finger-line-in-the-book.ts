import assert from 'node:assert/strict';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { DecisionLedger } from '../../../decisions/decision-ledger.js';
import { deviceLine, type LineNews } from '../../../device-door/device-line.js';
import { createDeviceList, doorKeys } from '../../../device-door/device-list.js';
import { createDeviceDoor } from '../../../device-door/door.js';
import { createElanousSources } from '../../../device-door/elanous-sources.js';
import { ExecRequestRunner } from '../../../exec-requests/runner.js';
import { ExecRequestStore } from '../../../exec-requests/store.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GUEST-FINGER-LINE-IN-THE-BOOK', title: 'The door refuses invalid ink',
  async run(ctx) {
    const root = join(ctx.universeRoot, 'ink'); mkdirSync(root, { recursive: true });
    const store = new ExecRequestStore(root), runner = new ExecRequestRunner({ root, store });
    const door = createDeviceDoor({ root, keys: await doorKeys(root), devices: createDeviceList(root), lookMs: 15, sources: createElanousSources({ runner, ledger: new DecisionLedger({ stateDir: root }), root, configDir: root }) });
    const news: LineNews[] = [], line = deviceLine({ address: `127.0.0.1:${door.listen('127.0.0.1', 0)}`, kind: 'ipad', name: 'Tablet', news: m => news.push(m) });
    const wait = async <T>(find: () => T | undefined, what: string): Promise<T> => { for (let n = 0; n < 600; n++) { const v = find(); if (v) return v; await Bun.sleep(10); } throw new Error(`Expected ${what}; observed no reply within six seconds`); }; // wait-reason: asynchronous device connection
    try {
      const digits = await wait(() => news.find(m => m.k === 'digits'), 'pairing digits');
      assert.equal(door.accept((digits as { digits: string }).digits, { may: ['see', 'say'], titles: true, answers: true }).ok, true);
      await wait(() => news.find(m => m.k === 'welcome'), 'welcome');
      const ask = async (id: string, strokes: unknown) => {
        assert.equal(line.send({ k: 'ink', id, strokes }), true, 'expected a connected device');
        return await wait(() => news.find(m => (m.k === 'ok' || m.k === 'no') && m.id === id) as Extract<LineNews, { k: 'ok' | 'no' }> | undefined, `reply for ${id}`);
      };
      const outside = await ask('outside', [[[1.1, 0]]]);
      assert.deepEqual([outside.k, outside.why, outside.text], ['no', 'ink', 'Keep all strokes inside the sheet and use at most 4,000 points.']);
      const tooMany = await ask('many', [Array.from({ length: 4001 }, () => [0, 0])]);
      assert.deepEqual([tooMany.k, tooMany.why, tooMany.text], ['no', 'ink', 'Keep all strokes inside the sheet and use at most 4,000 points.']);
      const cap = await ask('cap', [Array.from({ length: 4000 }, () => [0, 0])]);
      assert.deepEqual([cap.k, cap.why], ['no', 'unavailable']);
      const empty = await ask('empty', []); assert.deepEqual([empty.k, empty.why], ['no', 'unavailable']);
      return { ok: true };
    } catch (error) { return simWorldFailure(error instanceof Error ? error.stack ?? error.message : String(error)); }
    finally { line.stop(); door.close(); }
  },
}];
