import type { Database } from 'bun:sqlite';
import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { parse as parseYaml } from 'yaml';

export interface HumanOriginRetentionPolicy {
  readonly version: number;
  readonly rawSignalRetentionDays: number;
  readonly humanOriginRetentionDays: number;
  readonly archiveTable: 'human_origin_archive';
  readonly recallable: false;
  readonly archiveBeforeSignalPrune: boolean;
}

export interface HumanOriginArchiveRow {
  readonly id: string;
  readonly ts: string;
  readonly archived_at: string;
  readonly surface: string;
  readonly direction: string;
  readonly kind: string | null;
  readonly session_id: string | null;
  readonly thread_id: string | null;
  readonly text: string;
  readonly summary: string | null;
  readonly importance: number | null;
  readonly tags: string | null;
  readonly refs: string | null;
  readonly category: string | null;
  readonly domain: string | null;
}

const DEFAULT_POLICY_PATH = resolve(
  import.meta.dir,
  '../../graphs/policies/mem-human-origin-retention.yaml',
);

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function asPositiveInt(value: unknown, field: string): number {
  if (typeof value !== 'number' || !Number.isInteger(value) || value <= 0) {
    throw new Error(`mem-human-origin-retention policy invalid ${field}`);
  }
  return value;
}

export function parseHumanOriginRetentionPolicy(raw: unknown): HumanOriginRetentionPolicy {
  if (!isRecord(raw)) {
    throw new Error('mem-human-origin-retention policy must be an object');
  }
  const version = asPositiveInt(raw.version, 'version');
  const rawSignalRetentionDays = asPositiveInt(
    raw.raw_signal_retention_days,
    'raw_signal_retention_days',
  );
  const humanOriginRetentionDays = asPositiveInt(
    raw.human_origin_retention_days,
    'human_origin_retention_days',
  );
  if (humanOriginRetentionDays < rawSignalRetentionDays) {
    throw new Error(
      'mem-human-origin-retention policy human_origin_retention_days must be >= raw_signal_retention_days',
    );
  }
  if (raw.archive_table !== 'human_origin_archive') {
    throw new Error(
      'mem-human-origin-retention policy archive_table must be human_origin_archive',
    );
  }
  if (raw.recallable !== false) {
    throw new Error(
      'mem-human-origin-retention policy recallable must be false (non-recall archive store invariant)',
    );
  }
  if (typeof raw.archive_before_signal_prune !== 'boolean') {
    throw new Error(
      'mem-human-origin-retention policy archive_before_signal_prune must be boolean',
    );
  }

  return Object.freeze({
    version,
    rawSignalRetentionDays,
    humanOriginRetentionDays,
    archiveTable: 'human_origin_archive',
    recallable: false,
    archiveBeforeSignalPrune: raw.archive_before_signal_prune,
  });
}

let cachedPolicy: HumanOriginRetentionPolicy | undefined;

export function loadHumanOriginRetentionPolicy(
  policyPath: string = DEFAULT_POLICY_PATH,
): HumanOriginRetentionPolicy {
  if (policyPath === DEFAULT_POLICY_PATH && cachedPolicy) {
    return cachedPolicy;
  }
  const parsed = parseHumanOriginRetentionPolicy(
    parseYaml(readFileSync(policyPath, 'utf8')),
  );
  if (policyPath === DEFAULT_POLICY_PATH) {
    cachedPolicy = parsed;
  }
  return parsed;
}

export function resolveHumanOriginRetentionPolicyPath(repoRoot: string): string {
  return join(repoRoot, 'graphs/policies/mem-human-origin-retention.yaml');
}

/** Ensure the dedicated non-recall human-origin archive table exists (never indexed by events_fts). */
export function ensureHumanOriginArchiveTable(db: Database): void {
  db.run(`CREATE TABLE IF NOT EXISTS human_origin_archive(
    id TEXT PRIMARY KEY,
    ts TEXT NOT NULL,
    archived_at TEXT NOT NULL,
    surface TEXT NOT NULL,
    direction TEXT NOT NULL,
    kind TEXT,
    session_id TEXT,
    thread_id TEXT,
    text TEXT NOT NULL,
    summary TEXT,
    importance INT,
    tags TEXT,
    refs TEXT,
    category TEXT,
    domain TEXT
  )`);
  db.run(`CREATE INDEX IF NOT EXISTS idx_human_origin_archive_ts ON human_origin_archive(ts)`);
}

/** Inspect archived human-origin utterances (audit / retention verification; never used for recall). */
export function listHumanOriginArchive(
  db: Database,
  opts: { readonly limit?: number } = {},
): HumanOriginArchiveRow[] {
  if (!db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='human_origin_archive'").get()) {
    return [];
  }
  if (opts.limit !== undefined && Number.isInteger(opts.limit) && opts.limit > 0) {
    return db.prepare(
      `SELECT id, ts, archived_at, surface, direction, kind, session_id, thread_id, text, summary, importance, tags, refs, category, domain
       FROM human_origin_archive ORDER BY ts DESC LIMIT ?`,
    ).all(opts.limit) as HumanOriginArchiveRow[];
  }
  return db.prepare(
    `SELECT id, ts, archived_at, surface, direction, kind, session_id, thread_id, text, summary, importance, tags, refs, category, domain
     FROM human_origin_archive ORDER BY ts DESC`,
  ).all() as HumanOriginArchiveRow[];
}
