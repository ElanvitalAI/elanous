// PROMISE-KEPT-OPS-VALUES-MONEY-KEYS-REST-REMAINING-REST-C1: combined evidence for the money YAML ratchet and snapshot fail-closed behavior.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { runOpsValuesGate } from '../../../../scripts/ratchets/ops-values-yaml-only.js';
import { setOpsValue, syncSnapshot } from '../../../kit/ops-values/door.js';
import { opsCachePath, opsNumber, resetOpsValuesMemo, snapshotState } from '../../../kit/ops-values/reader.js';
import { OpsValueStore } from '../../../kit/ops-values/store.js';
import { simWorldScenarios as prior } from './promise-kept-ops-values-money-keys-rest-remaining-rest-u1.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const key = 'vm-budget.yaml#monthly_cap_krw';

// This is an acceptance probe, not a replacement for a remote-reader fixture: the
// present entry point reads the local authoritative ledger and ignores the copy.
export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'PROMISE-KEPT-OPS-VALUES-MONEY-KEYS-REST-REMAINING-REST-C1',
  title: 'Money defaults and invalid snapshots fail closed',
  async run(ctx) {
    try {
      {
      const stateRoot = join(ctx.universeRoot, 'ledger');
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
      }

      {
      const root = join(ctx.universeRoot, 'snapshot-c1');
      const priorResult = await prior[0]!.run(ctx);
      assert.equal(priorResult.ok, true, 'previously delivered approval and ratchet scene');
      syncSnapshot({ stateRoot: root });
      const write = (value: number) => setOpsValue({ key, value, by: 'CROWN', why: 'CEO «synthetic approval»' }, { stateRoot: root });
      assert.equal((await write(2800000)).ok, true);
      const path = opsCachePath(root);
      const old = readFileSync(path, 'utf8');
      assert.equal((await write(3000000)).ok, true);
      let firstAccepted: assert.AssertionError | undefined;
      for (const [state, text] of [['stale', old], ['edited', old.replace('2800000', '9999999')], ['absent', null]] as const) {
        if (text === null) rmSync(path); else writeFileSync(path, text);
        assert.ok(snapshotState(root, 2).startsWith(state), state);
        try {
        assert.throws(() => opsNumber(key, root), `${state} snapshot must fail closed`);
        } catch (error) {
          if (!(error instanceof assert.AssertionError) || !error.message.startsWith('Missing expected exception:')) throw error;
          firstAccepted ??= error;
          ctx.recorder.event('money-c1-invalid-snapshot-accepted', { state });
        }
      }
      if (firstAccepted) throw firstAccepted;
      ctx.recorder.event('money-c1', { prior: 'green', invalidSnapshots: 'refused' });
      return { ok: true };
      }
    } catch (error) {
      const diff = error instanceof Error ? error.stack ?? error.message : String(error);
      const snapshotAccepted = error instanceof assert.AssertionError
        && /^Missing expected exception: (stale|edited|absent) snapshot must fail closed$/u.test(error.message);
      return simWorldFailure(diff, snapshotAccepted ? 'invalid snapshot must fail closed' : undefined);
    } finally { resetOpsValuesMemo(); }
  },
}];
