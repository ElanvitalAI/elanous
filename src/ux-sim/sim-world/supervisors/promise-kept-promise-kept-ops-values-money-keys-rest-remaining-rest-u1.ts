import assert from 'node:assert/strict';
import { readFileSync, rmSync, writeFileSync } from 'node:fs';
import { Command } from 'commander';
import { registerOpsValueCommands } from '../../../cli/ops-value-cli.js';
import { getElanousConfigDirOverride, getElanousConfigDirOverrideSource, resetElanousConfigDir, setElanousConfigDir } from '../../../elanous-config-dir.js';
import { opsCachePath, resetOpsValuesMemo } from '../../../kit/ops-values/reader.js';
import { OpsValueStore } from '../../../kit/ops-values/store.js';
import { sceneClient } from './GOAL-MONEY-LEDGER-NEXUS-CRUD-PROOF.js';
import { simWorldScenarios as prior } from './promise-kept-ops-values-money-keys-rest-remaining-rest-u1.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'PROMISE-KEPT-PROMISE-KEPT-OPS-VALUES-MONEY-KEYS-REST-REMAINING-REST-U1',
  title: 'Money writes require a signed line and a valid snapshot',
  async run(ctx) {
    const oldRoot = process.env.ELANOUS_STATE_DIR, oldExit = process.exitCode;
    const oldConfig = getElanousConfigDirOverride(), oldSource = getElanousConfigDirOverrideSource();
    try {
      assert.equal((await prior[0]!.run(ctx)).ok, true, 'prior scene');
      const root = ctx.universeRoot;
      setElanousConfigDir(root);
      process.env.ELANOUS_STATE_DIR = root;
      const cache = opsCachePath(root);
      const before = readFileSync(cache, 'utf8');
      async function write(value: number, expected: number) {
        process.exitCode = 0;
        const cli = new Command();
        registerOpsValueCommands(cli, () => sceneClient());
        await cli.parseAsync(['ops-value', 'set', 'vm-budget.yaml#monthly_cap_krw', String(value), '--by', 'CROWN', '--why', 'CEO «snapshot check»', '--json'], { from: 'user' });
        assert.equal(process.exitCode, expected, `write ${value}`);
      }
      await write(3000000, 0);
      const valid = readFileSync(cache, 'utf8');
      writeFileSync(cache, before);
      await write(3100000, 3);
      writeFileSync(cache, valid.replace('3000000', '3999999'));
      await write(3200000, 3);
      rmSync(cache);
      await write(3300000, 3);
      const store = OpsValueStore.open(root, { readonly: true })!;
      try {
        assert.deepEqual(store.history().slice(0, 4).reverse().map(e => e.type), ['set', 'rejected', 'rejected', 'rejected']);
        assert.equal(store.get('vm-budget.yaml#monthly_cap_krw')?.value, 3000000);
      } finally { store.close(); }
      ctx.recorder.event('money-snapshot-refusals', { stale: 'rejected', edited: 'rejected', absent: 'rejected', value: 3000000 });
      return { ok: true };
    } catch (error) { return simWorldFailure(error instanceof Error ? error.stack ?? error.message : String(error)); }
    finally {
      if (oldRoot === undefined) delete process.env.ELANOUS_STATE_DIR; else process.env.ELANOUS_STATE_DIR = oldRoot;
      process.exitCode = oldExit ?? 0;
      if (oldConfig) setElanousConfigDir(oldConfig, oldSource); else resetElanousConfigDir();
      resetOpsValuesMemo();
    }
  },
}];
