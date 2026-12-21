import assert from 'node:assert/strict';
import { guardReceiptArch, x64Sensitive } from '../../../land-graph/win-receipt-runner-target.js';
import type { SimWorldScenario } from '../types.js';

// WIN-RECEIPT-RECORD-ARCH — an arm64 receipt is never x64 proof: `eln land win-receipt record --arch arm64`
// must refuse on an x64-sensitive PR (policy prl.x64_sensitive) and pass everywhere else.
const base = { number: 48521, files: [] as string[], labels: [] as string[], title: 't', body: '' };
const x64ByLabel = { ...base, labels: ['x64-sensitive'] };
const x64ByMarker = { ...base, title: 'fix installer [x64-sensitive]' };
// path classification follows the policy glob verbatim — classify with the policy itself instead of a guessed fixture path.
const x64ByPath = { ...base, files: ['src/win/installer-x64.ps1'] };

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-WIN-RECEIPT-RECORD-ARCH-PROOF',
  title: 'recording an arm64 receipt for an x64-sensitive PR is refused at record time',
  async run() {
    // x64 sensitivity still classifies the same three ways the runner uses.
    assert.equal(x64Sensitive(x64ByPath), true);
    assert.equal(x64Sensitive(x64ByLabel), true);
    assert.equal(x64Sensitive(x64ByMarker), true);
    assert.equal(x64Sensitive(base), false);

    // The guard refuses arm64 on every x64-sensitive classification.
    for (const pr of [x64ByPath, x64ByLabel, x64ByMarker]) {
      const refused = guardReceiptArch('arm64', pr);
      assert.ok(refused, `arm64 receipt must be refused for ${pr.number}`);
      assert.ok(refused.includes('x64-sensitive'), 'refusal names the policy');
    }
    assert.ok(guardReceiptArch('arm64', x64ByPath)!.includes('#48521'), 'refusal names the PR');

    // Everything else passes: x86_64 on sensitive, arm64 on a plain PR, no flag at all.
    assert.equal(guardReceiptArch('x86_64', x64ByPath), undefined);
    assert.equal(guardReceiptArch('arm64', base), undefined);
    assert.equal(guardReceiptArch('x86_64', base), undefined);
    assert.equal(guardReceiptArch(undefined, x64ByPath), undefined);
    assert.ok(guardReceiptArch('x64', base), 'an unknown arch value is rejected');

    // Repair check: if the guard stops refusing (repaired line removed), the scene goes RED.
    const stillRefuses = guardReceiptArch('arm64', x64ByPath) !== undefined;
    if (!stillRefuses) {
      return { ok: false, diff: 'an arm64 receipt was recorded for an x64-sensitive PR', reason: 'record-arch-guard-ignored' };
    }
    return { ok: true };
  },
}];
