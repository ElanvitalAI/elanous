// MARKET-CORE-GOAL-TAB (0.4.9 P1):
// Durable SQLite store for Member Space Goal tab runs scoped by spaceId.

import { Database } from 'bun:sqlite';
import { mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { getElanousConfigDir } from '../elanous-config-dir.js';
import {
  buildMemberGoalTabView,
  executeGoalTabRun,
  planGoalTabRun,
  resolveGoalApproval,
  type GoalDeliverableKind,
  type GoalTabRun,
  type MemberGoalTabView,
} from './goal-tab.js';

export const DEFAULT_SPACE_ID = 'personal';

export function defaultGoalTabStorePath(): string {
  return join(getElanousConfigDir(), 'space-goals.db');
}

export function normalizeSpaceId(raw?: string | null): string {
  const cleaned = typeof raw === 'string' ? raw.trim() : '';
  return cleaned || DEFAULT_SPACE_ID;
}

export type GoalApprovalUpdateResult =
  | { readonly ok: true; readonly run: GoalTabRun; readonly view: MemberGoalTabView }
  | { readonly ok: false; readonly code: 'not-found' | 'not-awaiting-approval'; readonly error: string };

/** Durable per-space persistence for Member Space Goal tab TA runs, evidence cards, and approvals. */
export class GoalTabStore {
  private readonly db: Database;

  constructor(dbPath: string = defaultGoalTabStorePath()) {
    if (dbPath !== ':memory:') mkdirSync(dirname(dbPath), { recursive: true });
    this.db = new Database(dbPath);
    this.db.exec('PRAGMA journal_mode = WAL; PRAGMA busy_timeout = 3000;');
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS goal_tab_runs (
        space_id TEXT NOT NULL,
        run_id TEXT NOT NULL,
        seq INTEGER NOT NULL,
        payload TEXT NOT NULL,
        created_at TEXT NOT NULL,
        PRIMARY KEY (space_id, run_id)
      );
      CREATE INDEX IF NOT EXISTS idx_goal_tab_runs_space_seq
        ON goal_tab_runs (space_id, seq);
    `);
    // Migrate legacy single-column PK (run_id only) -> composite (space_id, run_id) if needed.
    const pkCols = (this.db.query('PRAGMA table_info(goal_tab_runs)').all() as Array<{ name: string; pk: number }>)
      .filter((col) => col.pk > 0);
    if (pkCols.length === 1 && pkCols[0]?.name === 'run_id') {
      this.db.exec(`
        ALTER TABLE goal_tab_runs RENAME TO goal_tab_runs_legacy;
        CREATE TABLE goal_tab_runs (
          space_id TEXT NOT NULL,
          run_id TEXT NOT NULL,
          seq INTEGER NOT NULL,
          payload TEXT NOT NULL,
          created_at TEXT NOT NULL,
          PRIMARY KEY (space_id, run_id)
        );
        INSERT INTO goal_tab_runs (space_id, run_id, seq, payload, created_at)
          SELECT space_id, run_id, seq, payload, created_at FROM goal_tab_runs_legacy;
        DROP TABLE goal_tab_runs_legacy;
        CREATE INDEX IF NOT EXISTS idx_goal_tab_runs_space_seq
          ON goal_tab_runs (space_id, seq);
      `);
    }
  }

  /** List all persisted goal runs for one space in creation sequence order. */
  listRuns(spaceId?: string | null): GoalTabRun[] {
    const sid = normalizeSpaceId(spaceId);
    const rows = this.db
      .query('SELECT payload FROM goal_tab_runs WHERE space_id = ? ORDER BY seq ASC')
      .all(sid) as Array<{ payload: string }>;
    return rows.map((row) => JSON.parse(row.payload) as GoalTabRun);
  }

  /** Build the normalized Member Space Goal tab view model for one space. */
  view(spaceId?: string | null): MemberGoalTabView {
    return buildMemberGoalTabView(this.listRuns(spaceId));
  }

  /** Plan, execute, and persist a new one-line goal run in one transaction. */
  startGoal(
    spaceId: string | null | undefined,
    input: {
      readonly goalLine: string;
      readonly deliverable?: GoalDeliverableKind;
      readonly pilot?: boolean;
      readonly requireApproval?: boolean;
    },
  ): { readonly run: GoalTabRun; readonly view: MemberGoalTabView } {
    const sid = normalizeSpaceId(spaceId);
    const createdAt = new Date().toISOString();
    let createdRun!: GoalTabRun;
    const tx = this.db.transaction(() => {
      const row = this.db
        .query('SELECT COALESCE(MAX(seq), 0) AS maxSeq FROM goal_tab_runs')
        .get() as { maxSeq: number } | null;
      const nextSeq = (row?.maxSeq ?? 0) + 1;
      const graph = planGoalTabRun({
        goalLine: input.goalLine,
        deliverable: input.deliverable,
        pilot: input.pilot,
        requireApproval: input.requireApproval,
        runSeq: nextSeq,
      });
      createdRun = executeGoalTabRun(graph);
      this.db
        .query('INSERT INTO goal_tab_runs (run_id, space_id, seq, payload, created_at) VALUES (?, ?, ?, ?, ?)')
        .run(createdRun.runId, sid, nextSeq, JSON.stringify(createdRun), createdAt);
    });
    tx();
    return { run: createdRun, view: this.view(sid) };
  }

  /** Approve or reject an awaiting Goal run scoped strictly to the owning space. */
  decideApproval(
    spaceId: string | null | undefined,
    runId: string,
    input: { readonly decision: 'approved' | 'rejected'; readonly by: string },
  ): GoalApprovalUpdateResult {
    const sid = normalizeSpaceId(spaceId);
    let result: GoalApprovalUpdateResult = { ok: false, code: 'not-found', error: `goal run ${runId} not found` };
    const tx = this.db.transaction(() => {
      const row = this.db
        .query('SELECT payload FROM goal_tab_runs WHERE run_id = ? AND space_id = ?')
        .get(runId, sid) as { payload: string } | null;
      if (!row) {
        result = { ok: false, code: 'not-found', error: `goal run ${runId} not found` };
        return;
      }
      const existing = JSON.parse(row.payload) as GoalTabRun;
      if (existing.status !== 'awaiting-approval' || !existing.approvalCard) {
        result = { ok: false, code: 'not-awaiting-approval', error: `run ${runId} is not awaiting approval` };
        return;
      }
      const updated = resolveGoalApproval(existing, input);
      this.db
        .query('UPDATE goal_tab_runs SET payload = ? WHERE run_id = ? AND space_id = ?')
        .run(JSON.stringify(updated), runId, sid);
      result = { ok: true, run: updated, view: this.view(sid) };
    });
    tx();
    return result;
  }

  close(): void {
    this.db.close();
  }
}
