// Partial evidence: two existing computer-use policy consumers keep their behavior.
import assert from 'node:assert/strict';
import { continueAppJob } from '../../../nexus/worker-registry/aside-app-continuation.js';
import { screenLedgerPolicy } from '../../../rtcu/screen-ledger-policy.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'CAUSE-ELSEWHERE-7BDDBB252E-REST-E1',
  title: 'Existing screen ledger and app continuation policy consumers',
  async run(ctx) {
    ctx.readProduct('graphs/policies/computer-use.yaml');
    ctx.readProduct('src/rtcu/screen-ledger-policy.ts');
    ctx.readProduct('src/nexus/worker-registry/aside-app-continuation.ts');
    assert.equal(screenLedgerPolicy.trayStopLabel, 'Stop screen control');
    assert.deepEqual(screenLedgerPolicy.blockedApps, ['Elanous Vault', '1Password', 'Bitwarden', 'Keychain Access', 'KeePassXC', 'Dashlane', 'LastPass']);
    let calls = 0;
    const input = {
      app: 'Notes', jobId: 'scene-job', root: ctx.universeRoot, reason: 'permission-missing',
      approved: true, platform: 'darwin', asideAvailable: true, asideEnabled: true,
      stepResult: 'not-started', signal: new AbortController().signal,
      runAside: async () => { calls++; return 'synthetic answer'; },
    };
    assert.deepEqual(await continueAppJob({ ...input, reason: 'unknown' }), { ok: false, output: 'This stop cannot continue in Aside.' });
    assert.equal(calls, 0);
    assert.deepEqual(await continueAppJob(input), { ok: true, output: 'Continued in Aside (permission-missing).\nsynthetic answer' });
    assert.equal(calls, 1);
    ctx.recorder.event('existing-policy-consumers', { ledger: 'checked', continuation: 'checked' });
    return { ok: true };
  },
}];
