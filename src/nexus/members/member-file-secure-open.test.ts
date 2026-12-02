// MEMBER-FILE-SECURE-OPEN (0.4.17 · P1):
// Verifies dedicated `files--<handle>.elanous.app` origin enforcement, authenticated proxy streaming,
// quota reservation (member 1 GiB · single file 100 MiB · monthly 10 GiB), safe inline/attachment
// Content-Disposition + nosniff, Range (206/416), isolated bucket receipt, and cross-member denial.

import { afterEach, describe, expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createMemberStore } from './member-store.js';
import {
  contentDispositionForMime,
  handleMemberFileSecureOpen,
  loadMemberFileQuotaPolicy,
  memberFileOriginForHandle,
  openMemberFileQuotaLedger,
  parseMemberFileOriginHost,
  parseSingleByteRange,
} from './member-file-secure-open.js';
import { createObjectStore, type StorageConfig } from '../../storage/object-store.js';

const temps: string[] = [];
function makeTempDir(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  temps.push(dir);
  return dir;
}

afterEach(() => {
  while (temps.length > 0) {
    rmSync(temps.pop()!, { recursive: true, force: true });
  }
});

describe('MEMBER-FILE-SECURE-OPEN — dedicated origin, headers, and Range parsing', () => {
  test('accepts only files--<handle>.elanous.app and rejects apex/app/reserved hosts', () => {
    expect(parseMemberFileOriginHost('files--alice.elanous.app')).toEqual({
      ok: true,
      handle: 'alice',
      host: 'files--alice.elanous.app',
      origin: 'https://files--alice.elanous.app',
    });
    expect(memberFileOriginForHandle('alice')).toBe('https://files--alice.elanous.app');
    expect(parseMemberFileOriginHost('elanous.app').ok).toBe(false);
    expect(parseMemberFileOriginHost('alice.elanous.app').ok).toBe(false);
    expect(parseMemberFileOriginHost('app--alice.elanous.app').ok).toBe(false);
    expect(parseMemberFileOriginHost('files--em_bad.elanous.app').ok).toBe(false);
  });

  test('allows inline only for pdf/safe raster image/plain text and forces attachment for SVG/HTML/binary', () => {
    expect(contentDispositionForMime('application/pdf', 'doc.pdf').disposition).toBe('inline');
    expect(contentDispositionForMime('image/png', 'pic.png').disposition).toBe('inline');
    expect(contentDispositionForMime('text/plain; charset=utf-8', 'readme.txt').disposition).toBe('inline');
    // XSS-capable and unknown types MUST force attachment
    expect(contentDispositionForMime('image/svg+xml', 'icon.svg').disposition).toBe('attachment');
    expect(contentDispositionForMime('text/html', 'index.html').disposition).toBe('attachment');
    expect(contentDispositionForMime('application/javascript', 'app.js').disposition).toBe('attachment');
    expect(contentDispositionForMime('application/zip', 'archive.zip').disposition).toBe('attachment');
  });

  test('parseSingleByteRange handles full, bounded, open-ended, suffix, and unsatisfiable ranges', () => {
    expect(parseSingleByteRange(null, 100)).toEqual({ kind: 'full', start: 0, end: 99, length: 100 });
    expect(parseSingleByteRange('bytes=10-19', 100)).toEqual({ kind: 'partial', start: 10, end: 19, length: 10 });
    expect(parseSingleByteRange('bytes=90-', 100)).toEqual({ kind: 'partial', start: 90, end: 99, length: 10 });
    expect(parseSingleByteRange('bytes=-15', 100)).toEqual({ kind: 'partial', start: 85, end: 99, length: 15 });
    expect(parseSingleByteRange('bytes=100-120', 100)).toEqual({ kind: 'unsatisfiable' });
    expect(parseSingleByteRange('bytes=0-1, 2-3', 100)).toEqual({ kind: 'unsatisfiable' });
  });
});

describe('MEMBER-FILE-SECURE-OPEN — quota reservation policy (1 GiB / 100 MiB / 10 GiB)', () => {
  test('loads canonical policy caps and enforces single-file, member storage, and monthly transfer quotas', () => {
    const policy = loadMemberFileQuotaPolicy();
    expect(policy.memberStorageBytes).toBe(1024 * 1024 * 1024);
    expect(policy.singleFileBytes).toBe(100 * 1024 * 1024);
    expect(policy.monthlyTransferBytes).toBe(10 * 1024 * 1024 * 1024);

    const dir = makeTempDir('mfso-quota-');
    const ledger = openMemberFileQuotaLedger(join(dir, 'quota.db'), {
      memberStorageBytes: 1000,
      singleFileBytes: 400,
      monthlyTransferBytes: 600,
    });
    try {
      expect(ledger.reserveUpload('m1', 401)).toEqual({ ok: false, reason: 'file-too-large' });
      const r1 = ledger.reserveUpload('m1', 400);
      expect(r1.ok).toBe(true);
      const r2 = ledger.reserveUpload('m1', 400);
      expect(r2.ok).toBe(true);
      // 800 reserved + 300 > 1000 cap -> rejected
      expect(ledger.reserveUpload('m1', 300)).toEqual({ ok: false, reason: 'member-storage-quota-exceeded' });
      // Release r2 -> 400 reserved -> 300 now succeeds
      if (r2.ok) expect(ledger.releaseReservation(r2.reservationId)).toBe(true);
      const r3 = ledger.reserveUpload('m1', 300);
      expect(r3.ok).toBe(true);
      if (r1.ok) expect(ledger.commitUpload(r1.reservationId)).toBe(true);
      if (r3.ok) expect(ledger.commitUpload(r3.reservationId)).toBe(true);
      expect(ledger.usageForMember('m1', '2026-12').storedBytes).toBe(700);

      // Monthly download transfer cap
      const d1 = ledger.reserveDownload('m1', 500, '2026-12');
      expect(d1.ok).toBe(true);
      expect(ledger.reserveDownload('m1', 200, '2026-12')).toEqual({ ok: false, reason: 'monthly-transfer-quota-exceeded' });
      if (d1.ok) expect(ledger.commitDownload(d1.reservationId)).toBe(true);
      expect(ledger.usageForMember('m1', '2026-12').monthlyTransferredBytes).toBe(500);
    } finally {
      ledger.close();
    }
  });
});

describe('MEMBER-FILE-SECURE-OPEN — authenticated proxy streaming, Range, isolated bucket & denial', () => {
  test('streams from isolated bucket with nosniff, safe disposition, Range 206/416, and blocks non-owner & wrong origin', () => {
    const dir = makeTempDir('mfso-proxy-');
    const memberStore = createMemberStore({ path: join(dir, 'members.db') });
    const quotaLedger = openMemberFileQuotaLedger(join(dir, 'quota.db'), {
      memberStorageBytes: 1024 * 1024,
      singleFileBytes: 1024 * 1024,
      monthlyTransferBytes: 40,
    });
    const storageConfig: StorageConfig = {
      provider: 'local',
      localDir: join(dir, 'storage'),
      bucket: 'prod-private',
      publicBucket: 'prod-public',
      prefix: 'monad',
    };
    const nowMs = Date.parse('2026-12-01T00:00:00.000Z');
    try {
      const alice = memberStore.register(
        { sub: 'sub-alice-open', email: 'alice-open@example.com', emailVerified: true, name: 'Alice' },
        { consents: { privacy: 'rev-1', terms: 'rev-1' } },
      );
      const bob = memberStore.register(
        { sub: 'sub-bob-open', email: 'bob-open@example.com', emailVerified: true, name: 'Bob' },
        { consents: { privacy: 'rev-1', terms: 'rev-1' } },
      );
      memberStore.claimHandle(alice.id, 'aliceopen');
      memberStore.claimHandle(bob.id, 'bobopen');

      // Seed isolated bucket objects (not in prod-private)
      const isoStore = createObjectStore({ ...storageConfig, bucket: 'iso-test-private' });
      isoStore.put('members/aliceopen/private/report.pdf', '0123456789ABCDEF0123');
      isoStore.put('members/aliceopen/private/evil.html', '<script>alert(1)</script>');

      // 1. Non-file origin rejected with 403
      const wrongOrigin = handleMemberFileSecureOpen(
        {
          host: 'elanous.app',
          visibility: 'private',
          relPath: 'report.pdf',
          contentType: 'application/pdf',
          authenticatedMemberId: alice.id,
          isolatedTestBucket: 'iso-test-private',
          nowMs,
        },
        { memberStore, storageConfig, quotaLedger },
      );
      expect(wrongOrigin.status).toBe(403);

      // 2. Unauthenticated private read -> 401; Cross-member (Bob) -> 403
      expect(
        handleMemberFileSecureOpen(
          {
            host: 'files--aliceopen.elanous.app',
            visibility: 'private',
            relPath: 'report.pdf',
            contentType: 'application/pdf',
            authenticatedMemberId: null,
            isolatedTestBucket: 'iso-test-private',
            nowMs,
          },
          { memberStore, storageConfig, quotaLedger },
        ).status,
      ).toBe(401);

      expect(
        handleMemberFileSecureOpen(
          {
            host: 'files--aliceopen.elanous.app',
            visibility: 'private',
            relPath: 'report.pdf',
            contentType: 'application/pdf',
            authenticatedMemberId: bob.id,
            isolatedTestBucket: 'iso-test-private',
            nowMs,
          },
          { memberStore, storageConfig, quotaLedger },
        ).status,
      ).toBe(403);

      // 3. Owner Range request (206 Partial Content) for PDF -> inline + nosniff + Content-Range
      const rangeResp = handleMemberFileSecureOpen(
        {
          host: 'files--aliceopen.elanous.app',
          visibility: 'private',
          relPath: 'report.pdf',
          contentType: 'application/pdf',
          rangeHeader: 'bytes=5-14',
          authenticatedMemberId: alice.id,
          isolatedTestBucket: 'iso-test-private',
          nowMs,
        },
        { memberStore, storageConfig, quotaLedger },
      );
      expect(rangeResp.status).toBe(206);
      expect(new TextDecoder().decode(rangeResp.body)).toBe('56789ABCDE');
      expect(rangeResp.headers['X-Content-Type-Options']).toBe('nosniff');
      expect(rangeResp.headers['Content-Disposition']).toBe('inline; filename="report.pdf"');
      expect(rangeResp.headers['Content-Range']).toBe('bytes 5-14/20');
      expect(rangeResp.headers['Accept-Ranges']).toBe('bytes');
      expect(rangeResp.receipt).toMatchObject({
        origin: 'https://files--aliceopen.elanous.app',
        bucket: 'iso-test-private',
        isolated: true,
        bytesServed: 10,
        disposition: 'inline',
      });

      // 4. HTML forced to attachment + nosniff + sandbox CSP
      const htmlResp = handleMemberFileSecureOpen(
        {
          host: 'files--aliceopen.elanous.app',
          visibility: 'private',
          relPath: 'evil.html',
          contentType: 'text/html',
          authenticatedMemberId: alice.id,
          isolatedTestBucket: 'iso-test-private',
          nowMs,
        },
        { memberStore, storageConfig, quotaLedger },
      );
      expect(htmlResp.status).toBe(200);
      expect(htmlResp.headers['Content-Disposition']).toBe('attachment; filename="evil.html"');
      expect(htmlResp.headers['X-Content-Type-Options']).toBe('nosniff');
      expect(htmlResp.headers['Content-Security-Policy']).toContain('sandbox');

      // 5. Out-of-bounds Range -> 416
      const oobResp = handleMemberFileSecureOpen(
        {
          host: 'files--aliceopen.elanous.app',
          visibility: 'private',
          relPath: 'report.pdf',
          contentType: 'application/pdf',
          rangeHeader: 'bytes=999-1000',
          authenticatedMemberId: alice.id,
          isolatedTestBucket: 'iso-test-private',
          nowMs,
        },
        { memberStore, storageConfig, quotaLedger },
      );
      expect(oobResp.status).toBe(416);
      expect(oobResp.headers['Content-Range']).toBe('bytes */20');

      // 6. Monthly transfer quota (cap=40; used=10+25=35; next 20-byte request -> 429)
      const overQuota = handleMemberFileSecureOpen(
        {
          host: 'files--aliceopen.elanous.app',
          visibility: 'private',
          relPath: 'report.pdf',
          contentType: 'application/pdf',
          authenticatedMemberId: alice.id,
          isolatedTestBucket: 'iso-test-private',
          nowMs,
        },
        { memberStore, storageConfig, quotaLedger },
      );
      expect(overQuota.status).toBe(429);
    } finally {
      quotaLedger.close();
      memberStore.close();
    }
  });
});
