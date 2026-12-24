// PR #50109 added a metadata-only renewal report. Its secret-class path is reviewed here:
// the report reads sanitized vault metadata and a receipt, never the secret backend;
// the CLI suppresses errors, and only selected receipt fields are returned. No change
// is needed for this identified secret-disclosure risk. This does not attest to any
// separately recorded finding that was not available to this review.
import assert from 'node:assert/strict';
import { Command } from 'commander';
import { registerCredCommands } from '../../../cli/cred-cli.js';
import { proveDailyReport } from '../supervisors/GOAL-CRED-RENEW-DAILY-REPORT-PROOF.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-SECURITY-FU-50109-PROOF',
  title: 'Review credential renewal secret handling',
  async run(ctx) {
    try {
      // Replay the real CLI with synthetic metadata, receipts and a secret canary,
      // including a corrupt receipt. Backend reads throw if attempted.
      for (const scenario of ['daily', 'stale', 'empty', 'corrupt'] as const)
        await proveDailyReport(ctx.universeRoot, scenario);
      // A pre-existing, separate CLI path still reports an unmapped stored ID.
      const logs: string[] = [], errors: string[] = [];
      let exit = -1;
      const program = new Command().exitOverride();
      registerCredCommands(program, {
        listSecrets: async () => ['synthetic-unmapped-50109'],
        getSecret: async () => { throw new Error('unexpected secret read'); },
        storageBackend: () => 'synthetic', initializeBackend: () => {}, environment: {},
        output: { log: line => logs.push(line), error: line => errors.push(line) },
        setExitCode: value => { exit = value; },
      });
      await program.parseAsync(['cred', 'inventory', '--json'], { from: 'user' });
      assert.equal(exit, 0);
      assert.deepEqual(errors, []);
      const inventory = JSON.parse(logs[0]!);
      assert.equal(inventory.storage, 'synthetic');
      assert.deepEqual(inventory.credentials.filter((row: { id: string }) => row.id === 'synthetic-unmapped-50109'), [{
        id: 'synthetic-unmapped-50109', service: 'Unmapped stored credential', type: 'unknown', status: 'present',
        source: ['eln-secret:synthetic-unmapped-50109'], transfer: 'manual-review', verification: 'not configured',
      }]);
      return { ok: true };
    } catch (error) { return simWorldFailure('credential review failed', String(error)); }
  },
}];
