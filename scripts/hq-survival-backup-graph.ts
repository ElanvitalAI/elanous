import { existsSync, readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { parse } from 'yaml';
import { parseHqDeclaration, standbyOf } from '../src/hq/declaration.js';
import { parseHqStandbyPolicy } from '../src/hq/standby-policy.js';

export interface BackupGraphEntry {
  host: string;
  path: string;
  tags: readonly string[];
}

export interface BackupTarget {
  host: string;
  path: string;
}

export interface ResolvedBackupPlan {
  peer: string;
  t1Sqlite: string[];
  t1Paths: string[];
  t2Sqlite: string[];
  t2Paths: string[];
  pruneSegments: string[];
  /** Seconds without a successful t2 before exactly one incident is opened. Absent when the graph does not set it. */
  t2SuccessLimitSec: number | null;
  /** The large copy is left out while the load per core is over `ratio` and the last good one is younger than `whileFreshSec`. */
  t2YieldsToLoad: { ratio: number; whileFreshSec: number } | null;
  /** Work folders below the HQ root whose assistant notes travel with t2. */
  assistantNotesOf: string[];
  targets: BackupTarget[];
}

const DEFAULT_PRUNE_SEGMENTS = ['critpath-prepared'] as const;

function hasPrunedSegment(pathValue: string, pruneSegments: readonly string[]): boolean {
  const segments = pathValue.split('/');
  return pruneSegments.some((seg) => segments.includes(seg));
}

function normalizeGraphEntries(raw: unknown): BackupGraphEntry[] {
  const list = Array.isArray(raw)
    ? raw
    : raw && typeof raw === 'object' && Array.isArray((raw as { entries?: unknown }).entries)
      ? (raw as { entries: unknown[] }).entries
      : null;
  if (!list) {
    throw new Error('Backup graph must be an array or an object with an entries list');
  }
  return list.map((item, idx) => {
    if (!item || typeof item !== 'object') {
      throw new Error(`Backup graph entry[${idx}] must be an object`);
    }
    const record = item as Record<string, unknown>;
    if (typeof record.host !== 'string' || !record.host.trim()) {
      throw new Error(`Backup graph entry[${idx}] missing non-empty host`);
    }
    if (typeof record.path !== 'string' || !record.path.trim()) {
      throw new Error(`Backup graph entry[${idx}] missing non-empty path`);
    }
    if (!Array.isArray(record.tags) || record.tags.some((t) => typeof t !== 'string')) {
      throw new Error(`Backup graph entry[${idx}] tags must be a string array`);
    }
    return {
      host: record.host.trim(),
      path: record.path.trim(),
      tags: record.tags.map((t) => t.trim()),
    };
  });
}

function readOptionalText(filePath: string): string | null {
  try {
    return existsSync(filePath) ? readFileSync(filePath, 'utf8') : null;
  } catch {
    return null;
  }
}

function resolveStandbyHost(srcDir: string | undefined, repoRoot: string, slot?: 'warm' | 'cloud'): string {
  if (!srcDir) return '';
  const federationYaml = readOptionalText(join(srcDir, 'federation.yaml'));
  const leaseCacheJson = readOptionalText(join(srcDir, 'hq', 'local.json'));
  const standbyPolicyYaml = readOptionalText(join(repoRoot, 'graphs', 'policies', 'hq-standby.yaml'));
  if (!standbyPolicyYaml) return '';
  try {
    const order = parseHqStandbyPolicy(standbyPolicyYaml).standbyOrder;
    return standbyOf(parseHqDeclaration(federationYaml, leaseCacheJson), slot ? [slot, ...order] : order) ?? '';
  } catch {
    return '';
  }
}

/** The folders of the current and the previous board, as the pointer file names them. A pointer that cannot be read adds none and says so. */
export function boardDirPaths(srcDir: string | undefined): string[] {
  const pointer = srcDir ? join(srcDir, 'release', 'current-board.json') : '';
  if (!pointer || !existsSync(pointer)) return [];
  try {
    const board = JSON.parse(readFileSync(pointer, 'utf8')) as { current?: unknown; previous?: unknown };
    const versions = [board.current, board.previous].filter((v): v is string => typeof v === 'string' && /^[0-9][0-9A-Za-z.-]*$/u.test(v));
    return [...new Set(versions)].map((v) => `release/${v}`);
  } catch (error) {
    process.stderr.write(`backup: release/current-board.json is unreadable, no board folder is copied: ${String(error)}\n`);
    return [];
  }
}

/** Filters guardian graph entries to backup targets while pruning critpath-prepared paths. */
export function resolveBackupTargets(graph: readonly BackupGraphEntry[]): BackupTarget[] {
  return graph
    .filter((entry) => entry.tags.includes('backup') && !hasPrunedSegment(entry.path, DEFAULT_PRUNE_SEGMENTS))
    .map(({ host, path }) => ({ host, path }));
}

/** Resolves the live backup peer and tiered target lists from guardian graph entries and federation state. */
export function buildBackupPlan(
  graph: readonly BackupGraphEntry[],
  options: { standbyHost?: string; pruneSegments?: readonly string[] } = {},
): ResolvedBackupPlan {
  const pruneSegments = options.pruneSegments && options.pruneSegments.length > 0
    ? [...options.pruneSegments]
    : [...DEFAULT_PRUNE_SEGMENTS];
  const standbyHost = options.standbyHost?.trim() ?? '';

  const filtered = graph.filter(
    (entry) => entry.tags.includes('backup') && !hasPrunedSegment(entry.path, pruneSegments),
  );
  const tagMap = new Map<string, readonly string[]>();
  for (const entry of filtered) {
    tagMap.set(entry.path, entry.tags);
  }

  const baseTargets = resolveBackupTargets(
    filtered.map((entry) => ({
      ...entry,
      host: entry.host === 'standby' ? (standbyHost || 'standby') : entry.host,
    })),
  );

  const targets: BackupTarget[] = [];
  const t1Sqlite: string[] = [];
  const t1Paths: string[] = [];
  const t2Sqlite: string[] = [];
  const t2Paths: string[] = [];
  let peer = '';

  for (const target of baseTargets) {
    const resolvedHost = target.host === 'standby' ? standbyHost : target.host;
    if (!peer && resolvedHost) peer = resolvedHost;
    targets.push({ host: resolvedHost, path: target.path });

    const tags = tagMap.get(target.path) ?? [];
    const tier = tags.includes('t2') ? 't2' : 't1';
    const isSqlite = tags.includes('sqlite') || (!tags.includes('path') && /\.(?:sqlite|db)$/u.test(target.path));
    if (tier === 't2') {
      (isSqlite ? t2Sqlite : t2Paths).push(target.path);
    } else {
      (isSqlite ? t1Sqlite : t1Paths).push(target.path);
    }
  }

  return { peer, t1Sqlite, t1Paths, t2Sqlite, t2Paths, pruneSegments, t2SuccessLimitSec: null, t2YieldsToLoad: null, assistantNotesOf: [], targets };
}

/** Loads the guardian backup graph from an explicit graph file or `graphs/policies/hq-survival-backup.yaml`. */
export function loadGuardianBackupPlan(options: {
  srcDir?: string;
  graphFile?: string;
  repoRoot?: string;
} = {}): ResolvedBackupPlan {
  const repoRoot = resolve(options.repoRoot ?? join(dirname(import.meta.path), '..'));
  const graphFile = options.graphFile?.trim()
    || process.env.HQ_BACKUP_GRAPH_FILE?.trim()
    || join(repoRoot, 'graphs', 'policies', 'hq-survival-backup.yaml');

  const rawText = readFileSync(graphFile, 'utf8');
  const parsed = graphFile.endsWith('.json') ? JSON.parse(rawText) : parse(rawText);
  const rawPrune = parsed && typeof parsed === 'object' && Array.isArray((parsed as { prune_segments?: unknown }).prune_segments)
    ? (parsed as { prune_segments: unknown[] }).prune_segments.filter((s): s is string => typeof s === 'string' && s.trim().length > 0)
    : undefined;
  const rawLimit = parsed && typeof parsed === 'object' ? (parsed as { t2_success_limit_sec?: unknown }).t2_success_limit_sec : undefined;
  const t2SuccessLimitSec = typeof rawLimit === 'number' && Number.isInteger(rawLimit) && rawLimit >= 0 ? rawLimit : null;
  if (rawLimit !== undefined && t2SuccessLimitSec === null) {
    throw new Error('Backup graph t2_success_limit_sec must be a non-negative integer');
  }

  const top = (parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {}) as { standby_slot?: unknown; t2_yields_to_load?: { ratio?: unknown; while_fresh_sec?: unknown }; assistant_notes_of?: unknown };
  const slot = top.standby_slot, busy = top.t2_yields_to_load, notes = top.assistant_notes_of ?? [];
  if (slot !== undefined && slot !== 'warm' && slot !== 'cloud') throw new Error('Backup graph standby_slot must be warm or cloud');
  const positive = (n: unknown): n is number => typeof n === 'number' && Number.isFinite(n) && n > 0;
  if (busy !== undefined && !(positive(busy?.ratio) && positive(busy?.while_fresh_sec))) throw new Error('Backup graph t2_yields_to_load needs a positive ratio and while_fresh_sec');
  if (!Array.isArray(notes) || notes.some((n) => typeof n !== 'string' || !/^[\w][\w./-]*$/u.test(n) || n.includes('..'))) throw new Error('Backup graph assistant_notes_of must list folders below the HQ root');
  const boardTier = parsed && typeof parsed === 'object' ? (parsed as { board_dirs?: unknown }).board_dirs : undefined;
  if (boardTier !== undefined && boardTier !== 't1' && boardTier !== 't2') throw new Error('Backup graph board_dirs must be t1 or t2');

  const entries = normalizeGraphEntries(parsed);
  if (!entries.some((entry) => entry.tags.includes('backup'))) {
    throw new Error('Backup graph has no backup entries');
  }
  if (boardTier) entries.push(...boardDirPaths(options.srcDir).map((path) => ({ host: 'standby', path, tags: ['backup', boardTier, 'path'] })));
  const standbyHost = resolveStandbyHost(options.srcDir, repoRoot, slot);
  const plan = { ...buildBackupPlan(entries, { standbyHost, pruneSegments: rawPrune }), t2SuccessLimitSec, assistantNotesOf: notes as string[],
    t2YieldsToLoad: busy ? { ratio: busy.ratio as number, whileFreshSec: busy.while_fresh_sec as number } : null };
  if (plan.targets.length === 0) {
    throw new Error('Backup graph has no backup targets after pruning');
  }
  return plan;
}

/** The one file every reader of the mirror looks at (relative to the HQ root), as hq-backup-chain.yaml names it. */
function mirrorLedger(repoRoot: string): string {
  const text = readOptionalText(join(repoRoot, 'graphs', 'policies', 'hq-backup-chain.yaml'));
  const path = text ? (parse(text) as { mirror?: { ledger?: unknown } })?.mirror?.ledger : undefined;
  return typeof path === 'string' && !path.startsWith('/') && !path.includes('..') ? path : '';
}

function parseCliArgs(argv: readonly string[]): { format: 'tsv' | 'json'; srcDir?: string; graphFile?: string } {
  let format: 'tsv' | 'json' = 'tsv';
  let srcDir: string | undefined;
  let graphFile: string | undefined;
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--format' && argv[i + 1]) {
      const next = argv[++i];
      if (next !== 'tsv' && next !== 'json') throw new Error(`Unsupported --format: ${next}`);
      format = next;
    } else if (arg === '--src' && argv[i + 1]) {
      srcDir = argv[++i];
    } else if (arg === '--graph' && argv[i + 1]) {
      graphFile = argv[++i];
    }
  }
  return { format, srcDir, graphFile };
}

if (import.meta.main) {
  const args = parseCliArgs(process.argv.slice(2));
  const plan = loadGuardianBackupPlan({ srcDir: args.srcDir, graphFile: args.graphFile });
  if (args.format === 'json') {
    process.stdout.write(`${JSON.stringify(plan)}\n`);
  } else {
    const rows = [
      ['PEER', plan.peer],
      ['T1_SQLITE', plan.t1Sqlite.join(' ')],
      ['T1_PATHS', plan.t1Paths.join(' ')],
      ['T2_SQLITE', plan.t2Sqlite.join(' ')],
      ['T2_PATHS', plan.t2Paths.join(' ')],
      ['PRUNE_SEGMENTS', plan.pruneSegments.join(' ')],
      ['T2_SUCCESS_LIMIT_SEC', plan.t2SuccessLimitSec === null ? '' : String(plan.t2SuccessLimitSec)],
      ['T2_YIELDS', plan.t2YieldsToLoad ? `${plan.t2YieldsToLoad.ratio} ${plan.t2YieldsToLoad.whileFreshSec}` : ''],
      ['ASSISTANT_NOTES_OF', plan.assistantNotesOf.join(' ')],
      ['LEDGER', mirrorLedger(resolve(join(dirname(import.meta.path), '..')))],
    ];
    for (const [k, v] of rows) {
      process.stdout.write(`${k}\t${v}\n`);
    }
  }
}
