import assert from 'node:assert/strict';
import { readFileSync, utimesSync, writeFileSync } from 'node:fs';
import { getElanousConfigDir } from '../../../elanous-config-dir.js';
import { adoptSeat, readSeats, seatsFile } from '../../../kit/compute-grant/client.js';
import { userConfigPath } from '../../../nexus/config/paths.js';
import { readUserConfig, writeUserConfig } from '../../../nexus/config/user-config.js';
import { ProjectStore } from '../../../project/project-store.js';
import type { SimWorldScenario } from '../types.js';
import { runUpgrade } from './win-wsl-upgrade-path.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'WIN-WSL-STATE-GENERATION-BUMP',
  title: 'Re-upgrade checks local writes even when the two clocks disagree',
  run: ctx => runUpgrade(ctx, undefined, async ({ execute, selectSide }) => {
    const generation = () => {
      const value = readUserConfig({ strict: true }).stateGeneration;
      assert.ok(typeof value === 'number' && Number.isSafeInteger(value));
      return value;
    };
    const windows = userConfigPath();
    const original = readFileSync(windows);
    const initial = generation();
    assert.equal(await execute('--wsl'), 0);
    assert.equal(await execute('--native'), 0);
    selectSide('wsl');
    const linux = userConfigPath();
    assert.equal(generation(), initial);
    const future = new Date('2035-01-01T00:00:00Z');
    const preview = async (extra: boolean) => {
      selectSide('windows');
      const prompts: string[] = [];
      const code = await execute('--wsl', q => { prompts.push(q); return prompts.length === 1; });
      assert.equal(code, extra ? 1 : 0);
      assert.equal(prompts.length, extra ? 2 : 1);
      if (extra) assert.match(prompts[1]!, /WSL.*newer/);
      else assert.equal(await execute('--native'), 0);
    };
    try {
      selectSide('windows');
      writeUserConfig({ ...readUserConfig(), tabs: { native: {} } });
      assert.equal(generation(), initial + 1);
      utimesSync(linux, future, future);
      await preview(false);
      selectSide('wsl');
      assert.equal(generation(), initial + 1);
      const path = seatsFile(getElanousConfigDir());
      await adoptSeat({ ...readSeats(path)[0]!, seat: 'changed' }, path);
      assert.equal(generation(), initial + 2);
      new ProjectStore().create({ name: 'local' });
      assert.equal(generation(), initial + 3);
      const stale = readUserConfig();
      const writer = new URL('../../../nexus/config/user-config.ts', import.meta.url).href;
      const dirs = new URL('../../../elanous-config-dir.ts', import.meta.url).href;
      const script = `import {setElanousConfigDir} from '${dirs}'; import {patchUserConfig} from '${writer}';
        setElanousConfigDir(process.argv.at(-1)); patchUserConfig(cfg => { cfg.tabs[process.argv.at(-2)] = {}; });`;
      const children = ['left', 'right'].map(key => Bun.spawn([process.execPath, '-e', script, key, getElanousConfigDir()]));
      assert.deepEqual(await Promise.all(children.map(child => child.exited)), [0, 0]);
      assert.equal(generation(), initial + 5);
      assert.ok(readUserConfig().tabs.left && readUserConfig().tabs.right);
      writeUserConfig(stale);
      assert.equal(generation(), initial + 6);
      utimesSync(windows, future, future);
      await preview(true);
      selectSide('wsl');
      const legacy = readUserConfig();
      delete legacy.stateGeneration;
      writeFileSync(linux, JSON.stringify(legacy));
      await preview(false);
    } finally {
      writeFileSync(windows, original);
      selectSide('windows');
    }
  }),
}];
