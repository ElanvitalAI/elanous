import { randomUUID } from 'node:crypto';
import type { Database } from 'bun:sqlite';

export type MemberDeviceStatus = 'approved' | 'pending' | 'revoked';
export type MemberDeviceApprovalSource = 'first' | 'device' | 'recovery';

export interface MemberDevice {
  readonly deviceId: string;
  readonly memberId: string;
  readonly pubkeyFpr: string;
  readonly name: string;
  readonly platform: string;
  readonly appVersion: string;
  readonly status: MemberDeviceStatus;
  readonly approvedBy: MemberDeviceApprovalSource | null;
  readonly createdAt: string;
  readonly lastSeen: string;
  readonly revokedAt: string | null;
}

export interface MemberDeviceBindInput {
  readonly pubkeyFpr: string;
  readonly name: string;
  readonly platform: string;
  readonly appVersion: string;
}

export interface MemberDeviceLimits {
  /** Caller-injected limit from member_plan_catalog.entitlements_json (devices.max). */
  readonly devicesMax: number;
}

export type BindMemberDeviceResult =
  | { readonly outcome: 'bound'; readonly device: MemberDevice; readonly idempotent: boolean }
  | { readonly outcome: 'device-limit' };

export interface MemberDeviceStore {
  bind(memberId: string, input: MemberDeviceBindInput, limits: MemberDeviceLimits): BindMemberDeviceResult;
  approve(deviceId: string, by: MemberDeviceApprovalSource): MemberDevice | null;
  revoke(deviceId: string): MemberDevice | null;
  list(memberId: string): MemberDevice[];
}

type MemberDeviceRow = {
  device_id: string;
  member_id: string;
  pubkey_fpr: string;
  name: string;
  platform: string;
  app_version: string;
  status: MemberDeviceStatus;
  approved_by: MemberDeviceApprovalSource | null;
  created_at: string;
  last_seen: string;
  revoked_at: string | null;
};

function toMemberDevice(row: MemberDeviceRow): MemberDevice {
  return {
    deviceId: row.device_id,
    memberId: row.member_id,
    pubkeyFpr: row.pubkey_fpr,
    name: row.name,
    platform: row.platform,
    appVersion: row.app_version,
    status: row.status,
    approvedBy: row.approved_by,
    createdAt: row.created_at,
    lastSeen: row.last_seen,
    revokedAt: row.revoked_at,
  };
}

function runAtomic<T>(db: Database, body: () => T): T {
  if (db.inTransaction) return body();
  db.exec('BEGIN IMMEDIATE;');
  try {
    const result = body();
    db.exec('COMMIT;');
    return result;
  } catch (error) {
    db.exec('ROLLBACK;');
    throw error;
  }
}

export function ensureMemberDevicesSchema(db: Database): void {
  db.exec(`CREATE TABLE IF NOT EXISTS member_devices (
    device_id TEXT PRIMARY KEY,
    member_id TEXT NOT NULL,
    pubkey_fpr TEXT NOT NULL,
    name TEXT NOT NULL,
    platform TEXT NOT NULL,
    app_version TEXT NOT NULL,
    status TEXT NOT NULL CHECK (status IN ('approved', 'pending', 'revoked')),
    approved_by TEXT CHECK (approved_by IS NULL OR approved_by IN ('first', 'device', 'recovery')),
    created_at TEXT NOT NULL,
    last_seen TEXT NOT NULL,
    revoked_at TEXT
  );
  CREATE UNIQUE INDEX IF NOT EXISTS member_devices_member_pubkey_idx
    ON member_devices(member_id, pubkey_fpr);
  CREATE INDEX IF NOT EXISTS member_devices_member_status_idx
    ON member_devices(member_id, status);`);
}

export function createMemberDeviceStore(db: Database, now: () => number = Date.now): MemberDeviceStore {
  ensureMemberDevicesSchema(db);

  const byIdQuery = db.query('SELECT * FROM member_devices WHERE device_id = ?');
  const byMemberPubkeyQuery = db.query(
    'SELECT * FROM member_devices WHERE member_id = ? AND pubkey_fpr = ?',
  );
  const countActiveQuery = db.query(
    "SELECT COUNT(*) AS cnt FROM member_devices WHERE member_id = ? AND status IN ('approved', 'pending')",
  );
  const insertDeviceQuery = db.query(
    `INSERT INTO member_devices (
      device_id, member_id, pubkey_fpr, name, platform, app_version,
      status, approved_by, created_at, last_seen, revoked_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL)`,
  );
  const approveDeviceQuery = db.query(
    "UPDATE member_devices SET status = 'approved', approved_by = ?, last_seen = ? WHERE device_id = ? AND status = 'pending'",
  );
  const revokeDeviceQuery = db.query(
    "UPDATE member_devices SET status = 'revoked', revoked_at = ? WHERE device_id = ? AND status != 'revoked'",
  );
  const listByMemberQuery = db.query(
    'SELECT * FROM member_devices WHERE member_id = ? ORDER BY created_at ASC, rowid ASC',
  );

  return {
    bind(memberId: string, input: MemberDeviceBindInput, limits: MemberDeviceLimits): BindMemberDeviceResult {
      if (!memberId) throw new Error('memberId is required');
      if (!input.pubkeyFpr) throw new Error('pubkeyFpr is required');
      if (!Number.isInteger(limits.devicesMax) || limits.devicesMax < 0) {
        throw new RangeError('limits.devicesMax must be a non-negative integer');
      }

      return runAtomic(db, () => {
        const existing = byMemberPubkeyQuery.get(memberId, input.pubkeyFpr) as MemberDeviceRow | null;
        if (existing) {
          return { outcome: 'bound', device: toMemberDevice(existing), idempotent: true };
        }

        const activeRow = countActiveQuery.get(memberId) as { cnt: number } | null;
        const activeCount = activeRow?.cnt ?? 0;
        if (activeCount >= limits.devicesMax) {
          return { outcome: 'device-limit' };
        }

        // Revoked devices still establish that bootstrap already happened. A
        // replacement must not silently acquire first-device approval.
        const isFirst = (listByMemberQuery.all(memberId) as MemberDeviceRow[]).length === 0;
        const status: MemberDeviceStatus = isFirst ? 'approved' : 'pending';
        const approvedBy: MemberDeviceApprovalSource | null = isFirst ? 'first' : null;
        const deviceId = randomUUID();
        const ts = new Date(now()).toISOString();

        insertDeviceQuery.run(
          deviceId,
          memberId,
          input.pubkeyFpr,
          input.name,
          input.platform,
          input.appVersion,
          status,
          approvedBy,
          ts,
          ts,
        );

        const created = byIdQuery.get(deviceId) as MemberDeviceRow | null;
        if (!created) throw new Error('failed to read inserted member device');
        return { outcome: 'bound', device: toMemberDevice(created), idempotent: false };
      });
    },

    approve(deviceId: string, by: MemberDeviceApprovalSource): MemberDevice | null {
      if (by !== 'first' && by !== 'device' && by !== 'recovery') {
        throw new Error('invalid approval source');
      }
      return runAtomic(db, () => {
        const row = byIdQuery.get(deviceId) as MemberDeviceRow | null;
        if (!row || row.status === 'revoked') return null;
        if (row.status === 'approved') return toMemberDevice(row);

        const ts = new Date(now()).toISOString();
        approveDeviceQuery.run(by, ts, deviceId);
        const updated = byIdQuery.get(deviceId) as MemberDeviceRow | null;
        return updated ? toMemberDevice(updated) : null;
      });
    },

    revoke(deviceId: string): MemberDevice | null {
      return runAtomic(db, () => {
        const row = byIdQuery.get(deviceId) as MemberDeviceRow | null;
        if (!row) return null;
        if (row.status === 'revoked') return toMemberDevice(row);

        const ts = new Date(now()).toISOString();
        revokeDeviceQuery.run(ts, deviceId);
        const updated = byIdQuery.get(deviceId) as MemberDeviceRow | null;
        return updated ? toMemberDevice(updated) : null;
      });
    },

    list(memberId: string): MemberDevice[] {
      const rows = listByMemberQuery.all(memberId) as MemberDeviceRow[];
      return rows.map(toMemberDevice);
    },
  };
}
