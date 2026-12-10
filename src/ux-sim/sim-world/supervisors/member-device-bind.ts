import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { Database } from 'bun:sqlite';
import { createMemberDeviceStore } from '../../../nexus/members/member-devices.js';
import type { SimWorldScenario, SimWorldScenarioContext, SimWorldScenarioOutcome } from '../types.js';

async function runMemberDeviceBindSim(ctx: SimWorldScenarioContext): Promise<SimWorldScenarioOutcome> {
  const seed = ctx.seed;
  const dbDir = join(ctx.universeRoot, `member-devices-s${seed}`);
  mkdirSync(dbDir, { recursive: true, mode: 0o700 });
  const dbPath = join(dbDir, 'members.sqlite');

  // Synthetic secret canary kept only in memory to verify zero leakage in results, logs, and scene events.
  const secretCanary = `canary-secret-s${seed}-${Math.floor(ctx.random() * 1_000_000_000)}`;
  const capturedLogs: string[] = [];
  const recordedPayloads: Array<Record<string, unknown>> = [];

  const origLog = console.log;
  const origWarn = console.warn;
  const origError = console.error;
  const capture = (...args: unknown[]) => {
    capturedLogs.push(args.map((v) => String(v)).join(' '));
  };
  console.log = capture;
  console.warn = capture;
  console.error = capture;

  let tick = Date.UTC(2026, 11, 10, 0, seed, 0);
  const now = () => {
    tick += 1000;
    return tick;
  };

  const db = new Database(dbPath, { create: true });
  try {
    const store = createMemberDeviceStore(db, now);
    const memberId = `mem-synth-${seed}`;
    const injectedLimits = { devicesMax: 3 };
    const fprOf = (label: string) =>
      createHash('sha256').update(`${secretCanary}:${memberId}:${label}:public-key`).digest('hex').slice(0, 32);

    // 1. Bind 4 devices with injected devicesMax = 3:
    //    d1 -> approved (first), d2 -> pending, d3 -> pending, d4 -> device-limit
    const d1 = store.bind(
      memberId,
      { pubkeyFpr: fprOf('workstation-1'), name: 'Workstation 1', platform: 'darwin', appVersion: '0.4.11' },
      injectedLimits,
    );
    const d2 = store.bind(
      memberId,
      { pubkeyFpr: fprOf('laptop-2'), name: 'Laptop 2', platform: 'linux', appVersion: '0.4.11' },
      injectedLimits,
    );
    const d3 = store.bind(
      memberId,
      { pubkeyFpr: fprOf('phone-3'), name: 'Phone 3', platform: 'ios', appVersion: '0.4.11' },
      injectedLimits,
    );
    const d4Blocked = store.bind(
      memberId,
      { pubkeyFpr: fprOf('tablet-4'), name: 'Tablet 4', platform: 'android', appVersion: '0.4.11' },
      injectedLimits,
    );

    if (d1.outcome !== 'bound' || d1.idempotent !== false || d1.device.status !== 'approved' || d1.device.approvedBy !== 'first') {
      return { ok: false, reason: 'first-device-not-approved', diff: JSON.stringify(d1) };
    }
    if (d2.outcome !== 'bound' || d2.idempotent !== false || d2.device.status !== 'pending' || d2.device.approvedBy !== null) {
      return { ok: false, reason: 'second-device-not-pending', diff: JSON.stringify(d2) };
    }
    if (d3.outcome !== 'bound' || d3.idempotent !== false || d3.device.status !== 'pending' || d3.device.approvedBy !== null) {
      return { ok: false, reason: 'third-device-not-pending', diff: JSON.stringify(d3) };
    }
    if (d4Blocked.outcome !== 'device-limit') {
      return { ok: false, reason: 'fourth-device-not-rejected', diff: JSON.stringify(d4Blocked) };
    }

    // 2. Idempotent rebind of existing pubkey_fpr returns exact existing row even at limit.
    const d1Rebind = store.bind(
      memberId,
      { pubkeyFpr: fprOf('workstation-1'), name: 'Workstation 1 Renamed', platform: 'darwin', appVersion: '0.4.12' },
      injectedLimits,
    );
    if (
      d1Rebind.outcome !== 'bound' ||
      d1Rebind.idempotent !== true ||
      d1Rebind.device.deviceId !== d1.device.deviceId ||
      d1Rebind.device.status !== 'approved' ||
      d1Rebind.device.name !== 'Workstation 1'
    ) {
      return { ok: false, reason: 'idempotent-rebind-mismatch', diff: JSON.stringify(d1Rebind) };
    }

    // 3. Approve device 2 -> approved(device).
    const d2Approved = store.approve(d2.device.deviceId, 'device');
    if (!d2Approved || d2Approved.status !== 'approved' || d2Approved.approvedBy !== 'device') {
      return { ok: false, reason: 'approve-failed', diff: JSON.stringify(d2Approved) };
    }

    // 4. Revoke device 3, then bind device 4 again -> succeeds as pending.
    const d3Revoked = store.revoke(d3.device.deviceId);
    if (!d3Revoked || d3Revoked.status !== 'revoked' || d3Revoked.revokedAt === null) {
      return { ok: false, reason: 'revoke-failed', diff: JSON.stringify(d3Revoked) };
    }

    const d4Bound = store.bind(
      memberId,
      { pubkeyFpr: fprOf('tablet-4'), name: 'Tablet 4', platform: 'android', appVersion: '0.4.11' },
      injectedLimits,
    );
    if (d4Bound.outcome !== 'bound' || d4Bound.idempotent !== false || d4Bound.device.status !== 'pending' || d4Bound.device.approvedBy !== null) {
      return { ok: false, reason: 'rebind-after-revoke-failed', diff: JSON.stringify(d4Bound) };
    }

    // 5. Verify list() returns literal expected statuses in order.
    const listed = store.list(memberId);
    const actualStatuses = listed.map((row) => row.status);
    const expectedStatuses = ['approved', 'approved', 'revoked', 'pending'];
    if (JSON.stringify(actualStatuses) !== JSON.stringify(expectedStatuses)) {
      return {
        ok: false,
        reason: 'list-status-mismatch',
        diff: `expected=${JSON.stringify(expectedStatuses)} actual=${JSON.stringify(actualStatuses)}`,
      };
    }

    const eventPayload = {
      seed,
      devicesMax: 3,
      d1Status: d1.device.status,
      d1ApprovedBy: d1.device.approvedBy,
      d2StatusBeforeApprove: d2.device.status,
      d2StatusAfterApprove: d2Approved.status,
      d3StatusAfterRevoke: d3Revoked.status,
      d4BlockedOutcome: d4Blocked.outcome,
      d4BoundStatus: d4Bound.device.status,
      listStatuses: actualStatuses,
    };
    recordedPayloads.push(eventPayload);
    ctx.recorder.event('member.device.bind.observed', eventPayload);

    const serializedSurface = JSON.stringify({
      results: [d1, d2, d3, d4Blocked, d1Rebind, d2Approved, d3Revoked, d4Bound, listed],
      logs: capturedLogs,
      events: recordedPayloads,
    });
    const rawDbSurface = readFileSync(dbPath, 'latin1');
    if (serializedSurface.includes(secretCanary) || rawDbSurface.includes(secretCanary)) {
      return { ok: false, reason: 'secret-canary-leaked', diff: 'canary-detected-in-surface' };
    }

    return { ok: true };
  } finally {
    console.log = origLog;
    console.warn = origWarn;
    console.error = origError;
    db.close();
  }
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'MEMBER-DEVICE-BIND',
    title: 'Member device binding: first auto-approved, subsequent pending, limit enforced, rebind after revoke, zero secret leak',
    run: runMemberDeviceBindSim,
  },
];
