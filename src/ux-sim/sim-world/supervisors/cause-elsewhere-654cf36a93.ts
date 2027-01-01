// CAUSE-ELSEWHERE-654CF36A93 — win-caps-unlock allows limited ledger rows alongside win-native-caps and health
import assert from 'node:assert/strict';
import { doctorWinNativeCaps } from '../../../cli/doctor-win-native-caps.js';
import { handleHealth, setHealthIdentityResolversForTesting } from '../../../nexus/api/health.js';
import { createNexusState } from '../../../nexus/state/state.js';
import { TabRegistry } from '../../../nexus/state/tab-registry.js';
import { winNativeCaps } from '../../../platform/win-native-caps.js';
import { limitedModeOf } from '../../../ui/windows-limited-mode.js';
import { REMAINING_NEEDS_WSL, verifyNativeCaps } from '../desktop/win-caps-unlock.js';
import { simWorldScenarios as winNativeCapsScenarios } from '../desktop/win-native-caps.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'CAUSE-ELSEWHERE-654CF36A93',
    title: 'win-caps-unlock allows limited ledger rows alongside win-native-caps and health',
    async run(ctx) {
      // C1: verifyNativeCaps and doctorWinNativeCaps accept limited rows without requiring ok.
      const caps = winNativeCaps();
      const verified = verifyNativeCaps(caps);
      assert.equal(REMAINING_NEEDS_WSL.length, 0);
      assert.equal(caps.find(row => row.id === 'script-shell')?.status, 'limited');
      assert.equal(caps.find(row => row.id === 'automations')?.status, 'limited');
      assert.equal(verified.some(row => row.id === 'script-shell' || row.id === 'automations'), false);

      const report = doctorWinNativeCaps({
        platform: 'win32',
        env: { NODE_ENV: 'test', ELANOUS_WINDOWS_LIMITED_REASONS: 'policy', ELANOUS_LANG: 'en' },
      });
      assert.ok(report?.rows, 'doctorWinNativeCaps should return rows');
      assert.equal(report.rows.find(row => row.id === 'script-shell')?.status, 'limited');
      assert.equal(report.rows.find(row => row.id === 'automations')?.status, 'limited');

      // E1: WIN-NATIVE-CAPS scenario passes with its limited assertions intact.
      const nativeCapsScenario = winNativeCapsScenarios.find(s => s.id === 'WIN-NATIVE-CAPS');
      assert.ok(nativeCapsScenario, 'WIN-NATIVE-CAPS scenario must exist');
      const nativeCapsResult = await nativeCapsScenario.run(ctx);
      assert.deepEqual(nativeCapsResult, { ok: true });

      // U1: /v1/health reports ok for verified capabilities and limited for script-shell/automations.
      const state = createNexusState({ nexusVersion: 'test', phase: 'health' });
      const registry = new TabRegistry(state);
      setHealthIdentityResolversForTesting({
        limitedMode: () => limitedModeOf('win32', { NODE_ENV: 'test', ELANOUS_WINDOWS_LIMITED_REASONS: 'virtualization' }),
      });
      try {
        const res = handleHealth(state, registry);
        const body = await res.json() as {
          ok: boolean;
          limitedMode?: { winNativeCaps?: Array<{ id: string; status: string }> };
        };
        assert.equal(body.ok, true);
        const reported = body.limitedMode?.winNativeCaps ?? [];
        for (const id of ['daemon', 'vault', 'harness', 'dynamic-app-permissions', 'browser', 'remote-federation']) {
          assert.equal(reported.find(row => row.id === id)?.status, 'ok', `${id} must be ok`);
        }
        assert.equal(reported.find(row => row.id === 'script-shell')?.status, 'limited');
        assert.equal(reported.find(row => row.id === 'automations')?.status, 'limited');
        assert.deepEqual(reported.filter(row => row.status === 'needs-wsl').map(row => row.id), []);
      } finally {
        setHealthIdentityResolversForTesting(undefined);
      }

      ctx.recorder.event('cause-elsewhere-654cf36a93.verified', {
        verifiedCount: verified.length,
        limitedIds: ['script-shell', 'automations'],
      });
      return { ok: true };
    },
  },
];
