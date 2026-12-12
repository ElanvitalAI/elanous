import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { probeMissionWorkerVersionPin } from '../ux-sim/sim-world/fleet/mission-worker-version-pin.js';

import { describe, expect, test } from 'bun:test';
import {
  computePackContentSha256,
  loadPackVersionPinPolicy,
  parsePackVersionPin,
  resolvePinnedKnowhowPacks,
  type KnowhowPackCatalogEntry,
} from './pack-version-pin.js';

describe('GRAPH-PACK-VERSION-PIN', () => {
  test('loads declarative policy YAML enforcing exact version pinning', () => {
    const policy = loadPackVersionPinPolicy();
    expect(policy.cellId).toBe('GRAPH-PACK-VERSION-PIN');
    expect(policy.requireVersionPin).toBe(true);
    expect(policy.allowSemverRange).toBe(false);
    expect(policy.verifyContentDigestWhenPinned).toBe(true);
  });

  test('rejects bare unpinned pack names and floating ranges fail-closed', () => {
    const bare = parsePackVersionPin('release-knowhow');
    expect(bare.ok).toBe(false);
    if (!bare.ok) expect(bare.error.code).toBe('unpinned_pack_ref');

    for (const floating of ['pack:a@latest', 'pack:a@^1.2.0', 'pack:a@~1.2.0', 'pack:a@*']) {
      const res = parsePackVersionPin(floating);
      expect(res.ok).toBe(false);
      if (!res.ok) expect(res.error.code).toBe('floating_version_forbidden');
    }
  });

  test('resolves exact pinned versions & digests and refuses missing version or tampered content', () => {
    const bodyV1 = '# Release checklist v1\ncheck gate\n';
    const bodyV2 = '# Release checklist v2\ncheck gate + smoke\n';
    const shaV2 = computePackContentSha256(bodyV2);

    const catalog: KnowhowPackCatalogEntry[] = [
      { slug: 'release-knowhow', version: '1.0.0', content: bodyV1 },
      { slug: 'release-knowhow', version: '2.0.0', content: bodyV2 },
    ];

    const ok = resolvePinnedKnowhowPacks(
      [`pack:release-knowhow@2.0.0#sha256:${shaV2}`, 'release-knowhow@1.0.0'],
      catalog,
    );
    expect(ok.ok).toBe(true);
    expect(ok.pinned).toHaveLength(2);
    expect(ok.pinned[0]?.digestVerified).toBe(true);
    expect(ok.pinned[1]?.version).toBe('1.0.0');

    // Missing pinned version fails closed (never falls back to v2.0.0).
    const missing = resolvePinnedKnowhowPacks(['pack:release-knowhow@3.0.0'], catalog);
    expect(missing.ok).toBe(false);
    expect(missing.errors[0]?.code).toBe('pinned_version_not_found');

    // Tampered digest fails closed.
    const badDigest = resolvePinnedKnowhowPacks(
      [`pack:release-knowhow@2.0.0#sha256:${'f'.repeat(64)}`],
      catalog,
    );
    expect(badDigest.ok).toBe(false);
    expect(badDigest.errors[0]?.code).toBe('digest_mismatch');
  });
});

test('MISSION-WORKER-VERSION-PIN keeps the startup installation only for Codex and agy', () => {
  const root = mkdtempSync(join(tmpdir(), 'mission-worker-version-pin-'));
  try {
    for (const { agent, observed, expected } of probeMissionWorkerVersionPin(root)) {
      expect({ agent, observed }).toEqual({ agent, observed: expected });
    }
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
