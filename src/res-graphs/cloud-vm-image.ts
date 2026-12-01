/**
 * CLOUD-VM-IMAGE — golden cloud VM image ledger & lifecycle controller
 * (내부 문서 `FEDERATION-SHARED-STATE` §3a · absorbs legacy CLOUD-VM / PR #40724).
 *
 * Responsibilities:
 *  - Maintain a single durable image ledger (`buildSha -> imageId`, active pin, daily bake spend).
 *  - On rail desired SHA advance, issue exactly 1 golden image bake request (single-flight dedupe),
 *    verify the artifact, and atomically advance the pin (previous pin preserved on failure).
 *  - Launch burst VMs strictly from the current pinned image with 0 SHA mismatches (fail-closed).
 *  - Prune old unpinned images per retention policy while always protecting the pinned image.
 *  - Enforce daily bake cost cap fail-closed.
 */
import { appendFileSync, existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { parse as parseYaml } from 'yaml';

export interface CloudVmImagePolicy {
  readonly schema: 1;
  readonly bake: {
    readonly maxConcurrentBakes: number;
    readonly maxDailyBakeCostUsd: number;
    readonly estimatedBakeCostUsd: number;
    readonly requireRailDesiredSha: boolean;
    readonly verifyGoldenContents: boolean;
  };
  readonly launch: {
    readonly requirePinnedImage: boolean;
    readonly forbidShaMismatch: boolean;
  };
  readonly retention: {
    readonly keepPinned: boolean;
    readonly keepRecentCount: number;
    readonly maxAgeDays: number;
  };
}

export interface GoldenImageRecord {
  readonly imageId: string;
  readonly buildSha: string;
  readonly version: number;
  readonly createdAt: string;
  readonly verified: boolean;
  readonly bakeCostUsd: number;
  readonly status: 'ready' | 'pruned';
  readonly prunedAt?: string;
}

export interface LaunchedVmRecord {
  readonly vmId: string;
  readonly imageId: string;
  readonly buildSha: string;
  readonly launchedAt: string;
}

export interface CloudVmImageLedger {
  readonly schema: 'cloud-vm-image/v1';
  readonly seq: number;
  readonly desiredSha: string | null;
  readonly pinnedImageId: string | null;
  readonly pinnedSha: string | null;
  readonly nextVersion: number;
  readonly dailySpendDate: string;
  readonly dailyBakeSpendUsd: number;
  readonly updatedAt: string;
  readonly images: Readonly<Record<string, GoldenImageRecord>>;
  readonly launchedVms: readonly LaunchedVmRecord[];
}

export interface CloudVmImageEvent {
  readonly at: string;
  readonly seq: number;
  readonly kind:
    | 'bake-requested'
    | 'bake-succeeded'
    | 'bake-failed'
    | 'bake-deduped'
    | 'bake-cost-capped'
    | 'pin-updated'
    | 'vm-launched'
    | 'vm-launch-refused'
    | 'image-pruned'
    | 'image-prune-failed';
  readonly detail: string;
}

export interface CloudVmImageDevice {
  bakeImage(req: { readonly buildSha: string; readonly version: number }): Promise<
    | { readonly ok: true; readonly imageId: string; readonly bakeCostUsd: number; readonly verified: boolean }
    | { readonly ok: false; readonly error: string }
  >;
  launchVm(req: { readonly vmId: string; readonly imageId: string; readonly expectedSha: string }): Promise<
    | { readonly ok: true; readonly vmId: string; readonly imageId: string; readonly actualSha: string }
    | { readonly ok: false; readonly error: string }
  >;
  deleteImage(imageId: string): Promise<{ readonly ok: true } | { readonly ok: false; readonly error: string }>;
}

export const cloudVmImagePolicyPath = (repoRoot = resolve(import.meta.dir, '../..')): string =>
  join(repoRoot, 'graphs', 'policies', 'cloud-vm-image.yaml');

function posInt(obj: Record<string, unknown>, key: string, path: string): number {
  const v = obj[key];
  if (typeof v !== 'number' || !Number.isInteger(v) || v < 1) {
    throw new Error(`cloud-vm-image policy: invalid ${path}.${key}`);
  }
  return v;
}

function reqBool(obj: Record<string, unknown>, key: string, path: string): boolean {
  const v = obj[key];
  if (typeof v !== 'boolean') throw new Error(`cloud-vm-image policy: invalid ${path}.${key}`);
  return v;
}

/** Strict YAML parser for graphs/policies/cloud-vm-image.yaml. */
export function parseCloudVmImagePolicy(text: string): CloudVmImagePolicy {
  const raw = parseYaml(text) as Record<string, unknown> | null;
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw new Error('cloud-vm-image policy: root must be a mapping');
  if (raw.schema !== 1) throw new Error('cloud-vm-image policy: schema must be 1');
  const bake = raw.bake as Record<string, unknown> | undefined;
  const launch = raw.launch as Record<string, unknown> | undefined;
  const ret = raw.retention as Record<string, unknown> | undefined;
  if (!bake || typeof bake !== 'object') throw new Error('cloud-vm-image policy: missing bake');
  if (!launch || typeof launch !== 'object') throw new Error('cloud-vm-image policy: missing launch');
  if (!ret || typeof ret !== 'object') throw new Error('cloud-vm-image policy: missing retention');
  return {
    schema: 1,
    bake: {
      maxConcurrentBakes: posInt(bake, 'max_concurrent_bakes', 'bake'),
      maxDailyBakeCostUsd: posInt(bake, 'max_daily_bake_cost_usd', 'bake'),
      estimatedBakeCostUsd: posInt(bake, 'estimated_bake_cost_usd', 'bake'),
      requireRailDesiredSha: reqBool(bake, 'require_rail_desired_sha', 'bake'),
      verifyGoldenContents: reqBool(bake, 'verify_golden_contents', 'bake'),
    },
    launch: {
      requirePinnedImage: reqBool(launch, 'require_pinned_image', 'launch'),
      forbidShaMismatch: reqBool(launch, 'forbid_sha_mismatch', 'launch'),
    },
    retention: {
      keepPinned: reqBool(ret, 'keep_pinned', 'retention'),
      keepRecentCount: posInt(ret, 'keep_recent_count', 'retention'),
      maxAgeDays: posInt(ret, 'max_age_days', 'retention'),
    },
  };
}

export function loadCloudVmImagePolicy(path = cloudVmImagePolicyPath()): CloudVmImagePolicy {
  return parseCloudVmImagePolicy(readFileSync(path, 'utf8'));
}

export function createEmptyImageLedger(now: Date): CloudVmImageLedger {
  const iso = now.toISOString();
  return {
    schema: 'cloud-vm-image/v1',
    seq: 0,
    desiredSha: null,
    pinnedImageId: null,
    pinnedSha: null,
    nextVersion: 1,
    dailySpendDate: iso.slice(0, 10),
    dailyBakeSpendUsd: 0,
    updatedAt: iso,
    images: {},
    launchedVms: [],
  };
}

function resetDailySpendIfNeeded(ledger: CloudVmImageLedger, now: Date): { date: string; spend: number } {
  const today = now.toISOString().slice(0, 10);
  return ledger.dailySpendDate === today ? { date: today, spend: ledger.dailyBakeSpendUsd } : { date: today, spend: 0 };
}

/**
 * Reconcile the image ledger against a new rail `desiredSha`:
 *  - If a verified ready image for `desiredSha` already exists, re-pin it with 0 duplicate bakes.
 *  - Otherwise enforce daily bake cost cap, issue exactly 1 bake request, verify contents,
 *    and atomically update the pin (previous pin stays intact if bake/verify fails).
 */
export async function reconcileRailDesiredSha(
  ledger: CloudVmImageLedger,
  desiredSha: string,
  device: CloudVmImageDevice,
  policy: CloudVmImagePolicy,
  now: Date,
): Promise<{
  readonly ledger: CloudVmImageLedger;
  readonly baked: boolean;
  readonly pinUpdated: boolean;
  readonly error: string | null;
  readonly events: readonly CloudVmImageEvent[];
}> {
  const sha = desiredSha.trim();
  const events: CloudVmImageEvent[] = [];
  let seq = ledger.seq + 1;
  const iso = now.toISOString();

  if (policy.bake.requireRailDesiredSha && !sha) {
    events.push({ at: iso, seq, kind: 'bake-failed', detail: 'empty desiredSha' });
    return { ledger: { ...ledger, seq, updatedAt: iso }, baked: false, pinUpdated: false, error: 'empty-desired-sha', events };
  }

  // Already have a verified ready image for this SHA -> reuse without duplicate bake
  const existing = Object.values(ledger.images).find(
    (img) => img.buildSha === sha && img.status === 'ready' && (!policy.bake.verifyGoldenContents || img.verified),
  );
  if (existing) {
    const pinChanged = ledger.pinnedImageId !== existing.imageId || ledger.pinnedSha !== sha;
    events.push({ at: iso, seq, kind: 'bake-deduped', detail: `reused ${existing.imageId} for sha ${sha}` });
    if (pinChanged) {
      seq += 1;
      events.push({ at: iso, seq, kind: 'pin-updated', detail: `pin -> ${existing.imageId} (${sha})` });
    }
    return {
      ledger: {
        ...ledger,
        seq,
        desiredSha: sha,
        pinnedImageId: existing.imageId,
        pinnedSha: sha,
        updatedAt: iso,
      },
      baked: false,
      pinUpdated: pinChanged,
      error: null,
      events,
    };
  }

  // Check daily bake cost cap before issuing bake
  const daily = resetDailySpendIfNeeded(ledger, now);
  if (daily.spend + policy.bake.estimatedBakeCostUsd > policy.bake.maxDailyBakeCostUsd) {
    const err = `daily bake cost cap exceeded (${daily.spend + policy.bake.estimatedBakeCostUsd} > ${policy.bake.maxDailyBakeCostUsd})`;
    events.push({ at: iso, seq, kind: 'bake-cost-capped', detail: err });
    return {
      ledger: { ...ledger, seq, desiredSha: sha, dailySpendDate: daily.date, dailyBakeSpendUsd: daily.spend, updatedAt: iso },
      baked: false,
      pinUpdated: false,
      error: err,
      events,
    };
  }

  const version = ledger.nextVersion;
  events.push({ at: iso, seq, kind: 'bake-requested', detail: `sha=${sha} version=v${version}` });
  const bakedRes = await device.bakeImage({ buildSha: sha, version });
  if (!bakedRes.ok) {
    seq += 1;
    events.push({ at: iso, seq, kind: 'bake-failed', detail: `sha=${sha} error=${bakedRes.error}` });
    return {
      ledger: { ...ledger, seq, desiredSha: sha, dailySpendDate: daily.date, dailyBakeSpendUsd: daily.spend, updatedAt: iso },
      baked: false,
      pinUpdated: false,
      error: bakedRes.error,
      events,
    };
  }
  if (policy.bake.verifyGoldenContents && !bakedRes.verified) {
    seq += 1;
    const err = `golden image verification failed for ${bakedRes.imageId}`;
    events.push({ at: iso, seq, kind: 'bake-failed', detail: err });
    return {
      ledger: {
        ...ledger,
        seq,
        desiredSha: sha,
        dailySpendDate: daily.date,
        dailyBakeSpendUsd: daily.spend + bakedRes.bakeCostUsd,
        updatedAt: iso,
      },
      baked: false,
      pinUpdated: false,
      error: err,
      events,
    };
  }

  const record: GoldenImageRecord = {
    imageId: bakedRes.imageId,
    buildSha: sha,
    version,
    createdAt: iso,
    verified: bakedRes.verified,
    bakeCostUsd: bakedRes.bakeCostUsd,
    status: 'ready',
  };
  seq += 1;
  events.push({ at: iso, seq, kind: 'bake-succeeded', detail: `${record.imageId} (sha=${sha}, cost=${record.bakeCostUsd})` });
  seq += 1;
  events.push({ at: iso, seq, kind: 'pin-updated', detail: `pin -> ${record.imageId} (${sha})` });

  return {
    ledger: {
      ...ledger,
      seq,
      desiredSha: sha,
      pinnedImageId: record.imageId,
      pinnedSha: sha,
      nextVersion: version + 1,
      dailySpendDate: daily.date,
      dailyBakeSpendUsd: daily.spend + bakedRes.bakeCostUsd,
      updatedAt: iso,
      images: { ...ledger.images, [record.imageId]: record },
    },
    baked: true,
    pinUpdated: true,
    error: null,
    events,
  };
}

/**
 * Launch a VM using strictly the current pinned image matching `desiredSha`.
 * Refuses fail-closed if no pin exists, if pin lags `desiredSha`, or if the launched VM reports a mismatched SHA.
 */
export async function launchPinnedVm(
  ledger: CloudVmImageLedger,
  vmId: string,
  device: CloudVmImageDevice,
  policy: CloudVmImagePolicy,
  now: Date,
): Promise<{
  readonly ledger: CloudVmImageLedger;
  readonly launched: LaunchedVmRecord | null;
  readonly error: string | null;
  readonly event: CloudVmImageEvent;
}> {
  const seq = ledger.seq + 1;
  const iso = now.toISOString();
  if (policy.launch.requirePinnedImage && !ledger.pinnedImageId) {
    const err = 'no-pinned-image';
    return { ledger, launched: null, error: err, event: { at: iso, seq, kind: 'vm-launch-refused', detail: `${vmId}: ${err}` } };
  }
  const pinnedImg = ledger.pinnedImageId ? ledger.images[ledger.pinnedImageId] : undefined;
  if (!pinnedImg || pinnedImg.status !== 'ready') {
    const err = 'pinned-image-unavailable';
    return { ledger, launched: null, error: err, event: { at: iso, seq, kind: 'vm-launch-refused', detail: `${vmId}: ${err}` } };
  }
  if (policy.launch.forbidShaMismatch && ledger.desiredSha && ledger.pinnedSha !== ledger.desiredSha) {
    const err = `pin-not-current:${ledger.pinnedSha ?? 'none'}!=${ledger.desiredSha}`;
    return { ledger, launched: null, error: err, event: { at: iso, seq, kind: 'vm-launch-refused', detail: `${vmId}: ${err}` } };
  }

  const res = await device.launchVm({ vmId, imageId: pinnedImg.imageId, expectedSha: pinnedImg.buildSha });
  if (!res.ok) {
    return {
      ledger,
      launched: null,
      error: res.error,
      event: { at: iso, seq, kind: 'vm-launch-refused', detail: `${vmId}: ${res.error}` },
    };
  }
  if (policy.launch.forbidShaMismatch && res.actualSha !== pinnedImg.buildSha) {
    const err = `vm-sha-mismatch:${res.actualSha}!=${pinnedImg.buildSha}`;
    return {
      ledger,
      launched: null,
      error: err,
      event: { at: iso, seq, kind: 'vm-launch-refused', detail: `${vmId}: ${err}` },
    };
  }

  const rec: LaunchedVmRecord = { vmId: res.vmId, imageId: res.imageId, buildSha: res.actualSha, launchedAt: iso };
  return {
    ledger: { ...ledger, seq, updatedAt: iso, launchedVms: [...ledger.launchedVms, rec] },
    launched: rec,
    error: null,
    event: { at: iso, seq, kind: 'vm-launched', detail: `${vmId} using ${res.imageId} (sha=${res.actualSha})` },
  };
}

/**
 * Prune old unpinned images beyond `keepRecentCount` or older than `maxAgeDays`.
 * When `keepPinned` is true, the currently pinned image is NEVER deleted.
 */
export async function pruneOldImages(
  ledger: CloudVmImageLedger,
  device: CloudVmImageDevice,
  policy: CloudVmImagePolicy,
  now: Date,
): Promise<{
  readonly ledger: CloudVmImageLedger;
  readonly prunedIds: readonly string[];
  readonly events: readonly CloudVmImageEvent[];
}> {
  const readyImgs = Object.values(ledger.images)
    .filter((img) => img.status === 'ready')
    .sort((a, b) => b.version - a.version || b.createdAt.localeCompare(a.createdAt));

  const keepIds = new Set<string>();
  if (policy.retention.keepPinned && ledger.pinnedImageId) keepIds.add(ledger.pinnedImageId);
  for (const img of readyImgs) {
    if (keepIds.size >= policy.retention.keepRecentCount) break;
    keepIds.add(img.imageId);
  }

  // 출처: graphs/policies/cloud-vm-image.yaml (retention.max_age_days)
  const maxAgeMs = policy.retention.maxAgeDays * 86_400_000;
  const prunedIds: string[] = [];
  const events: CloudVmImageEvent[] = [];
  let seq = ledger.seq;
  const iso = now.toISOString();
  const nextImages: Record<string, GoldenImageRecord> = { ...ledger.images };

  for (const img of readyImgs) {
    if (policy.retention.keepPinned && img.imageId === ledger.pinnedImageId) continue;
    const expired = now.getTime() - Date.parse(img.createdAt) >= maxAgeMs;
    const surplus = !keepIds.has(img.imageId);
    if (!surplus && !expired) continue;

    seq += 1;
    const del = await device.deleteImage(img.imageId);
    if (!del.ok) {
      events.push({ at: iso, seq, kind: 'image-prune-failed', detail: `${img.imageId}: ${del.error}` });
      continue;
    }
    nextImages[img.imageId] = { ...img, status: 'pruned', prunedAt: iso };
    prunedIds.push(img.imageId);
    events.push({ at: iso, seq, kind: 'image-pruned', detail: `${img.imageId} (sha=${img.buildSha})` });
  }

  return {
    ledger: { ...ledger, seq, updatedAt: iso, images: nextImages },
    prunedIds,
    events,
  };
}

// ── Single-door atomic persistence (§3a) ───────────────────────────────────────────────────────────────────────────

export function cloudVmImagePaths(stateRoot: string): {
  readonly dir: string;
  readonly ledgerPath: string;
  readonly eventsPath: string;
} {
  const dir = join(stateRoot, 'cloud-vm-image');
  return { dir, ledgerPath: join(dir, 'ledger.json'), eventsPath: join(dir, 'events.jsonl') };
}

export function writeCloudVmImageLedger(
  stateRoot: string,
  ledger: CloudVmImageLedger,
  events: readonly CloudVmImageEvent[] = [],
): { readonly ok: true } | { readonly ok: false; readonly error: string } {
  const paths = cloudVmImagePaths(stateRoot);
  try {
    mkdirSync(paths.dir, { recursive: true });
    const tmp = `${paths.ledgerPath}.${process.pid}.tmp`;
    writeFileSync(tmp, `${JSON.stringify(ledger, null, 2)}\n`, 'utf8');
    renameSync(tmp, paths.ledgerPath);
    if (events.length > 0) {
      appendFileSync(paths.eventsPath, `${events.map((e) => JSON.stringify(e)).join('\n')}\n`, 'utf8');
    }
    return { ok: true };
  } catch (error) {
    return { ok: false, error: error instanceof Error ? error.message : String(error) };
  }
}

export function readCloudVmImageLedger(
  stateRoot: string,
): { readonly ok: true; readonly ledger: CloudVmImageLedger } | { readonly ok: false; readonly missing: boolean; readonly error: string } {
  const paths = cloudVmImagePaths(stateRoot);
  if (!existsSync(paths.ledgerPath)) {
    return { ok: false, missing: true, error: `cloud-vm-image ledger missing: ${paths.ledgerPath}` };
  }
  try {
    const parsed = JSON.parse(readFileSync(paths.ledgerPath, 'utf8')) as Partial<CloudVmImageLedger>;
    if (!parsed || parsed.schema !== 'cloud-vm-image/v1' || !parsed.images || typeof parsed.images !== 'object') {
      return { ok: false, missing: false, error: 'cloud-vm-image ledger invalid schema' };
    }
    return { ok: true, ledger: parsed as CloudVmImageLedger };
  } catch (error) {
    return { ok: false, missing: false, error: `cloud-vm-image ledger corrupt: ${error instanceof Error ? error.message : String(error)}` };
  }
}
