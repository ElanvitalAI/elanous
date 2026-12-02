// SIM-WORLD supervisors · RAIL-PIN-DESIRED-SHA (0.4.5 P1 OP):
//   1. Exact DESIRED.json SHA delivered to ALL hosts (including local) with RAIL_SHA / RAIL_EXPECTED_SHA / RAIL_USE_DESIRED=1
//      in child env + post-install SHA verification (zero independent origin/main re-resolution).
//   2. Concurrent rail lock (O_EXCL) refuses overlapping rail runs without mutating DESIRED.json / DESIRED.prev.json.
//   3. DESIRED.prev.json backup failure (injected fault) fails closed and leaves DESIRED.json byte-for-byte untouched.
//   4. DESIRED.prev.json rollback restores previous SHA with monotonic generation; host SHA mismatch triggers auto-rollback.
//   Deterministic across seeds 1..5 and `--engine both`.
import { mkdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { DEFAULT_RETRY_HOSTS } from '../../../kit/resource-facts/defaults.js';
import {
  acquireRailLock,
  defaultAtomicWrite,
  DESIRED_FILENAME,
  DESIRED_PREV_FILENAME,
  dispatchPinnedRail,
  pinDesiredSha,
  readDesiredRecord,
  rollbackDesiredSha,
} from '../../../kit/stage-ledger/rail-desired.js';
import { desiredSha } from '../../../nexus/host-registry/desired-sha.js';
import type { SimWorldDeviceDef, SimWorldScenario, SimWorldScenarioContext } from '../types.js';

interface RailPinUniverse {
  readonly railDir: string;
}

export const simWorldDevices: readonly SimWorldDeviceDef<RailPinUniverse>[] = [{
  id: 'RAIL-PIN-DESIRED-UNIVERSE',
  title: 'isolated DESIRED.json / DESIRED.prev.json / rail-lock directory for RAIL-PIN-DESIRED-SHA',
  create: (ctx) => {
    const railDir = join(ctx.universeRoot, `rail-pin-${ctx.engine}-s${ctx.seed}`);
    mkdirSync(railDir, { recursive: true });
    return { railDir };
  },
}];

function seedSha(prefix: string, seed: number): string {
  return `${prefix}${String(seed).repeat(40 - prefix.length)}`.slice(0, 40).toLowerCase();
}

async function runRailPinDesiredShaScenario(
  ctx: SimWorldScenarioContext,
): Promise<{ ok: true } | { ok: false; reason: string; diff: string }> {
  const env = ctx.device<RailPinUniverse>('RAIL-PIN-DESIRED-UNIVERSE');
  const hosts = ['local', ...DEFAULT_RETRY_HOSTS];
  const shaV1 = seedSha('a100', ctx.seed);
  const shaV2 = seedSha('b200', ctx.seed);
  const shaBad = seedSha('c300', ctx.seed);
  const t0 = new Date(Date.UTC(2026, 11, 1, 5, ctx.seed, 0));

  // 1. Pin V1 and dispatch to ALL hosts (including local) -> verify exact SHA + env forwarded
  const seenCalls: Array<{ host: string; sha: string; railSha: string | undefined; useDesired: string | undefined }> = [];
  const r1 = await dispatchPinnedRail({
    railDir: env.railDir,
    hosts,
    by: 'OP',
    targetSha: shaV1,
    now: t0,
    installHost: (call) => {
      seenCalls.push({ host: call.host, sha: call.sha, railSha: call.env.RAIL_SHA, useDesired: call.env.RAIL_USE_DESIRED });
      return { ok: true, installedSha: call.env.RAIL_SHA ?? null };
    },
  });
  if (!r1.ok || r1.pinnedSha !== shaV1 || seenCalls.length !== hosts.length
    || seenCalls.some((c) => c.sha !== shaV1 || c.railSha !== shaV1 || c.useDesired !== '1')
    || desiredSha(join(env.railDir, DESIRED_FILENAME)) !== shaV1) {
    return { ok: false, reason: 'initial pinned rail dispatch did not deliver exact SHA to all hosts', diff: JSON.stringify({ r1, seenCalls }) };
  }

  // 2. Concurrent rail lock refuses overlapping run without mutating DESIRED.json
  const heldLock = acquireRailLock(env.railDir, 'concurrent-holder', t0);
  if (!heldLock.ok) return { ok: false, reason: 'failed to acquire test rail lock', diff: JSON.stringify(heldLock) };
  const blocked = await dispatchPinnedRail({
    railDir: env.railDir,
    hosts,
    by: 'OP',
    targetSha: shaV2,
    now: new Date(t0.getTime() + 1000),
    installHost: () => ({ ok: true, installedSha: shaV2 }),
  });
  heldLock.release();
  if (blocked.ok || blocked.reason !== 'rail-locked' || desiredSha(join(env.railDir, DESIRED_FILENAME)) !== shaV1) {
    return { ok: false, reason: 'concurrent rail run was not refused by lock', diff: JSON.stringify(blocked) };
  }

  // 3. Fault injection: DESIRED.prev.json backup failure fails closed & leaves DESIRED.json byte-identical
  const desiredPath = join(env.railDir, DESIRED_FILENAME);
  const beforeFaultBytes = readFileSync(desiredPath, 'utf8');
  const faultPin = pinDesiredSha({
    railDir: env.railDir,
    sha: shaV2,
    by: 'OP',
    now: new Date(t0.getTime() + 2000),
    fsOps: {
      writeAtomic: (targetPath, content) => {
        if (targetPath.endsWith(DESIRED_PREV_FILENAME)) throw new Error('EACCES prev backup denied');
        defaultAtomicWrite(targetPath, content);
      },
    },
  });
  const afterFaultBytes = readFileSync(desiredPath, 'utf8');
  if (faultPin.ok || !faultPin.reason.startsWith('prev-backup-failed') || afterFaultBytes !== beforeFaultBytes) {
    return { ok: false, reason: 'prev backup failure did not fail closed or mutated DESIRED.json', diff: JSON.stringify(faultPin) };
  }

  // 4. Pin V2 with host SHA mismatch + rollbackOnFailure -> auto-rolls back to V1 via DESIRED.prev.json
  const rMismatch = await dispatchPinnedRail({
    railDir: env.railDir,
    hosts,
    by: 'OP',
    targetSha: shaV2,
    rollbackOnFailure: true,
    now: new Date(t0.getTime() + 3000),
    installHost: (call) => ({
      ok: true,
      installedSha: call.host === 'local' ? shaBad : call.sha,
    }),
  });
  const afterAutoRb = readDesiredRecord(desiredPath);
  if (rMismatch.ok || rMismatch.rolledBackTo !== shaV1 || afterAutoRb?.sha !== shaV1 || afterAutoRb?.rolledBackFrom !== shaV2) {
    return { ok: false, reason: 'host SHA mismatch did not fail closed and auto-rollback to DESIRED.prev.json', diff: JSON.stringify({ rMismatch, afterAutoRb }) };
  }

  // 5. Explicit pin V2 -> explicit rollbackDesiredSha -> restores V1 with strictly increasing gen
  const p2 = pinDesiredSha({ railDir: env.railDir, sha: shaV2, by: 'OP', now: new Date(t0.getTime() + 4000) });
  const rb = rollbackDesiredSha({ railDir: env.railDir, by: 'OP', now: new Date(t0.getTime() + 5000) });
  if (!p2.ok || !rb.ok || rb.rolledBackTo !== shaV1 || rb.record.gen <= p2.record.gen) {
    return { ok: false, reason: 'explicit rollbackDesiredSha failed', diff: JSON.stringify({ p2, rb }) };
  }

  ctx.recorder.event('supervisors:rail-pin-desired-sha', {
    seed: ctx.seed,
    engine: ctx.engine,
    hostsCount: hosts.length,
    shaV1,
    shaV2,
    lockRefused: blocked.reason,
    prevFaultFailClosed: !faultPin.ok,
    autoRollbackTo: rMismatch.rolledBackTo,
    explicitRollbackGen: rb.record.gen,
  });

  return { ok: true };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'RAIL-PIN-DESIRED-SHA',
    title: 'rail-now pins exact DESIRED.json SHA across all hosts with O_EXCL lock, fail-closed DESIRED.prev backup, and rollback',
    devices: ['RAIL-PIN-DESIRED-UNIVERSE'],
    run: runRailPinDesiredShaScenario,
  },
];
