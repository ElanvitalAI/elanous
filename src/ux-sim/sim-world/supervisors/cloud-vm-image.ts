// SIM-WORLD supervisors · CLOUD-VM-IMAGE (0.4.2 P1 · 내부 문서 `FEDERATION-SHARED-STATE` §3a).
// Verifies across seeds 1-5 x legacy/graph with a fake cloud device:
//   1. CLOUD-VM-IMAGE-ROLLOUT: rail sha advance -> 1 bake request -> pin updated -> VM launched on new pinned image
//      (0 mismatches) -> duplicate reconcile emits 0 extra bakes -> old unpinned images pruned -> cold reload matches.
//   2. CLOUD-VM-IMAGE-FAULTS: failed bake preserves old pin, lagging pin refuses launch fail-closed, daily cost cap holds
//      over-budget bake, device SHA mismatch rejected, pinned image never pruned, and corrupt ledger fails closed.
import { mkdirSync, writeFileSync } from 'node:fs';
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
  type CloudVmImageEvent,
} from '../../../res-graphs/cloud-vm-image.js';
import type { SimWorldScenario, SimWorldScenarioContext, SimWorldScenarioOutcome } from '../types.js';

const fail = (reason: string, diff: string): SimWorldScenarioOutcome => ({ ok: false, reason, diff });

function makeFakeDevice(opts: { failNextBake?: boolean; mismatchOnLaunch?: boolean } = {}) {
  let bakeCount = 0;
  let failBake = opts.failNextBake ?? false;
  const images = new Map<string, string>();
  const deleted: string[] = [];

  const device: CloudVmImageDevice = {
    async bakeImage({ buildSha, version }) {
      bakeCount += 1;
      if (failBake) {
        failBake = false;
        return { ok: false, error: 'fake-cloud-bake-error' };
      }
      const imageId = `golden-v${version}-${buildSha}`;
      images.set(imageId, buildSha);
      return { ok: true, imageId, bakeCostUsd: 2, verified: true };
    },
    async launchVm({ vmId, imageId }) {
      const actualSha = opts.mismatchOnLaunch ? 'wrong-sha' : (images.get(imageId) ?? 'missing');
      return { ok: true, vmId, imageId, actualSha };
    },
    async deleteImage(imageId) {
      deleted.push(imageId);
      images.delete(imageId);
      return { ok: true };
    },
  };
  return { device, getBakeCount: () => bakeCount, deleted, setFailBake: (v: boolean) => { failBake = v; } };
}

async function runRolloutScenario(ctx: SimWorldScenarioContext): Promise<SimWorldScenarioOutcome> {
  const stateRoot = join(ctx.universeRoot, `cloud-vm-image-rollout-s${ctx.seed}-${ctx.engine}`);
  mkdirSync(stateRoot, { recursive: true });
  const policy = loadCloudVmImagePolicy();
  const cloud = makeFakeDevice();
  const t0 = new Date(Date.parse('2026-12-01T00:00:00.000Z') + ctx.seed * 60_000);
  let ledger = createEmptyImageLedger(t0);
  const events: CloudVmImageEvent[] = [];

  const shas = [`s${ctx.seed}-sha1`, `s${ctx.seed}-sha2`, `s${ctx.seed}-sha3`, `s${ctx.seed}-sha4`];
  let mismatches = 0;

  for (let i = 0; i < shas.length; i += 1) {
    const sha = shas[i]!;
    const now = new Date(t0.getTime() + i * 3600_000);
    const beforeBakes = cloud.getBakeCount();

    const r = await reconcileRailDesiredSha(ledger, sha, cloud.device, policy, now);
    if (r.error || !r.baked || !r.pinUpdated) return fail('bake-or-pin-failed', `${sha}: ${r.error}`);
    ledger = r.ledger;
    events.push(...r.events);

    // Repeat reconcile on same SHA -> 0 extra bakes
    const dup = await reconcileRailDesiredSha(ledger, sha, cloud.device, policy, now);
    if (dup.baked || dup.pinUpdated) return fail('duplicate-bake-emitted', sha);
    ledger = dup.ledger;
    events.push(...dup.events);

    if (cloud.getBakeCount() - beforeBakes !== 1) return fail('bake-count-not-1', `${sha}: delta=${cloud.getBakeCount() - beforeBakes}`);

    const vm = await launchPinnedVm(ledger, `vm-${ctx.seed}-${i + 1}`, cloud.device, policy, now);
    if (vm.error || !vm.launched) return fail('vm-launch-failed', `${sha}: ${vm.error}`);
    if (vm.launched.imageId !== ledger.pinnedImageId || vm.launched.buildSha !== sha) mismatches += 1;
    ledger = vm.ledger;
    events.push(vm.event);
  }

  if (mismatches !== 0) return fail('sha-mismatch-detected', `mismatches=${mismatches}`);

  // Prune old unpinned images (keep_recent_count=2 -> v1 and v2 deleted, v3 & pinned v4 kept)
  const pr = await pruneOldImages(ledger, cloud.device, policy, new Date(t0.getTime() + 5 * 3600_000));
  ledger = pr.ledger;
  events.push(...pr.events);
  if (pr.prunedIds.length !== 2) return fail('prune-count-mismatch', `pruned=${pr.prunedIds.join(',')}`);
  if (ledger.images[ledger.pinnedImageId!]?.status !== 'ready') return fail('pinned-image-pruned', String(ledger.pinnedImageId));

  // Persist & cold reload
  const w = writeCloudVmImageLedger(stateRoot, ledger, events);
  if (!w.ok) return fail('write-failed', w.error);
  const rel = readCloudVmImageLedger(stateRoot);
  if (!rel.ok || rel.ledger.pinnedSha !== shas[shas.length - 1] || rel.ledger.seq !== ledger.seq) {
    return fail('reload-mismatch', JSON.stringify(rel));
  }

  ctx.recorder.event('cloud-vm-image.rollout', {
    seed: ctx.seed,
    engine: ctx.engine,
    bakes: cloud.getBakeCount(),
    launched: ledger.launchedVms.length,
    mismatches,
    pruned: pr.prunedIds.length,
  });
  return { ok: true };
}

async function runFaultsScenario(ctx: SimWorldScenarioContext): Promise<SimWorldScenarioOutcome> {
  const stateRoot = join(ctx.universeRoot, `cloud-vm-image-faults-s${ctx.seed}-${ctx.engine}`);
  mkdirSync(stateRoot, { recursive: true });
  const policy = loadCloudVmImagePolicy();
  const cloud = makeFakeDevice();
  const t0 = new Date(Date.parse('2026-12-01T02:00:00.000Z') + ctx.seed * 60_000);
  let ledger = createEmptyImageLedger(t0);

  // Fault 1: launch without pin refused
  const noPin = await launchPinnedVm(ledger, 'vm-none', cloud.device, policy, t0);
  if (noPin.launched || noPin.error !== 'no-pinned-image') return fail('unpinned-launch-allowed', JSON.stringify(noPin));

  // Seed v1 pin
  const r1 = await reconcileRailDesiredSha(ledger, `f${ctx.seed}-sha1`, cloud.device, policy, t0);
  if (r1.error || !r1.pinUpdated) return fail('seed-pin-failed', String(r1.error));
  ledger = r1.ledger;

  // Fault 2: failed bake preserves old pin, and launch with desiredSha != pinnedSha fails closed
  cloud.setFailBake(true);
  const r2 = await reconcileRailDesiredSha(ledger, `f${ctx.seed}-sha2`, cloud.device, policy, new Date(t0.getTime() + 60_000));
  if (r2.baked || r2.pinUpdated || r2.ledger.pinnedSha !== `f${ctx.seed}-sha1`) {
    return fail('failed-bake-mutated-pin', JSON.stringify(r2));
  }
  ledger = r2.ledger;
  const lag = await launchPinnedVm(ledger, 'vm-lag', cloud.device, policy, new Date(t0.getTime() + 120_000));
  if (lag.launched || !lag.error?.includes('pin-not-current')) return fail('lag-launch-allowed', JSON.stringify(lag));

  // Fault 3: daily bake cost cap blocks over-budget bake
  const capped = await reconcileRailDesiredSha(
    { ...ledger, dailyBakeSpendUsd: policy.bake.maxDailyBakeCostUsd },
    `f${ctx.seed}-sha3`,
    cloud.device,
    policy,
    new Date(t0.getTime() + 180_000),
  );
  if (capped.baked || !capped.error?.includes('cost cap exceeded')) return fail('cost-cap-bypassed', JSON.stringify(capped));

  // Fault 4: cloud device SHA mismatch on launch is rejected fail-closed
  const badCloud = makeFakeDevice({ mismatchOnLaunch: true });
  const rBad = await reconcileRailDesiredSha(createEmptyImageLedger(t0), `f${ctx.seed}-bad`, badCloud.device, policy, t0);
  const badLaunch = await launchPinnedVm(rBad.ledger, 'vm-mismatch', badCloud.device, policy, t0);
  if (badLaunch.launched || !badLaunch.error?.includes('vm-sha-mismatch')) return fail('mismatch-launch-allowed', JSON.stringify(badLaunch));

  // Fault 5: corrupt ledger JSON fails closed
  writeCloudVmImageLedger(stateRoot, ledger);
  writeFileSync(cloudVmImagePaths(stateRoot).ledgerPath, '{corrupt', 'utf8');
  const readBad = readCloudVmImageLedger(stateRoot);
  if (readBad.ok || readBad.missing) return fail('corrupt-ledger-not-refused', JSON.stringify(readBad));

  ctx.recorder.event('cloud-vm-image.faults', {
    seed: ctx.seed,
    engine: ctx.engine,
    unpinnedRefused: true,
    failedBakePinPreserved: true,
    costCapped: true,
    mismatchRefused: true,
    corruptRefused: true,
  });
  return { ok: true };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  { id: 'CLOUD-VM-IMAGE-ROLLOUT', title: 'Rail SHA advance -> 1 bake -> pin update -> VM uses pinned image with 0 mismatches -> old image prune', run: runRolloutScenario },
  { id: 'CLOUD-VM-IMAGE-FAULTS', title: 'Cloud VM image fail-closed on unpinned/lagging launch, failed bake, daily cost cap, SHA mismatch, and corrupt ledger', run: runFaultsScenario },
];
