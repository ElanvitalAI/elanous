// APP-WEB-DRIVE (0.4.19):
// Verifies tenant-isolated Google-Drive-style Web Drive store:
// folder hierarchy, file upload/read, path-traversal name rejection, cross-tenant denial,
// quota enforcement & reclamation on purge, trash/restore, and time-bounded revocable read shares.

import { Database } from 'bun:sqlite';
import { describe, expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { personalSpaceFor } from '../../members/personal-space.js';
import { createDevProxyRuntimeRef } from '../api/admin-dev-proxy.js';
import { NexusEventBus } from '../api/event-bus.js';
import { routeRequest } from '../api/http-server.js';
import { createNexusState } from '../state/state.js';
import { TabRegistry } from '../state/tab-registry.js';
import { createAppCatalogStore, loadDesktopAppsPolicy } from './app-catalog.js';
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

test('web Run keeps the deployed app origin and consented camera behind the shell frame guard', async () => {
  const space = personalSpaceFor('alice');
  const root = mkdtempSync(join(tmpdir(), 'app-web-cell-'));
  try {
    mkdirSync(join(root, 'chat'));
    writeFileSync(join(root, 'chat', 'index.html'), '<html><head></head><body>Shell</body></html>');
    const state = createNexusState({ nexusVersion: 'test', phase: 'test' });
    const eventBus = new NexusEventBus();
    const opts = {
      state, eventBus, registry: new TabRegistry(state), staticDir: root, appCatalogRoot: root,
      metaApi: { bearerToken: 'test-owner', noAuth: false },
    };
    const origin = 'https://shell.example.invalid';
    const proxy = createDevProxyRuntimeRef();
    const dispatch = (path: string, init?: RequestInit) =>
      routeRequest(new Request(new URL(path, origin), init), opts, { upgrade: () => false }, null, proxy);
    const shell = await dispatch('/app/chat/');
    expect(shell?.headers.get('content-security-policy')).toContain("frame-ancestors 'none'");
    const shellHtml = await shell!.text();
    expect(shellHtml).toContain('name="elanous-app-frame-guard"');
    const framed = await dispatch('/app/chat/', {
      headers: { 'sec-fetch-dest': 'iframe', 'sec-fetch-site': 'same-site' },
    });
    expect(framed?.status).toBe(403);
    const firstParty = await dispatch('/app/chat/', {
      headers: { 'sec-fetch-dest': 'iframe', 'sec-fetch-site': 'same-origin' },
    });
    expect(firstParty?.status).toBe(200);
    expect(firstParty?.headers.get('content-security-policy')).toContain("frame-ancestors 'self'");

    const manifest = {
      id: 'photo-booth', name: 'Photo Booth', icon: '📸', publisher: 'Instructor',
      description: 'Take a photo', permissions: ['camera'], entry: space.appOrigin('photo-booth'),
    };
    expect(createAppCatalogStore(root, loadDesktopAppsPolicy()).listInMarket({ manifest }).ok).toBe(true);
    const run = (accept: string | null) => dispatch('/v1/apps/catalog/photo-booth/run', {
      method: 'POST',
      headers: { authorization: 'Bearer test-owner', 'content-type': 'application/json' },
      body: JSON.stringify({ accept }),
    });
    const consent = await run(null);
    expect(consent?.status).toBe(409);
    const ask = await consent!.json();
    expect([ask.error, ask.permissions, ask.consentKey]).toEqual([
      'consent-required', ['camera'], '1.0.0|https://photo-booth--alice.elanous.app/|camera|',
    ]);

    const opened = await run(ask.consentKey);
    expect(opened?.status).toBe(200);
    expect(await opened!.json()).toMatchObject({
      app: { permissions: ['camera'] },
      open: { id: 'photo-booth', entry: 'https://photo-booth--alice.elanous.app/' },
    });
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
