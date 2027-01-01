// OPS-VALUES-MONEY-KEYS: an isolated operator-to-reader lifecycle scene.
import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { OpsValueStore } from './store.js';
import { resetOpsValuesMemo, setOpsValue, syncSnapshot, unsetOpsValue, withOpsValues } from './live.js';

const key = 'burst-actuators.yaml#hand_pool.budget_usd_per_day';
const baseline = { hand_pool: { budget_usd_per_day: 9 } }; // 출처: #48033 signed ledger test fixture

test('money scene: unsigned request is audited, signed change reaches reader, signed unset restores default', async () => {
  const root = mkdtempSync(join(tmpdir(), 'ops-money-scene-'));
  try {
    const read = () => withOpsValues('burst-actuators.yaml', baseline, { stateRoot: root });
    expect(read()).toEqual(baseline);
    const denied = await setOpsValue({ key, value: '17', by: 'OP', why: 'scene' }, { stateRoot: root });
    expect(denied.ok).toBe(false);
    expect(read()).toEqual(baseline);
    syncSnapshot({ stateRoot: root });
    expect((await setOpsValue({ key, value: '17', by: 'CROWN', why: 'CEO «scene approved»' }, { stateRoot: root })).ok).toBe(true);
    expect(read()).toEqual({ hand_pool: { budget_usd_per_day: 17 } }); // 출처: #48033 signed ledger test fixture
    expect((await unsetOpsValue(key, 'CROWN', 'CEO «scene complete»', { stateRoot: root })).ok).toBe(true);
    expect(read()).toEqual(baseline);
    const store = OpsValueStore.open(root)!;
    try {
      const history = store.history(key);
      expect(history.map(row => row.type)).toEqual(['unset', 'set', 'rejected']);
      expect(history[0].after).toBe(history[1].before);
      expect(history[1].after).toBe(17);
    } finally { store.close(); }
  } finally {
    resetOpsValuesMemo();
    rmSync(root, { recursive: true, force: true });
  }
});
