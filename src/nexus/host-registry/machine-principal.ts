import { createHash, randomBytes } from 'node:crypto';
import { mkdirSync, readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { Database } from 'bun:sqlite';
import { parse as parseYaml } from 'yaml';

export type MachineFleetTier = 'core' | 'external' | 'ephemeral';
export type MachinePrincipalStatus = 'active' | 'revoked';

export interface MachinePrincipalPolicy {
  schema: number;
  principalIdPrefix: string;
  tokenPrefix: string;
  tokenRandomBytes: number;
  idRandomBytes: number;
  maxHostNameLength: number;
  requireHostMatchOnVerify: boolean;
  allowImmutableIdRename: boolean;
  allowedFleetTiers: MachineFleetTier[];
}

export interface MachinePrincipalRecord {
  machineId: string;
  hostName: string;
  fleetTier: MachineFleetTier;
  currentGeneration: number;
  status: MachinePrincipalStatus;
  registeredAtMs: number;
  updatedAtMs: number;
}

export interface IssuedMachineCredential {
  principal: MachinePrincipalRecord;
  token: string;
  boundHost: string;
  generation: number;
  tokenFingerprint: string;
}

export type MachineTokenVerifyFailureReason =
  | 'malformed_token'
  | 'unknown_token'
  | 'token_revoked'
  | 'machine_revoked'
  | 'stale_generation'
  | 'host_mismatch'
  | 'machine_id_mismatch';

export type MachineTokenVerifyResult =
  | {
      ok: true;
      principal: MachinePrincipalRecord;
      boundHost: string;
      generation: number;
      tokenFingerprint: string;
    }
  | {
      ok: false;
      reason: MachineTokenVerifyFailureReason;
    };

export interface MachinePrincipalStore {
  registerMachine(input: {
    hostName: string;
    fleetTier?: MachineFleetTier;
  }): IssuedMachineCredential;
  rotateMachineToken(machineId: string): IssuedMachineCredential;
  revokeMachine(machineId: string): boolean;
  verifyMachineToken(
    rawToken: string,
    options?: { claimedHost?: string; claimedMachineId?: string },
  ): MachineTokenVerifyResult;
  assertRemoteTabOwner(input: {
    rawToken: string;
    claimedMachineId: string;
    claimedHost: string;
  }): {
    machineId: string;
    hostName: string;
    generation: number;
    fleetTier: MachineFleetTier;
  };
  getPrincipal(machineIdOrHost: string): MachinePrincipalRecord | null;
  listPrincipals(): MachinePrincipalRecord[];
  close(): void;
}

const DEFAULT_POLICY_PATH = resolve(
  import.meta.dir,
  '../../../graphs/policies/nexus-machine-registration-principal.yaml',
);

const HOST_NAME_RE = /^[a-z0-9][a-z0-9._-]*$/;

export function loadMachinePrincipalPolicy(
  policyPath = DEFAULT_POLICY_PATH,
): MachinePrincipalPolicy {
  const raw = readFileSync(policyPath, 'utf8');
  const parsed = parseYaml(raw) as Partial<MachinePrincipalPolicy> | null;
  if (!parsed || typeof parsed !== 'object') {
    throw new Error(`Invalid nexus-machine-registration-principal policy at ${policyPath}`);
  }
  if (
    typeof parsed.schema !== 'number' ||
    typeof parsed.principalIdPrefix !== 'string' ||
    !parsed.principalIdPrefix ||
    typeof parsed.tokenPrefix !== 'string' ||
    !parsed.tokenPrefix ||
    typeof parsed.tokenRandomBytes !== 'number' ||
    typeof parsed.idRandomBytes !== 'number' ||
    typeof parsed.maxHostNameLength !== 'number' ||
    typeof parsed.requireHostMatchOnVerify !== 'boolean' ||
    typeof parsed.allowImmutableIdRename !== 'boolean' ||
    !Array.isArray(parsed.allowedFleetTiers)
  ) {
    throw new Error(`Malformed nexus-machine-registration-principal policy at ${policyPath}`);
  }
  return {
    schema: parsed.schema,
    principalIdPrefix: parsed.principalIdPrefix,
    tokenPrefix: parsed.tokenPrefix,
    tokenRandomBytes: parsed.tokenRandomBytes,
    idRandomBytes: parsed.idRandomBytes,
    maxHostNameLength: parsed.maxHostNameLength,
    requireHostMatchOnVerify: parsed.requireHostMatchOnVerify,
    allowImmutableIdRename: parsed.allowImmutableIdRename,
    allowedFleetTiers: parsed.allowedFleetTiers as MachineFleetTier[],
  };
}

function sha256Hex(value: string): string {
  return createHash('sha256').update(value).digest('hex');
}

function normalizeHostName(raw: string, maxLength: number): string {
  const normalized = raw.trim().toLowerCase();
  if (!normalized || normalized.length > maxLength || !HOST_NAME_RE.test(normalized)) {
    throw new Error(`Invalid machine hostName "${raw}"`);
  }
  return normalized;
}

function toPrincipalRecord(row: Record<string, unknown>): MachinePrincipalRecord {
  return {
    machineId: String(row.machine_id),
    hostName: String(row.host_name),
    fleetTier: String(row.fleet_tier) as MachineFleetTier,
    currentGeneration: Number(row.current_generation),
    status: String(row.status) as MachinePrincipalStatus,
    registeredAtMs: Number(row.registered_at_ms),
    updatedAtMs: Number(row.updated_at_ms),
  };
}

export function createMachinePrincipalStore(options: {
  path: string;
  policy?: MachinePrincipalPolicy;
  nowMs?: () => number;
}): MachinePrincipalStore {
  const policy = options.policy ?? loadMachinePrincipalPolicy();
  const nowMs = options.nowMs ?? (() => Date.now());
  if (options.path !== ':memory:') {
    mkdirSync(dirname(options.path), { recursive: true });
  }
  const db = new Database(options.path, { create: true });
  let closed = false;

  const assertOpen = (): void => {
    if (closed) throw new Error('MachinePrincipalStore is closed');
  };

  db.exec(`
    PRAGMA journal_mode = WAL;
    PRAGMA foreign_keys = ON;
    CREATE TABLE IF NOT EXISTS machine_principals (
      machine_id TEXT PRIMARY KEY,
      host_name TEXT NOT NULL UNIQUE COLLATE NOCASE,
      fleet_tier TEXT NOT NULL CHECK(fleet_tier IN ('core', 'external', 'ephemeral')),
      current_generation INTEGER NOT NULL CHECK(current_generation >= 1),
      status TEXT NOT NULL DEFAULT 'active' CHECK(status IN ('active', 'revoked')),
      registered_at_ms INTEGER NOT NULL,
      updated_at_ms INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS machine_principal_tokens (
      token_hash TEXT PRIMARY KEY,
      machine_id TEXT NOT NULL REFERENCES machine_principals(machine_id),
      bound_host TEXT NOT NULL COLLATE NOCASE,
      generation INTEGER NOT NULL CHECK(generation >= 1),
      issued_at_ms INTEGER NOT NULL,
      revoked_at_ms INTEGER
    );
    CREATE INDEX IF NOT EXISTS machine_principal_tokens_machine
      ON machine_principal_tokens(machine_id, generation, revoked_at_ms);
  `);

  const mintBoundToken = (
    machineId: string,
    boundHost: string,
    generation: number,
    atMs: number,
  ): { token: string; tokenFingerprint: string } => {
    const secret = randomBytes(policy.tokenRandomBytes).toString('hex');
    const token = `${policy.tokenPrefix}${machineId}.g${generation}.${secret}`;
    const tokenHash = sha256Hex(token);
    db.query(`
      INSERT INTO machine_principal_tokens (token_hash, machine_id, bound_host, generation, issued_at_ms, revoked_at_ms)
      VALUES (?, ?, ?, ?, ?, NULL)
    `).run(tokenHash, machineId, boundHost, generation, atMs);
    return { token, tokenFingerprint: tokenHash.slice(0, 16) };
  };

  const getPrincipal = (machineIdOrHost: string): MachinePrincipalRecord | null => {
    assertOpen();
    const key = machineIdOrHost.trim();
    if (!key) return null;
    const row = db
      .query(
        'SELECT * FROM machine_principals WHERE machine_id = ? OR host_name = ? COLLATE NOCASE',
      )
      .get(key, key) as Record<string, unknown> | null;
    return row ? toPrincipalRecord(row) : null;
  };

  const verifyMachineToken = (
    rawToken: string,
    verifyOpts?: { claimedHost?: string; claimedMachineId?: string },
  ): MachineTokenVerifyResult => {
    assertOpen();
    const trimmed = rawToken.trim();
    if (!trimmed.startsWith(policy.tokenPrefix)) {
      return { ok: false, reason: 'malformed_token' };
    }
    const tokenHash = sha256Hex(trimmed);
    const row = db
      .query(`
        SELECT t.token_hash, t.machine_id, t.bound_host, t.generation, t.revoked_at_ms,
               p.host_name, p.fleet_tier, p.current_generation, p.status,
               p.registered_at_ms, p.updated_at_ms
        FROM machine_principal_tokens t
        JOIN machine_principals p ON p.machine_id = t.machine_id
        WHERE t.token_hash = ?
      `)
      .get(tokenHash) as Record<string, unknown> | null;

    if (!row) return { ok: false, reason: 'unknown_token' };
    if (String(row.status) !== 'active') return { ok: false, reason: 'machine_revoked' };
    if (row.revoked_at_ms !== null) return { ok: false, reason: 'token_revoked' };

    const tokenGen = Number(row.generation);
    const currentGen = Number(row.current_generation);
    if (tokenGen !== currentGen) {
      return { ok: false, reason: 'stale_generation' };
    }

    const boundHost = String(row.bound_host).toLowerCase();
    const hostName = String(row.host_name).toLowerCase();
    if (boundHost !== hostName) {
      return { ok: false, reason: 'host_mismatch' };
    }

    if (verifyOpts?.claimedMachineId) {
      if (verifyOpts.claimedMachineId.trim() !== String(row.machine_id)) {
        return { ok: false, reason: 'machine_id_mismatch' };
      }
    }

    if (policy.requireHostMatchOnVerify && verifyOpts?.claimedHost) {
      if (verifyOpts.claimedHost.trim().toLowerCase() !== boundHost) {
        return { ok: false, reason: 'host_mismatch' };
      }
    }

    return {
      ok: true,
      principal: toPrincipalRecord(row),
      boundHost,
      generation: tokenGen,
      tokenFingerprint: tokenHash.slice(0, 16),
    };
  };

  return {
    registerMachine(input): IssuedMachineCredential {
      assertOpen();
      const hostName = normalizeHostName(input.hostName, policy.maxHostNameLength);
      const fleetTier = input.fleetTier ?? 'external';
      if (!policy.allowedFleetTiers.includes(fleetTier)) {
        throw new Error(`Invalid fleetTier "${String(fleetTier)}"`);
      }

      const atMs = nowMs();
      const machineId = `${policy.principalIdPrefix}${randomBytes(policy.idRandomBytes).toString('hex')}`;
      const generation = 1;

      db.exec('BEGIN IMMEDIATE');
      try {
        const existing = db
          .query('SELECT machine_id FROM machine_principals WHERE host_name = ? COLLATE NOCASE')
          .get(hostName) as { machine_id: string } | null;
        if (existing) {
          throw new Error(`Machine host "${hostName}" is already registered as ${existing.machine_id}`);
        }
        db.query(`
          INSERT INTO machine_principals (
            machine_id, host_name, fleet_tier, current_generation, status, registered_at_ms, updated_at_ms
          ) VALUES (?, ?, ?, ?, 'active', ?, ?)
        `).run(machineId, hostName, fleetTier, generation, atMs, atMs);

        const { token, tokenFingerprint } = mintBoundToken(machineId, hostName, generation, atMs);
        const saved = db
          .query('SELECT * FROM machine_principals WHERE machine_id = ?')
          .get(machineId) as Record<string, unknown>;
        db.exec('COMMIT');
        return {
          principal: toPrincipalRecord(saved),
          token,
          boundHost: hostName,
          generation,
          tokenFingerprint,
        };
      } catch (err) {
        db.exec('ROLLBACK');
        throw err;
      }
    },

    rotateMachineToken(machineId): IssuedMachineCredential {
      assertOpen();
      const key = machineId.trim();
      const atMs = nowMs();
      db.exec('BEGIN IMMEDIATE');
      try {
        const row = db
          .query('SELECT * FROM machine_principals WHERE machine_id = ?')
          .get(key) as Record<string, unknown> | null;
        if (!row) throw new Error(`Unknown machine principal "${machineId}"`);
        if (String(row.status) !== 'active') {
          throw new Error(`Cannot rotate token for revoked machine "${machineId}"`);
        }
        const nextGeneration = Number(row.current_generation) + 1;
        const hostName = String(row.host_name);
        db.query(`
          UPDATE machine_principal_tokens
          SET revoked_at_ms = ?
          WHERE machine_id = ? AND revoked_at_ms IS NULL
        `).run(atMs, key);
        db.query(`
          UPDATE machine_principals
          SET current_generation = ?, updated_at_ms = ?
          WHERE machine_id = ?
        `).run(nextGeneration, atMs, key);

        const { token, tokenFingerprint } = mintBoundToken(key, hostName, nextGeneration, atMs);
        const updated = db
          .query('SELECT * FROM machine_principals WHERE machine_id = ?')
          .get(key) as Record<string, unknown>;
        db.exec('COMMIT');
        return {
          principal: toPrincipalRecord(updated),
          token,
          boundHost: hostName,
          generation: nextGeneration,
          tokenFingerprint,
        };
      } catch (err) {
        db.exec('ROLLBACK');
        throw err;
      }
    },

    revokeMachine(machineId): boolean {
      assertOpen();
      const key = machineId.trim();
      const atMs = nowMs();
      db.exec('BEGIN IMMEDIATE');
      try {
        const res = db
          .query(`
            UPDATE machine_principals
            SET status = 'revoked', updated_at_ms = ?
            WHERE machine_id = ? AND status = 'active'
          `)
          .run(atMs, key);
        if (Number(res.changes) === 0) {
          db.exec('COMMIT');
          return false;
        }
        db.query(`
          UPDATE machine_principal_tokens
          SET revoked_at_ms = ?
          WHERE machine_id = ? AND revoked_at_ms IS NULL
        `).run(atMs, key);
        db.exec('COMMIT');
        return true;
      } catch (err) {
        db.exec('ROLLBACK');
        throw err;
      }
    },

    verifyMachineToken,

    assertRemoteTabOwner(input) {
      const verdict = verifyMachineToken(input.rawToken, {
        claimedMachineId: input.claimedMachineId,
        claimedHost: input.claimedHost,
      });
      if (!verdict.ok) {
        throw new Error(`Remote tab owner proof rejected: ${verdict.reason}`);
      }
      return {
        machineId: verdict.principal.machineId,
        hostName: verdict.principal.hostName,
        generation: verdict.generation,
        fleetTier: verdict.principal.fleetTier,
      };
    },

    getPrincipal,

    listPrincipals(): MachinePrincipalRecord[] {
      assertOpen();
      const rows = db
        .query('SELECT * FROM machine_principals ORDER BY registered_at_ms ASC, machine_id ASC')
        .all() as Record<string, unknown>[];
      return rows.map(toPrincipalRecord);
    },

    close(): void {
      if (!closed) {
        closed = true;
        db.close();
      }
    },
  };
}
