// Partial evidence: malformed copies can be reported without breaking the authoritative reader.
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { setOpsValue } from '../../../kit/ops-values/door.js';
import { opsCachePath, opsNumber, resetOpsValuesMemo, snapshotState } from '../../../kit/ops-values/reader.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'MONEY-VALUE-STALE-COPY-STOPS-SPENDING-FU',
  title: 'Malformed copies do not interrupt the authoritative ledger (partial)',
  async run(ctx) {
    const root = join(ctx.universeRoot, 'hq');
    try {
      assert.equal((await setOpsValue({ key: 'vm-budget.yaml#monthly_cap_krw', value: 2800000, by: 'CROWN', why: 'CEO «approved»' }, { stateRoot: root })).ok, true);
      const path = opsCachePath(root);
      const original = readFileSync(path, 'utf8');
      writeFileSync(path, original.replace('values:', 'values: [null, null]\nignored:'));
      assert.equal(snapshotState(root, 1), 'edited (fields invalid) — eln ops-value sync');
      assert.equal(opsNumber('vm-budget.yaml#monthly_cap_krw', root), 2800000);
      writeFileSync(path, 'values: [');
      assert.equal(snapshotState(root, 1), 'edited (invalid YAML) — eln ops-value sync');
      assert.equal(opsNumber('vm-budget.yaml#monthly_cap_krw', root), 2800000);
      ctx.recorder.event('money-copy-malformed', { result: 'reported', headquarters: 'readable', scope: 'partial' });
      return { ok: true };
    } catch (error) { return simWorldFailure(error instanceof Error ? error.stack ?? error.message : String(error)); }
    finally { resetOpsValuesMemo(); }
  },
}];
