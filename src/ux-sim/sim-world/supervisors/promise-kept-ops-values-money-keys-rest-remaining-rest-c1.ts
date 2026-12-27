// PROMISE-KEPT-OPS-VALUES-MONEY-KEYS-REST-REMAINING-REST-C1: partial evidence for the money YAML ratchet.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { runOpsValuesGate } from '../../../../scripts/ratchets/ops-values-yaml-only.js';
import { setOpsValue, syncSnapshot } from '../../../kit/ops-values/door.js';
import { opsNumber, resetOpsValuesMemo } from '../../../kit/ops-values/reader.js';
import { OpsValueStore } from '../../../kit/ops-values/store.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'PROMISE-KEPT-OPS-VALUES-MONEY-KEYS-REST-REMAINING-REST-C1',
  title: 'Money defaults cannot bypass the YAML ratchet',
  async run(ctx) {
    try {
      const stateRoot = join(ctx.universeRoot, 'ledger');
      const key = 'vm-budget.yaml#monthly_cap_krw';
      const write = (value: number, why: string) => setOpsValue({ key, value, by: 'CROWN', why }, { stateRoot });
      syncSnapshot({ stateRoot });
      assert.equal((await write(2800000, 'Reason: test\nCEO «Approve test budget»')).ok, true);
      assert.equal(opsNumber(key, stateRoot), 2800000);
      assert.equal((await write(3000000, 'CEO approval')).ok, false);
      assert.equal((await write(3000000, 'Note: CEO «Approve test budget»')).ok, false);
      assert.equal((await write(3000000, 'CEO «Approve test budget» extra')).ok, false);
      assert.equal(opsNumber(key, stateRoot), 2800000);
      const store = OpsValueStore.open(stateRoot, { readonly: true })!;
      try { assert.deepEqual(store.history(key).map(row => row.type), ['rejected', 'rejected', 'rejected', 'set']); }
      finally { store.close(); resetOpsValuesMemo(); }
      ctx.recorder.event('money-signature-line.checked', { signed: 2800000, rejected: 3 });
      const cwd = join(ctx.universeRoot, 'repo');
      const policies = join(cwd, 'graphs/policies');
      mkdirSync(policies, { recursive: true });
      const git = (...args: string[]) => execFileSync('git', ['-c', 'user.name=Sim', '-c', 'user.email=sim@example.invalid', '-c', 'commit.gpgsign=false', ...args], { cwd });
      git('init', '-q');
      writeFileSync(join(policies, 'ops-values.yaml'), 'version: 1\nwriters: [OP]\nkeys:\n  pool.yaml#budget: { type: money, currency: USD, min: 0, max: 100 }\n  pool.yaml#hands: { type: int, min: 0, max: 100 }\n');
      writeFileSync(join(policies, 'pool.yaml'), 'hands: 10\n');
      git('add', 'graphs'); git('commit', '-qm', 'base');
      const messages: string[] = [];
      const gate = () => runOpsValuesGate({ cwd, base: 'HEAD', prBody: 'ops-default-change: new baseline for all', log: line => messages.push(line) });
      assert.equal(gate(), 0);
      writeFileSync(join(policies, 'pool.yaml'), 'hands: 10\nbudget: 12\n');
      assert.equal(gate(), 1, 'money default addition must be refused');
      assert.ok(messages.some(line => line.includes('pool.yaml#budget')));
      ctx.recorder.event('money-yaml-ratchet.checked', { addedDefault: 'refused', escape: 'refused' });
      return { ok: true };
    } catch (error) {
      return simWorldFailure(error instanceof Error ? error.message : String(error));
    }
  },
}];
