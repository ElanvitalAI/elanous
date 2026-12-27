import assert from 'node:assert/strict';
import { join } from 'node:path';
import { exerciseMoneyYamlRatchet } from './OPS-VALUES-MONEY-KEYS.js';
import { Command } from 'commander';
import { getElanousConfigDirOverride, getElanousConfigDirOverrideSource, resetElanousConfigDir, setElanousConfigDir } from '../../../elanous-config-dir.js';
import { registerOpsValueCommands } from '../../../cli/ops-value-cli.js';
import { OpsValueStore } from '../../../kit/ops-values/store.js';
import { resetOpsValuesMemo } from '../../../kit/ops-values/reader.js';
import { sceneClient } from './GOAL-MONEY-LEDGER-NEXUS-CRUD-PROOF.js';
import { moneyScene } from './GOAL-OPS-VALUES-MONEY-KEYS-PROOF.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'PROMISE-KEPT-OPS-VALUES-MONEY-KEYS-REST-REMAINING-REST-U1',
  title: 'Money signature line and previously delivered money checks (partial)',
  async run(ctx) {
    const oldRoot = process.env.ELANOUS_STATE_DIR;
    const oldExit = process.exitCode;
    const oldConfig = getElanousConfigDirOverride();
    const oldSource = getElanousConfigDirOverrideSource();
    const root = ctx.universeRoot;
    setElanousConfigDir(root);
    process.env.ELANOUS_STATE_DIR = root;
    try {
      await moneyScene(root);
      async function write(why: string, status: number) {
        process.exitCode = 0;
        const cli = new Command();
        registerOpsValueCommands(cli, () => sceneClient());
        await cli.parseAsync(['ops-value', 'set', 'vm-budget.yaml#monthly_cap_krw', '2800000', '--by', 'CROWN', '--why', why, '--json'], { from: 'user' });
        assert.equal(process.exitCode, status, why);
      }
      await write('CEO «approved»', 0);
      await write('unsigned', 3);
      await write('discussion mentions CEO «approved» in passing', 3);
      const store = OpsValueStore.open(root, { readonly: true })!;
      try {
        const events = store.history().slice(0, 3).reverse();
        assert.deepEqual(events.map(e => e.type), ['set', 'rejected', 'rejected']);
        assert.equal(store.current().find(row => row.key === 'vm-budget.yaml#monthly_cap_krw')?.value, 2800000);
      } finally { store.close(); }
      const ratchet = exerciseMoneyYamlRatchet(join(root, 'ratchet'));
      assert.ok(ratchet.some(line => line.includes('vm-budget.yaml#monthly_cap_krw')));
      ctx.recorder.event('money-signature-line', { accepted: 1, rejected: 2, prior: 'green', moneyYamlMove: 'rejected' });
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
