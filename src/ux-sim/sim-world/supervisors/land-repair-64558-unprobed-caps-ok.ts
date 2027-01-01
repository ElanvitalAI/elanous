import assert from 'node:assert/strict';
import { capsRows, nativeSuccessRows, needsWslRoutes, winNativeCaps } from '../../../platform/win-native-caps.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'LAND-REPAIR-64558-UNPROBED-CAPS-OK',
  title: 'Unprobed Windows capabilities remain successful native results',
  async run(ctx) {
    const caps = winNativeCaps();
    const rows = nativeSuccessRows(caps);
    assert.equal(rows.find(row => row.id === 'script-shell')?.status, 'ok');
    assert.equal(rows.find(row => row.id === 'automations')?.status, 'ok');
    assert.equal(rows.find(row => row.id === 'daemon')?.status, 'ok');
    assert.deepEqual(needsWslRoutes(caps), []);
    assert.deepEqual(capsRows([{ id: 'fixture', status: 'needs-wsl', evidence: 'unavailable', scene: 'FIXTURE', unlock: 'later' }]), [
      { id: 'fixture', status: 'needs-wsl', evidence: 'unavailable', unlock: 'later' },
    ]);
    assert.deepEqual(capsRows([]), []);
    assert.throws(() => winNativeCaps({ readFile: () => { throw new Error('read failed'); } }), /read failed/);
    assert.throws(() => winNativeCaps({ readFile: () => '' }), /desktop-win-native-caps.yaml/);
    ctx.recorder.event('unprobed-caps', { status: 'ok' });
    return { ok: true };
  },
}];
