// MARKET-CORE-MY-WORLD (0.4.9 P1):
// Durable per-owner ledger for the "My World" screen. Simulated-world snapshots
// (machines, agents, key metadata, costs, savings estimates) are the only source
// the screen reads. Savings amounts stay hidden until a validated proof is
// committed; a failed proof write leaves the ledger unchanged.

import { createHash } from 'node:crypto';
import { Database } from 'bun:sqlite';
import { mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { getElanousConfigDir } from '../elanous-config-dir.js';
import {
  buildMyWorldScreen,
  renderMyWorldScreen,
  type MyWorldAgentSummary,
  type MyWorldCostSummary,
  type MyWorldKeySlot,
  type MyWorldMachineSummary,
  type MyWorldScreenModel,
  type SavingsProofReceipt,
} from './my-world.js';

export interface MyWorldLedgerSnapshot {
  readonly machines: readonly MyWorldMachineSummary[];
  readonly agents: readonly MyWorldAgentSummary[];
  readonly keys: readonly MyWorldKeySlot[];
  readonly costs: MyWorldCostSummary;
  readonly estimatedCostSavedUsd: number;
  readonly estimatedHoursSaved: number;
}

export interface MyWorldProofCommit {
  readonly command: string;
  readonly measuredWindowDays: number;
  readonly sha256: string;
}

interface LedgerRow {
  readonly owner_id: string;
  readonly revision: number;
  readonly snapshot_json: string;
  readonly proof_json: string | null;
  readonly updated_at: string;
}

export type MyWorldScreenLoad =
  | {
      readonly ok: true;
      readonly loading: false;
      readonly error: null;
      readonly model: MyWorldScreenModel;
      readonly text: string;
      readonly revision: number;
    }
  | {
      readonly ok: false;
      readonly loading: false;
      readonly error: string;
      readonly model: null;
      readonly text: string;
      readonly revision: number;
    };

export interface MyWorldProofWriteResult {
  readonly ok: boolean;
  readonly disclosed: boolean;
  readonly revision: number;
  readonly error: string | null;
}

const SHA256_RE = /^[a-f0-9]{64}$/iu;

function ownerKey(ownerId: string): string {
  const cleaned = ownerId.trim();
  if (!cleaned) throw new Error('my-world ledger refused: owner id is empty');
  return cleaned;
}

/** Canonical proof digest over the owner's finalized snapshot and the receipt body. */
export function myWorldProofDigest(snapshot: MyWorldLedgerSnapshot, proof: {
  readonly command: string;
  readonly measuredWindowDays: number;
}): string {
  return createHash('sha256')
    .update(JSON.stringify({
      machines: snapshot.machines,
      agents: snapshot.agents,
      keys: snapshot.keys,
      costs: snapshot.costs,
      estimatedCostSavedUsd: snapshot.estimatedCostSavedUsd,
      estimatedHoursSaved: snapshot.estimatedHoursSaved,
      command: proof.command,
      measuredWindowDays: proof.measuredWindowDays,
    }))
    .digest('hex');
}

function isValidProof(snapshot: MyWorldLedgerSnapshot, proof: MyWorldProofCommit | null): proof is MyWorldProofCommit {
  if (!proof) return false;
  if (proof.command.trim().length === 0 || !(proof.measuredWindowDays > 0)) return false;
  if (!SHA256_RE.test(proof.sha256)) return false;
  return proof.sha256.toLowerCase() === myWorldProofDigest(snapshot, proof);
}

export function defaultMyWorldLedgerPath(): string {
  return join(getElanousConfigDir(), 'my-world-ledger.db');
}

/**
 * Per-owner My World ledger. Reads always terminate (ok screen or an error).
 * Proof commits are compare-and-swap on the finalized revision so a concurrent
 * writer cannot publish numbers that disagree with the row that landed.
 */
export class MyWorldLedger {
  private readonly db: Database;
  /** Test seam: the next read throws, then the flag clears. */
  failNextRead = false;
  /** Test seam: the next proof write throws before commit, then the flag clears. */
  failNextProofWrite = false;

  constructor(dbPath: string = defaultMyWorldLedgerPath()) {
    if (dbPath !== ':memory:') mkdirSync(dirname(dbPath), { recursive: true });
    this.db = new Database(dbPath, { create: true });
    this.db.exec('PRAGMA journal_mode = WAL; PRAGMA busy_timeout = 3000;');
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS my_world_ledger (
        owner_id TEXT PRIMARY KEY,
        revision INTEGER NOT NULL,
        snapshot_json TEXT NOT NULL,
        proof_json TEXT,
        updated_at TEXT NOT NULL
      );
    `);
  }

  /** Replace one owner's simulated-world snapshot. A new snapshot hides savings until a fresh proof lands. */
  writeSnapshot(ownerId: string, snapshot: MyWorldLedgerSnapshot, at: string = new Date().toISOString()): number {
    const owner = ownerKey(ownerId);
    const tx = this.db.transaction(() => {
      const prev = this.readRow(owner);
      const revision = (prev?.revision ?? 0) + 1;
      this.db
        .query(`
          INSERT INTO my_world_ledger (owner_id, revision, snapshot_json, proof_json, updated_at)
          VALUES (?, ?, ?, NULL, ?)
          ON CONFLICT(owner_id) DO UPDATE SET
            revision = excluded.revision,
            snapshot_json = excluded.snapshot_json,
            proof_json = NULL,
            updated_at = excluded.updated_at
        `)
        .run(owner, revision, JSON.stringify(snapshot), at);
      return revision;
    });
    return tx();
  }

  /**
   * Commit a proof against the current finalized revision.
   * Refused (ledger unchanged) when the caller is not the owner, the proof does not
   * match the snapshot, or the write itself fails.
   */
  commitProof(
    actorId: string,
    ownerId: string,
    proof: MyWorldProofCommit,
    expectedRevision?: number,
  ): MyWorldProofWriteResult {
    const actor = ownerKey(actorId);
    const owner = ownerKey(ownerId);
    if (actor !== owner) {
      const row = this.readRow(owner);
      return { ok: false, disclosed: false, revision: row?.revision ?? 0, error: 'my-world refused: actor cannot change another owner ledger' };
    }
    if (this.failNextProofWrite) {
      this.failNextProofWrite = false;
      const row = this.readRow(owner);
      return { ok: false, disclosed: false, revision: row?.revision ?? 0, error: 'my-world proof write failed' };
    }
    let result: MyWorldProofWriteResult = { ok: false, disclosed: false, revision: 0, error: 'my-world ledger missing' };
    const tx = this.db.transaction(() => {
      const row = this.readRow(owner);
      if (!row) {
        result = { ok: false, disclosed: false, revision: 0, error: 'my-world ledger missing' };
        return;
      }
      if (expectedRevision !== undefined && row.revision !== expectedRevision) {
        result = { ok: false, disclosed: false, revision: row.revision, error: 'my-world proof lost the race to a newer ledger revision' };
        return;
      }
      const snapshot = JSON.parse(row.snapshot_json) as MyWorldLedgerSnapshot;
      if (!isValidProof(snapshot, proof)) {
        result = { ok: false, disclosed: false, revision: row.revision, error: 'my-world refused: proof does not match the finalized ledger' };
        return;
      }
      const receipt: SavingsProofReceipt = {
        command: proof.command,
        measuredWindowDays: proof.measuredWindowDays,
        sha256: proof.sha256.toLowerCase(),
        verified: true,
      };
      const nextRevision = row.revision + 1;
      const changed = this.db
        .query(`
          UPDATE my_world_ledger
          SET proof_json = ?, revision = ?, updated_at = ?
          WHERE owner_id = ? AND revision = ?
        `)
        .run(JSON.stringify(receipt), nextRevision, new Date().toISOString(), owner, row.revision);
      if (Number(changed.changes) !== 1) {
        const latest = this.readRow(owner);
        result = {
          ok: false,
          disclosed: false,
          revision: latest?.revision ?? row.revision,
          error: 'my-world proof lost the race to a newer ledger revision',
        };
        return;
      }
      result = { ok: true, disclosed: true, revision: nextRevision, error: null };
    });
    tx();
    return result;
  }

  /** Load the screen for one owner. A simulated-world read failure ends loading with an error and no model. */
  loadScreen(actorId: string, ownerId: string): MyWorldScreenLoad {
    const actor = ownerKey(actorId);
    const owner = ownerKey(ownerId);
    if (actor !== owner) {
      return {
        ok: false,
        loading: false,
        error: 'my-world refused: another user cannot open this world',
        model: null,
        text: 'My World unavailable: access refused',
        revision: 0,
      };
    }
    if (this.failNextRead) {
      this.failNextRead = false;
      return {
        ok: false,
        loading: false,
        error: 'my-world simulated world read failed',
        model: null,
        text: 'My World unavailable: simulated world read failed',
        revision: 0,
      };
    }
    const row = this.readRow(owner);
    if (!row) {
      return {
        ok: false,
        loading: false,
        error: 'my-world ledger missing',
        model: null,
        text: 'My World unavailable: ledger missing',
        revision: 0,
      };
    }
    const snapshot = JSON.parse(row.snapshot_json) as MyWorldLedgerSnapshot;
    const storedProof = row.proof_json ? JSON.parse(row.proof_json) as SavingsProofReceipt : null;
    const candidate: MyWorldProofCommit | null = storedProof
      ? { command: storedProof.command, measuredWindowDays: storedProof.measuredWindowDays, sha256: storedProof.sha256 }
      : null;
    const proof = isValidProof(snapshot, candidate) ? storedProof : null;
    try {
      const model = buildMyWorldScreen({
        machines: snapshot.machines,
        agents: snapshot.agents,
        keys: snapshot.keys,
        costs: snapshot.costs,
        savings: {
          estimatedCostSavedUsd: snapshot.estimatedCostSavedUsd,
          estimatedHoursSaved: snapshot.estimatedHoursSaved,
          proof,
        },
      });
      return { ok: true, loading: false, error: null, model, text: renderMyWorldScreen(model), revision: row.revision };
    } catch (error) {
      const message = error instanceof Error ? error.message : 'my-world refused';
      return {
        ok: false,
        loading: false,
        error: message,
        model: null,
        text: 'My World unavailable: key material refused',
        revision: row.revision,
      };
    }
  }

  /** Re-open the same database file and rebuild disclosure from the finalized row. */
  reopen(): MyWorldLedger {
    const path = this.dbPath();
    this.close();
    return new MyWorldLedger(path);
  }

  close(): void {
    this.db.close();
  }

  private dbPath(): string {
    const row = this.db.query('PRAGMA database_list').get() as { file: string } | null;
    return row?.file && row.file.length > 0 ? row.file : ':memory:';
  }

  private readRow(ownerId: string): LedgerRow | null {
    return this.db
      .query('SELECT owner_id, revision, snapshot_json, proof_json, updated_at FROM my_world_ledger WHERE owner_id = ?')
      .get(ownerId) as LedgerRow | null;
  }
}
