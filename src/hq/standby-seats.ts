// HQ-SEATS-ON-STANDBY (0.4.3 P0 · G3 from 12-01 HQ move rehearsal):
// Fixes two structural failover gaps on a promoted standby HQ:
//   1. Standby `els` ran in the empty Pod universe (no ELANOUS_STATE_DIR/ELANOUS_CONFIG_DIR), so
//      `federation up` tabs (eln OP & coordinators) read empty Pod ledgers instead of hqstate.
//   2. Standby lacked coordinator seat directories (`seats/{OP,BRD,MK,TC,UX,JUD}`).
// Provides:
//   - `syncStandbySeatDirectories`: symlink-safe mirror of coordinator seat directories + atomic manifest.
//   - `switchStandbyElsUniverse` / `restoreStandbyElsUniverse`: switches standby `els` env to hqstate on promote
//     and restores Pod universe on handback/rollback.
//   - `verifyStandbyOpCommandTurn`: end-to-end 1-turn OP command checklist proof (seats present, els points at
//     hqstate not Pod, real HQ cells & mail read, 1 command turn recorded in HQ ledger, Pod ledger untouched).
import { Database } from 'bun:sqlite';
import { createHash, randomUUID } from 'node:crypto';
import { copyFileSync, existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join, relative, resolve } from 'node:path';
import { parse as parseYaml } from 'yaml';
import { debug } from '../debug/log.js';
import { openMsgStore } from '../msg/msg-store.js';

export const defaultCoordinatorSeats = ['OP', 'BRD', 'MK', 'TC', 'UX', 'JUD'] as const;

const ignoredSeatEntries = new Set([
  '.git',
  '.elanous-test',
  'node_modules',
  '.DS_Store',
  'tmp',
  'logs',
  '.env',
  '.env.local',
]);

export interface StandbyElsUniverseEnv {
  readonly ELANOUS_STATE_DIR: string;
  readonly ELANOUS_STATE_DIR_SOURCE: 'explicit';
  readonly ELANOUS_CONFIG_DIR: string;
  readonly ELANOUS_HQ_UNIVERSE: 'hqstate' | 'pod';
}

export interface StandbyElsController {
  readUniverseEnv(host: string): StandbyElsUniverseEnv | null;
  applyUniverseEnv(host: string, env: StandbyElsUniverseEnv): { readonly ok: boolean; readonly detail: string };
}

export interface StandbySeatSyncManifest {
  readonly schema: 1;
  readonly sourceHost: string;
  readonly targetHost: string;
  readonly hqStateDir: string;
  readonly syncedAt: string;
  readonly seats: Readonly<Record<string, { readonly files: number; readonly sha256: string }>>;
}

export interface SyncStandbySeatsResult {
  readonly ok: boolean;
  readonly syncedSeats: readonly string[];
  readonly missingSeats: readonly string[];
  readonly manifestPath: string;
  readonly manifest?: StandbySeatSyncManifest;
  readonly error?: string;
}

export interface StandbyElsSwitchResult {
  readonly ok: boolean;
  readonly host: string;
  readonly universe: 'hqstate' | 'pod';
  readonly env: StandbyElsUniverseEnv;
  readonly detail: string;
}

export interface StandbyOpCommandTurnReceipt {
  readonly ok: boolean;
  readonly host: string;
  readonly hqStateDir: string;
  readonly podStateDir: string;
  readonly elsUniverse: 'hqstate' | 'pod' | 'unknown';
  readonly missingSeats: readonly string[];
  readonly hqCellsRead: number;
  readonly hqMailsBefore: number;
  readonly commandMailId: number | null;
  readonly podMailsAfter: number;
  readonly failures: readonly string[];
}

/** Build the exact environment variables that bind standby `els` tabs to the promoted HQ universe. */
export function buildStandbyElsUniverseEnv(
  stateDir: string,
  universe: 'hqstate' | 'pod',
): StandbyElsUniverseEnv {
  const cleanDir = resolve(stateDir);
  return {
    ELANOUS_STATE_DIR: cleanDir,
    ELANOUS_STATE_DIR_SOURCE: 'explicit',
    ELANOUS_CONFIG_DIR: cleanDir,
    ELANOUS_HQ_UNIVERSE: universe,
  };
}

/** Extract local coordinator seat names from `federation.yaml`, ensuring canonical HQ coordinators are included. */
export function extractStandbyCoordinatorSeats(
  federationYamlText?: string | null,
  requiredSeats: readonly string[] = defaultCoordinatorSeats,
): string[] {
  const seats = new Set<string>(requiredSeats.map((s) => s.trim().toUpperCase()).filter(Boolean));
  if (federationYamlText?.trim()) {
    try {
      const parsed = parseYaml(federationYamlText) as { seats?: Record<string, { role?: unknown; host?: unknown }> } | null;
      if (parsed && typeof parsed === 'object' && parsed.seats && typeof parsed.seats === 'object') {
        for (const [id, cfg] of Object.entries(parsed.seats)) {
          const role = typeof cfg?.role === 'string' ? cfg.role.toLowerCase() : '';
          if (role === 'coordinator' || role === 'op' || role === 'orchestrator' || requiredSeats.includes(id.toUpperCase())) {
            seats.add(id.toUpperCase());
          }
        }
      }
    } catch {
      // Fall back to required canonical seats when federation YAML is malformed.
    }
  }
  return [...seats].sort();
}

function hashDirectoryFiles(rootDir: string): { files: number; sha256: string } {
  const hasher = createHash('sha256');
  let files = 0;
  const walk = (dir: string) => {
    for (const name of readdirSync(dir).sort()) {
      const full = join(dir, name);
      const st = lstatSync(full);
      if (st.isSymbolicLink()) {
        throw new Error(`symlink refused in standby seat mirror: ${relative(rootDir, full)}`);
      }
      if (st.isDirectory()) {
        walk(full);
      } else if (st.isFile()) {
        files += 1;
        hasher.update(relative(rootDir, full));
        hasher.update('\0');
        hasher.update(readFileSync(full));
        hasher.update('\0');
      }
    }
  };
  walk(rootDir);
  return { files, sha256: hasher.digest('hex') };
}

function copySeatTreeSafe(sourceDir: string, targetDir: string): void {
  mkdirSync(targetDir, { recursive: true });
  for (const name of readdirSync(sourceDir).sort()) {
    if (ignoredSeatEntries.has(name)) continue;
    const src = join(sourceDir, name);
    const dst = join(targetDir, name);
    const st = lstatSync(src);
    if (st.isSymbolicLink()) {
      throw new Error(`symlink refused in source seat directory: ${src}`);
    }
    if (st.isDirectory()) {
      copySeatTreeSafe(src, dst);
    } else if (st.isFile()) {
      copyFileSync(src, dst);
    }
  }
}

/**
 * Mirror HQ coordinator seat directories (`seats/{OP,BRD,MK,TC,UX,JUD}`) to standby without symlinks or
 * volatile secrets/logs, writing an atomic `.standby-seats-sync.json` manifest.
 */
export function syncStandbySeatDirectories(options: {
  readonly sourceHost: string;
  readonly targetHost: string;
  readonly sourceSeatsRoot: string;
  readonly targetSeatsRoot: string;
  readonly hqStateDir: string;
  readonly seats?: readonly string[];
  readonly now?: () => Date;
}): SyncStandbySeatsResult {
  const seats = [...new Set((options.seats ?? defaultCoordinatorSeats).map((s) => s.trim().toUpperCase()).filter(Boolean))].sort();
  const manifestPath = join(options.targetSeatsRoot, '.standby-seats-sync.json');
  const missingSeats = seats.filter((seat) => !existsSync(join(options.sourceSeatsRoot, seat)));
  if (missingSeats.length > 0) {
    return {
      ok: false,
      syncedSeats: [],
      missingSeats,
      manifestPath,
      error: `source HQ seat directories missing: ${missingSeats.join(', ')}`,
    };
  }

  try {
    mkdirSync(options.targetSeatsRoot, { recursive: true });
    const seatMeta: Record<string, { files: number; sha256: string }> = {};
    for (const seat of seats) {
      const srcDir = join(options.sourceSeatsRoot, seat);
      const dstDir = join(options.targetSeatsRoot, seat);
      copySeatTreeSafe(srcDir, dstDir);
      seatMeta[seat] = hashDirectoryFiles(dstDir);
    }
    const manifest: StandbySeatSyncManifest = {
      schema: 1,
      sourceHost: options.sourceHost,
      targetHost: options.targetHost,
      hqStateDir: resolve(options.hqStateDir),
      syncedAt: (options.now ?? (() => new Date()))().toISOString(),
      seats: seatMeta,
    };
    const tmp = `${manifestPath}.${process.pid}.${randomUUID()}.tmp`;
    writeFileSync(tmp, `${JSON.stringify(manifest, null, 2)}\n`, 'utf8');
    renameSync(tmp, manifestPath);
    debug.log('hq.standby-seats', 'synced', { targetHost: options.targetHost, seats: seats.length, manifestPath });
    return { ok: true, syncedSeats: seats, missingSeats: [], manifestPath, manifest };
  } catch (error) {
    return {
      ok: false,
      syncedSeats: [],
      missingSeats: [],
      manifestPath,
      error: error instanceof Error ? error.message : String(error),
    };
  }
}

/** Switch standby `els` daemon to the promoted HQ universe (`hqstate`) and confirm readback. */
export function switchStandbyElsUniverse(options: {
  readonly host: string;
  readonly hqStateDir: string;
  readonly controller: StandbyElsController;
}): StandbyElsSwitchResult {
  const env = buildStandbyElsUniverseEnv(options.hqStateDir, 'hqstate');
  const applied = options.controller.applyUniverseEnv(options.host, env);
  if (!applied.ok) {
    return { ok: false, host: options.host, universe: 'hqstate', env, detail: applied.detail };
  }
  const verified = options.controller.readUniverseEnv(options.host);
  const matched = Boolean(
    verified
    && verified.ELANOUS_HQ_UNIVERSE === 'hqstate'
    && verified.ELANOUS_STATE_DIR_SOURCE === 'explicit'
    && resolve(verified.ELANOUS_STATE_DIR) === env.ELANOUS_STATE_DIR
    && resolve(verified.ELANOUS_CONFIG_DIR) === env.ELANOUS_CONFIG_DIR,
  );
  return {
    ok: matched,
    host: options.host,
    universe: 'hqstate',
    env,
    detail: matched ? `els universe switched to hqstate (${env.ELANOUS_STATE_DIR})` : `els readback mismatch after switch`,
  };
}

/** Restore standby `els` daemon back to its Pod universe on handback or rollback. */
export function restoreStandbyElsUniverse(options: {
  readonly host: string;
  readonly podStateDir: string;
  readonly controller: StandbyElsController;
}): StandbyElsSwitchResult {
  const env = buildStandbyElsUniverseEnv(options.podStateDir, 'pod');
  const applied = options.controller.applyUniverseEnv(options.host, env);
  if (!applied.ok) {
    return { ok: false, host: options.host, universe: 'pod', env, detail: applied.detail };
  }
  const verified = options.controller.readUniverseEnv(options.host);
  const matched = Boolean(
    verified
    && verified.ELANOUS_HQ_UNIVERSE === 'pod'
    && resolve(verified.ELANOUS_STATE_DIR) === env.ELANOUS_STATE_DIR,
  );
  return {
    ok: matched,
    host: options.host,
    universe: 'pod',
    env,
    detail: matched ? `els universe restored to pod (${env.ELANOUS_STATE_DIR})` : `els readback mismatch after restore`,
  };
}

function countSqliteRows(dbPath: string, table: string): number {
  if (!existsSync(dbPath)) return -1;
  const db = new Database(dbPath, { readonly: true });
  try {
    const row = db.query(`SELECT COUNT(*) AS n FROM ${table}`).get() as { n: number } | null;
    return typeof row?.n === 'number' ? row.n : -1;
  } catch {
    return -1;
  } finally {
    db.close();
  }
}

/**
 * End-to-end «eln OP(standby) 지휘 1턴» readiness checklist verification:
 *  1. Standby `els` env points at `hqStateDir` (`ELANOUS_HQ_UNIVERSE === 'hqstate'`), NOT `podStateDir`.
 *  2. All required coordinator seat directories (`OP`, `BRD`, `MK`, `TC`, `UX`, `JUD`) exist on standby.
 *  3. OP reads real HQ checklist cells (`release/features.sqlite`) and real HQ mail (`msg/messages.db`).
 *  4. OP executes 1 command turn (posts one directive/command mail to `commandTarget` in HQ `MsgStore`),
 *     confirming HQ ledger accepted the write while Pod `MsgStore` remained untouched.
 */
export function verifyStandbyOpCommandTurn(options: {
  readonly host: string;
  readonly hqStateDir: string;
  readonly podStateDir: string;
  readonly standbySeatsRoot: string;
  readonly controller: StandbyElsController;
  readonly requiredSeats?: readonly string[];
  readonly commandTarget?: string;
  readonly commandBody?: string;
}): StandbyOpCommandTurnReceipt {
  const failures: string[] = [];
  const expectedHq = resolve(options.hqStateDir);
  const expectedPod = resolve(options.podStateDir);
  const env = options.controller.readUniverseEnv(options.host);
  const elsUniverse: 'hqstate' | 'pod' | 'unknown' = !env
    ? 'unknown'
    : env.ELANOUS_HQ_UNIVERSE === 'hqstate' && resolve(env.ELANOUS_STATE_DIR) === expectedHq
      ? 'hqstate'
      : 'pod';

  if (elsUniverse !== 'hqstate') {
    failures.push(`els-universe-not-hqstate: observed=${elsUniverse} stateDir=${env?.ELANOUS_STATE_DIR ?? 'none'}`);
  }

  const required = (options.requiredSeats ?? defaultCoordinatorSeats).map((s) => s.toUpperCase());
  const missingSeats = required.filter((seat) => !existsSync(join(options.standbySeatsRoot, seat)));
  if (missingSeats.length > 0) {
    failures.push(`missing-standby-seats: ${missingSeats.join(',')}`);
  }

  const activeStateDir = env?.ELANOUS_STATE_DIR ? resolve(env.ELANOUS_STATE_DIR) : expectedPod;
  const cellsDbPath = join(activeStateDir, 'release', 'features.sqlite');
  const hqCellsRead = countSqliteRows(cellsDbPath, 'cells');
  if (hqCellsRead <= 0) {
    failures.push(`hq-cells-unreadable-or-empty: count=${hqCellsRead} path=${cellsDbPath}`);
  }

  const activeMsgPath = join(activeStateDir, 'msg', 'messages.db');
  let hqMailsBefore = 0;
  let commandMailId: number | null = null;
  if (existsSync(activeMsgPath)) {
    const store = openMsgStore(activeMsgPath);
    try {
      hqMailsBefore = store.latestId();
      if (hqMailsBefore <= 0) {
        failures.push(`hq-mail-empty: latestId=${hqMailsBefore}`);
      }
      if (failures.length === 0) {
        const posted = store.post(
          {
            from: 'OP',
            to: options.commandTarget ?? 'TC',
            kind: 'coord',
            needsAck: false,
            body: options.commandBody ?? `[standby-hq ${options.host}] 1턴 지휘 확인 — 본부 원장 칸 ${hqCellsRead}건·우편 #${hqMailsBefore} 판독 완료`,
            refs: ['hq-standby:op-turn-1', `host:${options.host}`],
          },
          { dedupe: false },
        );
        commandMailId = posted.id;
      }
    } finally {
      store.close();
    }
  } else {
    failures.push(`hq-mail-db-missing: ${activeMsgPath}`);
  }

  const podMsgPath = join(expectedPod, 'msg', 'messages.db');
  const podMailsAfter = existsSync(podMsgPath) ? countSqliteRows(podMsgPath, 'msg_messages') : 0;
  if (podMailsAfter > 0 && expectedPod !== expectedHq) {
    failures.push(`pod-ledger-polluted: count=${podMailsAfter}`);
  }

  const ok = failures.length === 0 && commandMailId !== null;
  debug.log('hq.standby-seats', 'verify-op-turn', {
    host: options.host,
    ok,
    elsUniverse,
    missingSeats: missingSeats.length,
    hqCellsRead,
    hqMailsBefore,
    commandMailId,
    podMailsAfter,
  });
  return {
    ok,
    host: options.host,
    hqStateDir: expectedHq,
    podStateDir: expectedPod,
    elsUniverse,
    missingSeats,
    hqCellsRead,
    hqMailsBefore,
    commandMailId,
    podMailsAfter,
    failures,
  };
}
