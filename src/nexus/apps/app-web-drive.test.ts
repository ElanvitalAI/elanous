// APP-WEB-DRIVE (0.4.19):
// Verifies tenant-isolated Google-Drive-style Web Drive store:
// folder hierarchy, file upload/read, path-traversal name rejection, cross-tenant denial,
// quota enforcement & reclamation on purge, trash/restore, and time-bounded revocable read shares.

import { Database } from 'bun:sqlite';
import { describe, expect, test } from 'bun:test';
import { AppWebDriveStore, WebDriveError } from './app-web-drive.js';

describe('APP-WEB-DRIVE (0.4.19): tenant-isolated file/folder object drive with quotas & revocable shares', () => {
  test('supports folders, file upload/read, tenant isolation, quota enforcement & reclamation, and share grants', () => {
    const db = new Database(':memory:');
    try {
      const drive = new AppWebDriveStore(db);
      const t0 = Date.parse('2026-12-01T12:00:00Z');
      drive.setTenantQuota('tenant-a', 32);

      // Rejects traversal names fail-closed
      expect(() => drive.createFolder({ tenantId: 'tenant-a', parentId: null, name: '../escape', nowMs: t0 })).toThrow(
        WebDriveError,
      );

      const folder = drive.createFolder({ tenantId: 'tenant-a', parentId: null, name: 'Designs', nowMs: t0 });
      const payload = new TextEncoder().encode('hello-web-drive!'); // 16 bytes
      const file = drive.uploadFile({
        tenantId: 'tenant-a',
        parentId: folder.entryId,
        name: 'brief.txt',
        mimeType: 'text/plain',
        content: payload,
        nowMs: t0 + 1_000,
      });

      expect(file.sizeBytes).toBe(16);
      expect(drive.getTenantUsageBytes('tenant-a')).toBe(16);

      // Quota exceeded rejected without mutating store
      const oversized = new Uint8Array(24);
      expect(() =>
        drive.uploadFile({
          tenantId: 'tenant-a',
          parentId: folder.entryId,
          name: 'too-big.bin',
          mimeType: 'application/octet-stream',
          content: oversized,
          nowMs: t0 + 2_000,
        }),
      ).toThrow('quota-exceeded');
      expect(drive.getTenantUsageBytes('tenant-a')).toBe(16);

      // Cross-tenant read/list/trash/purge hard-blocked
      expect(() => drive.readFile('tenant-b', file.entryId)).toThrow('tenant-mismatch');
      expect(() => drive.listFolder({ tenantId: 'tenant-b', parentId: folder.entryId })).toThrow('tenant-mismatch');
      expect(() => drive.purgeEntry('tenant-b', file.entryId)).toThrow('tenant-mismatch');

      // Time-bounded read-only share grant works before expiry and fails after revoke/expiry
      const grant = drive.createReadShareGrant({
        tenantId: 'tenant-a',
        entryId: file.entryId,
        expiresAtMs: t0 + 60_000,
      });
      const shared = drive.readViaShareGrant(grant.grantId, t0 + 5_000);
      expect(new TextDecoder().decode(shared.content)).toBe('hello-web-drive!');
      expect(() => drive.readViaShareGrant(grant.grantId, t0 + 61_000)).toThrow('grant-invalid-or-expired');

      drive.revokeShareGrant('tenant-a', grant.grantId);
      expect(() => drive.readViaShareGrant(grant.grantId, t0 + 5_000)).toThrow('grant-invalid-or-expired');

      // Trash hides entry from listing; restore brings it back; purge reclaims quota bytes
      drive.trashEntry('tenant-a', file.entryId, t0 + 10_000);
      expect(drive.listFolder({ tenantId: 'tenant-a', parentId: folder.entryId }).entries).toHaveLength(0);
      drive.restoreEntry('tenant-a', file.entryId, t0 + 11_000);
      expect(drive.listFolder({ tenantId: 'tenant-a', parentId: folder.entryId }).entries).toHaveLength(1);

      const purged = drive.purgeEntry('tenant-a', file.entryId);
      expect(purged.reclaimedBytes).toBe(16);
      expect(drive.getTenantUsageBytes('tenant-a')).toBe(0);

      // Reclaimed quota allows new upload immediately
      const second = drive.uploadFile({
        tenantId: 'tenant-a',
        parentId: folder.entryId,
        name: 'replacement.bin',
        mimeType: 'application/octet-stream',
        content: oversized,
        nowMs: t0 + 12_000,
      });
      expect(second.sizeBytes).toBe(24);
      expect(drive.getTenantUsageBytes('tenant-a')).toBe(24);
    } finally {
      db.close();
    }
  });
});
