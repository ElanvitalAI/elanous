// ENT-K-E2E (0.4.20 P0 · accelerator · 내부 문서 `ENTERPRISE-SPACE` §7):
// Verifies the full Customer K enterprise workshop journey end-to-end across 5 deterministic seeds
// with byte-identical replay digests:
//   code signup -> enterprise market install -> shared bucket upload -> org-member app share ->
//   sandboxed Desktop app tab booth-edit workflow.

import { describe, expect, test } from 'bun:test';
import { runEnterpriseKE2EUniverse } from './enterprise-k-e2e.js';

describe('ENT-K-E2E (0.4.20 P0): full enterprise space synthetic E2E across seeds 1..5', () => {
  test('all 5 stages pass and produce deterministic receipts across seeds 1..5', () => {
    const samplePluginId = 'booth-edit-sample-app';
    for (const seed of [1, 2, 3, 4, 5]) {
      const first = runEnterpriseKE2EUniverse({ seed, samplePluginId });
      const second = runEnterpriseKE2EUniverse({ seed, samplePluginId });

      expect(first.ok).toBe(true);
      expect(first.schemaVersion).toBe('enterprise-k-e2e-receipt@1');
      expect(first.stages.codeSignup).toMatchObject({ ok: true, consentRecorded: true });
      expect(first.stages.marketInstall).toMatchObject({
        ok: true,
        pluginId: samplePluginId,
        version: '1.0.0',
        crossOrgBlocked403: true,
      });
      expect(first.stages.bucketUpload).toMatchObject({
        ok: true,
        crossOrgBlocked403: true,
        meterRows: 2,
      });
      expect(first.stages.appShare).toEqual({
        ok: true,
        memberStatus: 200,
        nonMemberStatus: 401,
        offboardedStatus: 401,
      });
      expect(first.stages.desktopBoothApp).toMatchObject({
        ok: true,
        sandboxed: true,
        undeclaredPermissionBlocked: true,
        pathTraversalBlocked: true,
        byokProxyUsed: true,
        glbGenerated: true,
      });

      // Byte-identical deterministic replay
      expect(second).toEqual(first);
      expect(first.digestSha256).toMatch(/^[a-f0-9]{64}$/);
    }
  });
});
