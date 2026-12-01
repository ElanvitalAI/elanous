import { afterEach, expect, test } from 'bun:test';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  cloudVmImagePaths,
  createEmptyImageLedger,
  launchPinnedVm,
  loadCloudVmImagePolicy,
  pruneOldImages,
  readCloudVmImageLedger,
  reconcileRailDesiredSha,
  writeCloudVmImageLedger,
  type CloudVmImageDevice,
} from './cloud-vm-image.js';

const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

function createFakeCloudDevice(opts: {
  failNextBake?: boolean;
  unverifiedBake?: boolean;
  mismatchShaOnLaunch?: boolean;
} = {}) {
  const bakes: Array<{ buildSha: string; version: number; imageId: string }> = [];
  const launches: Array<{ vmId: string; imageId: string; expectedSha: string }> = [];
  const deletes: string[] = [];
  const registry = new Map<string, string>();
  let failBake = opts.failNextBake ?? false;

  const device: CloudVmImageDevice = {
    async bakeImage({ buildSha, version }) {
      if (failBake) {
        failBake = false;
        return { ok: false, error: 'simulated-cloud-bake-timeout' };
      }
      const imageId = `img-v${version}-${buildSha.slice(0, 8)}`;
      registry.set(imageId, buildSha);
      bakes.push({ buildSha, version, imageId });
      return { ok: true, imageId, bakeCostUsd: 2, verified: !(opts.unverifiedBake ?? false) };
    },
    async launchVm({ vmId, imageId, expectedSha }) {
      launches.push({ vmId, imageId, expectedSha });
      const actualSha = opts.mismatchShaOnLaunch ? 'stale-sha-wrong' : (registry.get(imageId) ?? 'missing');
      return { ok: true, vmId, imageId, actualSha };
    },
    async deleteImage(imageId) {
      deletes.push(imageId);
      registry.delete(imageId);
      return { ok: true };
    },
  };
  return { device, bakes, launches, deletes, setFailNextBake: (v: boolean) => { failBake = v; } };
}

test('CLOUD-VM-IMAGE: rail sha advance -> bake 1 -> pin update -> VM uses new pinned image (0 mismatch) -> old image pruned', async () => {
  const root = mkdtempSync(join(tmpdir(), 'cloud-vm-image-unit-'));
  dirs.push(root);
  const policy = loadCloudVmImagePolicy();
  const cloud = createFakeCloudDevice();
  const t0 = new Date('2026-12-01T00:00:00.000Z');
  let ledger = createEmptyImageLedger(t0);

  // Rail advances across 3 SHAs: each emits exactly 1 bake, updates pin, launches VM on exact pinned image
  const shas = ['sha11111111', 'sha22222222', 'sha33333333'];
  for (let i = 0; i < shas.length; i += 1) {
    const sha = shas[i]!;
    const now = new Date(t0.getTime() + i * 3600_000);
    const rec = await reconcileRailDesiredSha(ledger, sha, cloud.device, policy, now);
    expect(rec.error).toBeNull();
    expect(rec.baked).toBe(true);
    expect(rec.pinUpdated).toBe(true);
    ledger = rec.ledger;

    // Duplicate reconcile for same SHA does 0 extra bakes
    const dup = await reconcileRailDesiredSha(ledger, sha, cloud.device, policy, now);
    expect(dup.baked).toBe(false);
    expect(dup.pinUpdated).toBe(false);
    ledger = dup.ledger;

    const launch = await launchPinnedVm(ledger, `vm-burst-${i + 1}`, cloud.device, policy, now);
    expect(launch.error).toBeNull();
    expect(launch.launched?.imageId).toBe(ledger.pinnedImageId!);
    expect(launch.launched?.buildSha).toBe(sha);
    ledger = launch.ledger;
  }

  expect(cloud.bakes).toHaveLength(3);
  expect(cloud.launches).toHaveLength(3);
  // Every launched VM matched the rail desired SHA at launch (0 mismatches)
  expect(ledger.launchedVms.map((v) => v.buildSha)).toEqual(shas);

  // Retention keep_recent_count=2: prune deletes oldest (v1), preserves pinned (v3) and recent (v2)
  const pruned = await pruneOldImages(ledger, cloud.device, policy, new Date(t0.getTime() + 4 * 3600_000));
  expect(pruned.prunedIds).toEqual(['img-v1-sha11111']);
  expect(cloud.deletes).toEqual(['img-v1-sha11111']);
  ledger = pruned.ledger;
  expect(ledger.images[ledger.pinnedImageId!]?.status).toBe('ready');

  // Persist & reload
  expect(writeCloudVmImageLedger(root, ledger, pruned.events).ok).toBe(true);
  const reloaded = readCloudVmImageLedger(root);
  expect(reloaded.ok).toBe(true);
  if (reloaded.ok) {
    expect(reloaded.ledger.pinnedImageId).toBe('img-v3-sha33333');
    expect(reloaded.ledger.pinnedSha).toBe('sha33333333');
  }
});

test('CLOUD-VM-IMAGE: failed bake preserves old pin, mismatched launch fails closed, daily cost cap enforced, corrupt ledger fails closed', async () => {
  const root = mkdtempSync(join(tmpdir(), 'cloud-vm-image-faults-'));
  dirs.push(root);
  const policy = loadCloudVmImagePolicy();
  const cloud = createFakeCloudDevice();
  const t0 = new Date('2026-12-01T00:00:00.000Z');
  let ledger = createEmptyImageLedger(t0);

  // Launching before any pin fails closed
  const noPin = await launchPinnedVm(ledger, 'vm-early', cloud.device, policy, t0);
  expect(noPin.launched).toBeNull();
  expect(noPin.error).toBe('no-pinned-image');

  // Seed good v1 pin
  const r1 = await reconcileRailDesiredSha(ledger, 'sha-good-1', cloud.device, policy, t0);
  expect(r1.pinUpdated).toBe(true);
  ledger = r1.ledger;

  // Next rail SHA bake fails -> old pin preserved, launching on lagging pin is refused fail-closed
  cloud.setFailNextBake(true);
  const rFail = await reconcileRailDesiredSha(ledger, 'sha-bad-2', cloud.device, policy, new Date(t0.getTime() + 60_000));
  expect(rFail.baked).toBe(false);
  expect(rFail.pinUpdated).toBe(false);
  expect(rFail.error).toBe('simulated-cloud-bake-timeout');
  expect(rFail.ledger.pinnedSha).toBe('sha-good-1');
  ledger = rFail.ledger;

  const lagLaunch = await launchPinnedVm(ledger, 'vm-lagging', cloud.device, policy, new Date(t0.getTime() + 120_000));
  expect(lagLaunch.launched).toBeNull();
  expect(lagLaunch.error).toContain('pin-not-current');

  // Cost cap enforcement (spend already at maxDailyBakeCostUsd -> refuses new bake)
  const cappedLedger = { ...ledger, dailyBakeSpendUsd: policy.bake.maxDailyBakeCostUsd };
  const rCap = await reconcileRailDesiredSha(cappedLedger, 'sha-over-cap', cloud.device, policy, new Date(t0.getTime() + 180_000));
  expect(rCap.baked).toBe(false);
  expect(rCap.error).toContain('cost cap exceeded');

  // Device returning mismatched actualSha is rejected fail-closed
  const badCloud = createFakeCloudDevice({ mismatchShaOnLaunch: true });
  const rBad = await reconcileRailDesiredSha(createEmptyImageLedger(t0), 'sha-mismatch-1', badCloud.device, policy, t0);
  const badLaunch = await launchPinnedVm(rBad.ledger, 'vm-bad-sha', badCloud.device, policy, t0);
  expect(badLaunch.launched).toBeNull();
  expect(badLaunch.error).toContain('vm-sha-mismatch');

  // Corrupt JSON ledger fails closed
  expect(writeCloudVmImageLedger(root, ledger).ok).toBe(true);
  writeFileSync(cloudVmImagePaths(root).ledgerPath, '{broken', 'utf8');
  const corrupt = readCloudVmImageLedger(root);
  expect(corrupt.ok).toBe(false);
  if (!corrupt.ok) expect(corrupt.missing).toBe(false);
});
