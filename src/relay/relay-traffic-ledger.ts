import { closeSync } from 'node:fs';
import { join } from 'node:path';
import { getElanousConfigDir } from '../elanous-config-dir.js';
import { openPrivateDatabase } from './app-kill-switch.js';
import type { RelayTrafficStore, RelayTrafficUsage } from './relay-server.js';
import type { RelayUsageReceipt, RelayUsageReport, RelayUsageSnapshot } from './relay-usage-report-contract.js';

export interface RelayTrafficLedger extends RelayTrafficStore {
  monthUsage(memberId: string, year: number, month: number): RelayTrafficUsage;
  connectionUsage(memberId: string, connectionId: string, minute: number): RelayTrafficUsage;
  slowDayUsage(memberId: string, minute: number): number;
  slowDayLeaseRemaining(memberId: string, minute: number): number | undefined;
  setSlowDayReachable(reachable: boolean, memberId?: string): void;
  slowDayLocalOnly(memberId?: string): boolean;
  relayReportingId(): string | undefined;
  setUsageSynchronizer(sync: ((memberId: string, minute: number, slowDayLimit?: number, neededBytes?: number) => boolean) | undefined): void;
  prepareUsage(memberId: string, minute: number, slowDayLimit?: number, neededBytes?: number): boolean;
  recordUsageSnapshot(memberId: string, snapshot: RelayUsageSnapshot): void;
  claimNear(memberId: string, month: string): boolean;
  stageNear(memberId: string, month: string): boolean;
  markNearDelivered(memberId: string, month: string): boolean;
  pendingReports(limit: number): RelayUsageReport[];
  acknowledgeReport(sequence: number, receipt: RelayUsageReceipt): void;
  quarantineReport(sequence: number): void;
  reportedUsage(memberId: string, month: string): { totalBytes: number; pendingBytes: number };
  combinedMonthUsage(memberId: string, month: string): number;
  close(): void;
}

/** Private per-member byte totals. Values are wire bytes, not provider-billed egress. */
export function createRelayTrafficLedger(
  databasePath = join(getElanousConfigDir(), 'relay', 'traffic-usage.sqlite'),
  stateRoot = getElanousConfigDir(),
  reportingRelayId?: string,
  reportNow: () => number = Date.now,
): RelayTrafficLedger {
  if (reportingRelayId !== undefined && !/^[A-Za-z0-9_-]{1,128}$/.test(reportingRelayId)) {
    throw new Error('invalid relay reporting id');
  }
  const opened = openPrivateDatabase(databasePath, stateRoot);
  const { db } = opened;
  let slowDayReachable = true;
  let synchronizer: ((memberId: string, minute: number, slowDayLimit?: number, neededBytes?: number) => boolean) | undefined;
  const snapshots = new Map<string, RelayUsageSnapshot>();
  // A successful refresh of one member must not validate another member's stale snapshot.
  const staleMembers = new Set<string>();
  const reachableFor = (memberId: string) => slowDayReachable && !staleMembers.has(memberId);
  try {
    db.exec('PRAGMA busy_timeout = 3000');
    // Every relayed piece is counted here, on the thread that forwards it. Without the log a disk sync for each
    // piece sets the speed of all members. A power loss may drop the last moments of counting, a restart does not.
    db.exec('PRAGMA journal_mode = WAL');
    db.exec('PRAGMA synchronous = NORMAL');
    db.exec(`CREATE TABLE IF NOT EXISTS relay_usage_identity (
      singleton INTEGER PRIMARY KEY CHECK (singleton = 1),
      relay_id TEXT NOT NULL
    )`);
    if (reportingRelayId) {
      db.query('INSERT OR IGNORE INTO relay_usage_identity (singleton, relay_id) VALUES (1, ?)').run(reportingRelayId);
      const identity = db.query('SELECT relay_id FROM relay_usage_identity WHERE singleton = 1').get() as { relay_id: string };
      if (identity.relay_id !== reportingRelayId) throw new Error('relay reporting identity changed');
    }
    db.exec(`CREATE TABLE IF NOT EXISTS relay_usage_remote_total (
      member_id TEXT NOT NULL,
      month TEXT NOT NULL,
      bytes INTEGER NOT NULL CHECK (bytes >= 0),
      PRIMARY KEY (member_id, month)
    )`);
    db.exec(`CREATE TABLE IF NOT EXISTS relay_usage_remote_slow_day (
      member_id TEXT NOT NULL, day TEXT NOT NULL,
      bytes INTEGER NOT NULL CHECK (bytes >= 0), PRIMARY KEY (member_id, day)
    )`);
    db.exec(`CREATE TABLE IF NOT EXISTS relay_usage_outbox (
      sequence INTEGER PRIMARY KEY AUTOINCREMENT,
      relay_id TEXT NOT NULL,
      member_id TEXT NOT NULL,
      month TEXT NOT NULL,
      bytes INTEGER NOT NULL CHECK (bytes >= 0)
    )`);
    const columns = db.query('PRAGMA table_info(relay_usage_outbox)').all() as Array<{ name: string }>;
    // Existing rows may already have been sent; freeze their identity and bytes.
    if (!columns.some(column => column.name === 'state'))
      db.exec("ALTER TABLE relay_usage_outbox ADD COLUMN state TEXT NOT NULL DEFAULT 'sealed'");
    if (!columns.some(column => column.name === 'near_requested'))
      db.exec('ALTER TABLE relay_usage_outbox ADD COLUMN near_requested INTEGER NOT NULL DEFAULT 0');
    if (!columns.some(column => column.name === 'slow_day'))
      db.exec('ALTER TABLE relay_usage_outbox ADD COLUMN slow_day TEXT');
    if (!columns.some(column => column.name === 'slow_bytes'))
      db.exec('ALTER TABLE relay_usage_outbox ADD COLUMN slow_bytes INTEGER NOT NULL DEFAULT 0');
    db.exec(`CREATE TABLE IF NOT EXISTS relay_usage_send_clock (
      member_id TEXT PRIMARY KEY,
      sent_ms INTEGER NOT NULL
    )`);
    db.exec(`CREATE TABLE IF NOT EXISTS relay_traffic_slow_day (
      member_id TEXT NOT NULL,
      day INTEGER NOT NULL,
      bytes INTEGER NOT NULL DEFAULT 0 CHECK (bytes >= 0),
      PRIMARY KEY (member_id, day)
    )`);
    db.exec(`CREATE TABLE IF NOT EXISTS relay_traffic_near_notice (
      member_id TEXT NOT NULL,
      month TEXT NOT NULL,
      PRIMARY KEY (member_id, month)
    )`);
    const nearColumns = db.query('PRAGMA table_info(relay_traffic_near_notice)').all() as Array<{ name: string }>;
    // Existing near markers were sent directly before report coordination existed.
    if (!nearColumns.some(column => column.name === 'delivered'))
      db.exec('ALTER TABLE relay_traffic_near_notice ADD COLUMN delivered INTEGER NOT NULL DEFAULT 1');
    db.exec(`CREATE TABLE IF NOT EXISTS relay_traffic_minute (
      member_id TEXT NOT NULL,
      minute INTEGER NOT NULL,
      ingress_bytes INTEGER NOT NULL DEFAULT 0 CHECK (ingress_bytes >= 0),
      egress_bytes INTEGER NOT NULL DEFAULT 0 CHECK (egress_bytes >= 0),
      PRIMARY KEY (member_id, minute)
    )`);
    db.exec(`CREATE TABLE IF NOT EXISTS relay_traffic_text_minute (
      member_id TEXT NOT NULL,
      minute INTEGER NOT NULL,
      bytes INTEGER NOT NULL DEFAULT 0 CHECK (bytes >= 0),
      PRIMARY KEY (member_id, minute)
    )`);
    db.exec(`CREATE TABLE IF NOT EXISTS relay_traffic_connection_minute (
      member_id TEXT NOT NULL,
      connection_id TEXT NOT NULL,
      minute INTEGER NOT NULL,
      ingress_bytes INTEGER NOT NULL DEFAULT 0 CHECK (ingress_bytes >= 0),
      egress_bytes INTEGER NOT NULL DEFAULT 0 CHECK (egress_bytes >= 0),
      PRIMARY KEY (member_id, connection_id, minute)
    )`);
  } catch (error) {
    db.close(); closeSync(opened.descriptor); closeSync(opened.parentDescriptor); throw error;
  }
  const addReport = db.query("INSERT INTO relay_usage_outbox (relay_id, member_id, month, bytes, slow_day, slow_bytes, state) VALUES (?, ?, ?, ?, ?, ?, 'open')");
  const addOpenReport = db.query(`UPDATE relay_usage_outbox SET bytes = bytes + ?, slow_bytes = slow_bytes + ? WHERE sequence = (
    SELECT sequence FROM relay_usage_outbox WHERE relay_id = ? AND member_id = ? AND month = ? AND slow_day IS ? AND state = 'open' ORDER BY sequence LIMIT 1)`);
  const pendingReports = db.query(`SELECT o.relay_id AS relayId, o.member_id AS memberId, o.month, o.sequence, o.bytes, o.slow_day AS slowDay, o.slow_bytes AS slowBytes, o.near_requested AS nearRequested
    FROM relay_usage_outbox o LEFT JOIN relay_usage_send_clock c ON c.member_id = o.member_id
    WHERE o.state IN ('open', 'sealed') AND (c.sent_ms IS NULL OR c.sent_ms <= ?)
      AND NOT EXISTS (SELECT 1 FROM relay_usage_outbox prior WHERE prior.member_id = o.member_id
        AND prior.state IN ('open', 'sealed') AND prior.sequence < o.sequence)
    ORDER BY o.sequence LIMIT ?`);
  const sealReport = db.query("UPDATE relay_usage_outbox SET state = 'sealed' WHERE sequence = ?");
  const sendClock = db.query(`INSERT INTO relay_usage_send_clock (member_id, sent_ms) VALUES (?, ?)
    ON CONFLICT (member_id) DO UPDATE SET sent_ms = excluded.sent_ms`);
  const quarantineReport = db.query("UPDATE relay_usage_outbox SET state = 'quarantined' WHERE sequence = ? AND state = 'sealed'");
  const deleteReport = db.query('DELETE FROM relay_usage_outbox WHERE sequence = ?');
  const findReport = db.query('SELECT member_id AS memberId, month, bytes, slow_day AS slowDay, slow_bytes AS slowBytes FROM relay_usage_outbox WHERE sequence = ?');
  const readRemoteSlowDay = db.query('SELECT bytes FROM relay_usage_remote_slow_day WHERE member_id = ? AND day = ?');
  const saveRemoteSlowDay = db.query(`INSERT INTO relay_usage_remote_slow_day (member_id, day, bytes) VALUES (?, ?, ?)
    ON CONFLICT (member_id, day) DO UPDATE SET bytes = MAX(bytes, excluded.bytes)`);
  const readPendingSlowDay = db.query('SELECT COALESCE(SUM(slow_bytes), 0) AS bytes FROM relay_usage_outbox WHERE member_id = ? AND slow_day = ?');
  const readRemoteTotal = db.query('SELECT bytes FROM relay_usage_remote_total WHERE member_id = ? AND month = ?');
  const saveRemoteTotal = db.query(`INSERT INTO relay_usage_remote_total (member_id, month, bytes) VALUES (?, ?, ?)
    ON CONFLICT (member_id, month) DO UPDATE SET bytes = MAX(bytes, excluded.bytes)`);
  const readPendingTotal = db.query('SELECT COALESCE(SUM(bytes), 0) AS bytes FROM relay_usage_outbox WHERE member_id = ? AND month = ?');
  const monthOfMinute = (minute: number): string => new Date((minute + 9 * 60) * 60_000).toISOString().slice(0, 7);
  const readSlowDay = db.query('SELECT bytes FROM relay_traffic_slow_day WHERE member_id = ? AND day = ?');
  const claimNear = db.query('INSERT OR IGNORE INTO relay_traffic_near_notice (member_id, month, delivered) VALUES (?, ?, 1)');
  const claimNearPending = db.query('INSERT OR IGNORE INTO relay_traffic_near_notice (member_id, month, delivered) VALUES (?, ?, 0)');
  const markNearDelivered = db.query('UPDATE relay_traffic_near_notice SET delivered = 1 WHERE member_id = ? AND month = ? AND delivered = 0');
  const findNear = db.query('SELECT 1 FROM relay_traffic_near_notice WHERE member_id = ? AND month = ?');
  const stageNear = db.query(`UPDATE relay_usage_outbox SET near_requested = 1 WHERE sequence = (
    SELECT sequence FROM relay_usage_outbox WHERE member_id = ? AND month = ? AND state = 'open' ORDER BY sequence DESC LIMIT 1)`);
  const addSlowDay = db.query(`INSERT INTO relay_traffic_slow_day (member_id, day, bytes) VALUES (?, ?, ?)
    ON CONFLICT (member_id, day) DO UPDATE SET bytes = bytes + excluded.bytes`);
  // Korean days are UTC days shifted by nine hours; the input is an epoch minute.
  const koreanDay = (minute: number) => Math.floor((minute + 9 * 60) / (24 * 60));
  const read = db.query('SELECT ingress_bytes AS ingressBytes, egress_bytes AS egressBytes FROM relay_traffic_minute WHERE member_id = ? AND minute = ?');
  const recordIngress = db.query(`INSERT INTO relay_traffic_minute (member_id, minute, ingress_bytes, egress_bytes)
    VALUES (?, ?, ?, 0) ON CONFLICT (member_id, minute) DO UPDATE SET ingress_bytes = ingress_bytes + excluded.ingress_bytes`);
  const recordEgress = db.query(`INSERT INTO relay_traffic_minute (member_id, minute, ingress_bytes, egress_bytes)
    VALUES (?, ?, 0, ?) ON CONFLICT (member_id, minute) DO UPDATE SET egress_bytes = egress_bytes + excluded.egress_bytes`);
  const connection = db.query(`SELECT ingress_bytes AS ingressBytes, egress_bytes AS egressBytes
    FROM relay_traffic_connection_minute WHERE member_id = ? AND connection_id = ? AND minute = ?`);
  const recordConnectionIngress = db.query(`INSERT INTO relay_traffic_connection_minute
    (member_id, connection_id, minute, ingress_bytes, egress_bytes) VALUES (?, ?, ?, ?, 0)
    ON CONFLICT (member_id, connection_id, minute) DO UPDATE SET ingress_bytes = ingress_bytes + excluded.ingress_bytes`);
  const recordConnectionEgress = db.query(`INSERT INTO relay_traffic_connection_minute
    (member_id, connection_id, minute, ingress_bytes, egress_bytes) VALUES (?, ?, ?, 0, ?)
    ON CONFLICT (member_id, connection_id, minute) DO UPDATE SET egress_bytes = egress_bytes + excluded.egress_bytes`);
  const readText = db.query('SELECT bytes FROM relay_traffic_text_minute WHERE member_id = ? AND minute = ?');
  const addText = db.query(`INSERT INTO relay_traffic_text_minute (member_id, minute, bytes) VALUES (?, ?, ?)
    ON CONFLICT (member_id, minute) DO UPDATE SET bytes = bytes + excluded.bytes`);
  const month = db.query(`SELECT COALESCE(SUM(ingress_bytes), 0) AS ingressBytes,
    COALESCE(SUM(egress_bytes), 0) AS egressBytes FROM relay_traffic_minute
    WHERE member_id = ? AND minute >= ? AND minute < ?`);
  let closed = false;
  return {
    useNonblockingWrites() {
      if (closed) throw new Error('relay traffic ledger closed');
      db.exec('PRAGMA busy_timeout = 0');
    },
    read(memberId, minute) {
      if (closed) throw new Error('relay traffic ledger closed');
      const row = read.get(memberId, minute) as { ingressBytes: number; egressBytes: number } | null;
      return row ?? { ingressBytes: 0, egressBytes: 0 };
    },
    charge(event, memberLimit, connectionLimit, textLimit) {
      if (closed) throw new Error('relay traffic ledger closed');
      if ((connectionLimit !== undefined && (!Number.isSafeInteger(connectionLimit) || connectionLimit <= 0))
        || (memberLimit !== undefined && (!Number.isSafeInteger(memberLimit) || memberLimit <= 0))
        || (textLimit !== undefined && (!Number.isSafeInteger(textLimit) || textLimit <= 0 || event.trafficClass !== 'text'))
        || (event.trafficClass !== undefined && !['text', 'bulk'].includes(event.trafficClass))
        || !event.connectionId || event.connectionId.length > 128
        || !Number.isSafeInteger(event.bytes) || event.bytes < 0
        || (event.monthlySlow !== undefined && typeof event.monthlySlow !== 'boolean')
        || !Number.isSafeInteger(event.minute) || !['ingress', 'egress'].includes(event.direction)) {
        throw new Error('invalid relay traffic charge');
      }
      db.exec('BEGIN IMMEDIATE');
      try {
        const row = read.get(event.memberId, event.minute) as { ingressBytes: number; egressBytes: number } | null;
        const usage = row ?? { ingressBytes: 0, egressBytes: 0 };
        if (![usage.ingressBytes, usage.egressBytes].every(bytes => Number.isSafeInteger(bytes) && bytes >= 0)) {
          throw new Error('invalid relay traffic ledger total');
        }
        const connectionUsage = connection.get(event.memberId, event.connectionId, event.minute) as { ingressBytes: number; egressBytes: number } | null;
        if (connectionUsage && ![connectionUsage.ingressBytes, connectionUsage.egressBytes].every(bytes => Number.isSafeInteger(bytes) && bytes >= 0)) {
          throw new Error('invalid relay traffic connection total');
        }
        const text = textLimit === undefined ? undefined : readText.get(event.memberId, event.minute) as { bytes: number } | null;
        if (text && (!Number.isSafeInteger(text.bytes) || text.bytes < 0)) throw new Error('invalid relay traffic text total');
        if ((textLimit !== undefined && (text?.bytes ?? 0) + event.bytes > textLimit)
          || (connectionLimit !== undefined && (connectionUsage?.ingressBytes ?? 0) + (connectionUsage?.egressBytes ?? 0) + event.bytes > connectionLimit)
          || (memberLimit !== undefined && usage.ingressBytes + usage.egressBytes + event.bytes > memberLimit)) {
          db.exec('COMMIT');
          return { status: 'limited' as const, usage };
        }
        if (textLimit !== undefined) addText.run(event.memberId, event.minute, event.bytes);
        if (event.monthlySlow) addSlowDay.run(event.memberId, koreanDay(event.minute), event.bytes);
        if (reportingRelayId && event.bytes) {
          const monthKey = monthOfMinute(event.minute);
          const slowDay = event.monthlySlow ? new Date((event.minute + 9 * 60) * 60_000).toISOString().slice(0, 10) : null;
          const slowBytes = event.monthlySlow ? event.bytes : 0;
          if (addOpenReport.run(event.bytes, slowBytes, reportingRelayId, event.memberId, monthKey, slowDay).changes === 0)
            addReport.run(reportingRelayId, event.memberId, monthKey, event.bytes, slowDay, slowBytes);
        }
        if (event.direction === 'ingress') recordIngress.run(event.memberId, event.minute, event.bytes);
        else recordEgress.run(event.memberId, event.minute, event.bytes);
        if (event.direction === 'ingress') recordConnectionIngress.run(event.memberId, event.connectionId, event.minute, event.bytes);
        else recordConnectionEgress.run(event.memberId, event.connectionId, event.minute, event.bytes);
        db.exec('COMMIT');
        return { status: 'allowed' as const, usage: {
          ingressBytes: usage.ingressBytes + (event.direction === 'ingress' ? event.bytes : 0),
          egressBytes: usage.egressBytes + (event.direction === 'egress' ? event.bytes : 0),
        } };
      } catch (error) {
        try { db.exec('ROLLBACK'); } catch { /* BEGIN or COMMIT already ended the transaction */ }
        throw error;
      }
    },
    monthUsage(memberId, year, monthNumber) {
      if (closed) throw new Error('relay traffic ledger closed');
      // 출처: OP #59665 service-era billing contract excludes historical Seoul DST years.
      const earliestBillingYear = 2020;
      if (!Number.isInteger(year) || year < earliestBillingYear || !Number.isInteger(monthNumber) || monthNumber < 1 || monthNumber > 12) {
        throw new Error('invalid relay traffic month');
      }
      // OP52711: billing months begin at 00:00 Asia/Seoul (UTC+09:00), not UTC midnight.
      const kstOffsetMinutes = 9 * 60;
      const firstMinute = Date.UTC(year, monthNumber - 1, 1) / 60_000 - kstOffsetMinutes;
      const endMinute = Date.UTC(year, monthNumber, 1) / 60_000 - kstOffsetMinutes;
      const row = month.get(memberId, firstMinute, endMinute) as { ingressBytes: number; egressBytes: number };
      return { minute: firstMinute, ingressBytes: row.ingressBytes, egressBytes: row.egressBytes };
    },
    pendingReports(limit) {
      if (closed) throw new Error('relay traffic ledger closed');
      if (!Number.isSafeInteger(limit) || limit < 1 || limit > 1000) throw new Error('invalid report limit');
      const now = reportNow();
      if (!Number.isSafeInteger(now)) throw new Error('invalid report clock');
      db.exec('BEGIN IMMEDIATE');
      try {
        const rows = pendingReports.all(now - 60_000, limit) as Array<Omit<RelayUsageReport, 'nearRequested' | 'slowDay' | 'slowBytes'> & { nearRequested: number; slowDay: string | null; slowBytes: number }>;
        const reports: RelayUsageReport[] = rows.map(row => ({ relayId: row.relayId, memberId: row.memberId,
          month: row.month, sequence: row.sequence, bytes: row.bytes,
          ...(row.slowDay === null ? {} : { slowDay: row.slowDay, slowBytes: row.slowBytes }),
          ...(row.nearRequested === 1 ? { nearRequested: true } : {}) }));
        for (const report of reports) { sealReport.run(report.sequence); sendClock.run(report.memberId, now); }
        db.exec('COMMIT');
        return reports;
      } catch (error) {
        try { db.exec('ROLLBACK'); } catch { /* transaction already ended */ }
        throw error;
      }
    },
    quarantineReport(sequence) {
      if (closed) throw new Error('relay traffic ledger closed');
      if (!Number.isSafeInteger(sequence) || sequence < 1) throw new Error('invalid report sequence');
      quarantineReport.run(sequence);
    },
    acknowledgeReport(sequence, receipt) {
      if (closed) throw new Error('relay traffic ledger closed');
      if (!Number.isSafeInteger(sequence) || sequence < 1 || !receipt || !Number.isSafeInteger(receipt.totalBytes) || receipt.totalBytes < 0)
        throw new Error('invalid report receipt');
      db.exec('BEGIN IMMEDIATE');
      try {
        const report = findReport.get(sequence) as { memberId: string; month: string; bytes: number; slowDay: string | null; slowBytes: number } | null;
        if (!report || receipt.month !== report.month || receipt.totalBytes < report.bytes ||
            (report.slowDay !== null && (receipt.slowDay !== report.slowDay || !Number.isSafeInteger(receipt.slowTotalBytes) || receipt.slowTotalBytes! < report.slowBytes)))
          throw new Error('report receipt does not match');
        saveRemoteTotal.run(report.memberId, report.month, receipt.totalBytes);
        if (report.slowDay !== null) saveRemoteSlowDay.run(report.memberId, report.slowDay, receipt.slowTotalBytes!);
        deleteReport.run(sequence);
        db.exec('COMMIT');
      } catch (error) {
        try { db.exec('ROLLBACK'); } catch { /* transaction already ended */ }
        throw error;
      }
    },
    reportedUsage(memberId, month) {
      if (closed) throw new Error('relay traffic ledger closed');
      if (!/^20[2-9][0-9]-(0[1-9]|1[0-2])$/.test(month)) throw new Error('invalid relay traffic month');
      const remote = readRemoteTotal.get(memberId, month) as { bytes: number } | null;
      const pending = readPendingTotal.get(memberId, month) as { bytes: number };
      if (![remote?.bytes ?? 0, pending.bytes].every(value => Number.isSafeInteger(value) && value >= 0))
        throw new Error('invalid relay reported total');
      return { totalBytes: remote?.bytes ?? 0, pendingBytes: pending.bytes };
    },
    combinedMonthUsage(memberId, monthKey) {
      if (closed) throw new Error('relay traffic ledger closed');
      if (!/^20[2-9][0-9]-(0[1-9]|1[0-2])$/.test(monthKey)) throw new Error('invalid relay traffic month');
      const year = Number(monthKey.slice(0, 4));
      const monthNumber = Number(monthKey.slice(5, 7));
      const firstMinute = Date.UTC(year, monthNumber - 1, 1) / 60_000 - 9 * 60;
      const endMinute = Date.UTC(year, monthNumber, 1) / 60_000 - 9 * 60;
      const local = month.get(memberId, firstMinute, endMinute) as { ingressBytes: number; egressBytes: number };
      const remote = readRemoteTotal.get(memberId, monthKey) as { bytes: number } | null;
      const pending = readPendingTotal.get(memberId, monthKey) as { bytes: number };
      if (![local.ingressBytes, local.egressBytes, remote?.bytes ?? 0, pending.bytes]
        .every(value => Number.isSafeInteger(value) && value >= 0)) throw new Error('invalid relay combined total');
      const localBytes = local.ingressBytes + local.egressBytes;
      const snapshot = snapshots.get(memberId);
      const total = reachableFor(memberId) && snapshot?.month === monthKey
        ? Math.max(snapshot.totalBytes, localBytes + snapshot.totalBytes - snapshot.relayTotalBytes, (remote?.bytes ?? 0) + pending.bytes)
        : Math.max(localBytes, (remote?.bytes ?? 0) + pending.bytes);
      if (!Number.isSafeInteger(total) || total < 0) throw new Error('invalid relay combined total');
      return total;
    },
    setSlowDayReachable(reachable, memberId) {
      if (closed) throw new Error('relay traffic ledger closed');
      if (memberId !== undefined) {
        if (reachable) { staleMembers.delete(memberId); slowDayReachable = true; }
        else staleMembers.add(memberId);
      } else {
        slowDayReachable = reachable;
        if (!reachable) for (const id of snapshots.keys()) staleMembers.add(id);
      }
    },
    slowDayLocalOnly(memberId) { return !slowDayReachable || (memberId !== undefined && staleMembers.has(memberId)); },
    relayReportingId() { return reportingRelayId; },
    setUsageSynchronizer(sync) { synchronizer = sync; },
    prepareUsage(memberId, minute, slowDayLimit, neededBytes) { return synchronizer?.(memberId, minute, slowDayLimit, neededBytes) ?? true; },
    recordUsageSnapshot(memberId, snapshot) {
      if (closed) throw new Error('relay traffic ledger closed');
      const values = [snapshot.totalBytes, snapshot.slowTotalBytes, snapshot.relayTotalBytes, snapshot.relaySlowBytes];
      if (!values.every(value => Number.isSafeInteger(value) && value >= 0) || snapshot.relayTotalBytes > snapshot.totalBytes || snapshot.relaySlowBytes > snapshot.slowTotalBytes ||
          (snapshot.slowDayLeaseBytes !== undefined && (!Number.isSafeInteger(snapshot.slowDayLeaseBytes) || snapshot.slowDayLeaseBytes < 0)))
        throw new Error('invalid relay usage snapshot');
      snapshots.set(memberId, snapshot);
    },
    slowDayLeaseRemaining(memberId, minute) {
      if (closed) throw new Error('relay traffic ledger closed');
      if (!Number.isSafeInteger(minute)) throw new Error('invalid relay traffic day');
      if (!reachableFor(memberId) || synchronizer === undefined) return undefined;
      const day = new Date((minute + 9 * 60) * 60_000).toISOString().slice(0, 10);
      const snapshot = snapshots.get(memberId);
      if (!snapshot || snapshot.slowDay !== day || snapshot.slowDayLeaseBytes === undefined) return undefined;
      const row = readSlowDay.get(memberId, koreanDay(minute)) as { bytes: number } | null;
      const unreported = Math.max(0, (row?.bytes ?? 0) - snapshot.relaySlowBytes);
      return Math.max(0, snapshot.slowDayLeaseBytes - unreported);
    },
    slowDayUsage(memberId, minute) {
      if (closed) throw new Error('relay traffic ledger closed');
      if (!Number.isSafeInteger(minute)) throw new Error('invalid relay traffic day');
      const row = readSlowDay.get(memberId, koreanDay(minute)) as { bytes: number } | null;
      const day = new Date((minute + 9 * 60) * 60_000).toISOString().slice(0, 10);
      const remote = readRemoteSlowDay.get(memberId, day) as { bytes: number } | null;
      const pending = readPendingSlowDay.get(memberId, day) as { bytes: number };
      if (![row?.bytes ?? 0, remote?.bytes ?? 0, pending.bytes].every(value => Number.isSafeInteger(value) && value >= 0))
        throw new Error('invalid relay slow day total');
      const snapshot = snapshots.get(memberId);
      const total = !reachableFor(memberId) ? (row?.bytes ?? 0) : snapshot?.slowDay === day
        ? Math.max(snapshot.slowTotalBytes, (row?.bytes ?? 0) + snapshot.slowTotalBytes - snapshot.relaySlowBytes, (remote?.bytes ?? 0) + pending.bytes)
        : Math.max(row?.bytes ?? 0, (remote?.bytes ?? 0) + pending.bytes);
      if (!Number.isSafeInteger(total)) throw new Error('invalid relay slow day total');
      return total;
    },
    claimNear(memberId, monthKey) {
      if (closed) throw new Error('relay traffic ledger closed');
      if (!/^20[2-9][0-9]-(0[1-9]|1[0-2])$/.test(monthKey)) throw new Error('invalid relay traffic month');
      return claimNear.run(memberId, monthKey).changes === 1;
    },
    stageNear(memberId, monthKey) {
      if (closed) throw new Error('relay traffic ledger closed');
      if (!/^20[2-9][0-9]-(0[1-9]|1[0-2])$/.test(monthKey)) throw new Error('invalid relay traffic month');
      db.exec('BEGIN IMMEDIATE');
      try {
        if (findNear.get(memberId, monthKey)) { db.exec('COMMIT'); return false; }
        if (stageNear.run(memberId, monthKey).changes !== 1) { db.exec('COMMIT'); throw new Error('near report unavailable'); }
        claimNearPending.run(memberId, monthKey);
        db.exec('COMMIT');
        return true;
      } catch (error) {
        try { db.exec('ROLLBACK'); } catch { /* transaction already ended */ }
        throw error;
      }
    },
    markNearDelivered(memberId, monthKey) {
      if (closed) throw new Error('relay traffic ledger closed');
      if (!/^20[2-9][0-9]-(0[1-9]|1[0-2])$/.test(monthKey)) throw new Error('invalid relay traffic month');
      return markNearDelivered.run(memberId, monthKey).changes === 1;
    },
    connectionUsage(memberId, connectionId, minute) {
      if (closed) throw new Error('relay traffic ledger closed');
      const row = connection.get(memberId, connectionId, minute) as { ingressBytes: number; egressBytes: number } | null;
      return { minute, ingressBytes: row?.ingressBytes ?? 0, egressBytes: row?.egressBytes ?? 0 };
    },
    close() {
      if (closed) return;
      closed = true;
      db.close();
      closeSync(opened.descriptor);
      closeSync(opened.parentDescriptor);
    },
  };
}
