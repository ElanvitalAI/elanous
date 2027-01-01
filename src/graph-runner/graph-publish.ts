import { createHash } from 'node:crypto';
import {
  appendFileSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  rmSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { parse as parseYaml } from 'yaml';
import { lowerGraphV2 } from '../graph-v2/lower.js';
import { readSpacePolicyLock, spaceLockIssuesForSource, withSpacePolicyLockMutex } from '../graph-v2/space-scope-lock.js';
import { effectiveInstanceRoot } from '../instance/resolve.js';

export interface GraphPublishPolicy {
  readonly version: number;
  readonly ledgerSubdir: string;
  readonly ledgerFile: string;
  readonly activeFile: string;
  readonly snapshotsSubdir: string;
  readonly maxHistoryEntries: number;
  readonly requireLoweringClean: boolean;
  /** CANVAS-EDIT-DIFF: append-only canvas apply history (who · what · why · rollback) beside the publish ledger. */
  readonly applyHistoryFile?: string;
}

export interface GraphVersionSnapshotMeta {
  readonly version: string;
  readonly sha256: string;
  readonly snapshotPath: string;
  readonly publishedAt: string;
}

export interface GraphActiveRecord {
  readonly graphId: string;
  readonly activeVersion: string;
  readonly previousVersion: string | null;
  readonly sha256: string;
  readonly snapshotPath: string;
  readonly updatedAt: string;
  readonly versions: Readonly<Record<string, GraphVersionSnapshotMeta>>;
}

export interface GraphPublishLedgerEntry {
  readonly action: 'publish' | 'rollback';
  readonly graphId: string;
  readonly version: string;
  readonly previousVersion: string | null;
  readonly sha256: string;
  readonly snapshotPath: string;
  readonly actor: string;
  readonly reason: string;
  readonly at: string;
}

export type GraphPublishResult =
  | { readonly ok: true; readonly entry: GraphPublishLedgerEntry; readonly active: GraphActiveRecord }
  | { readonly ok: false; readonly error: string; readonly detail: string };

const DEFAULT_POLICY_PATH = resolve(
  import.meta.dir,
  '../../graphs/policies/graph-publish-rollback.yaml',
);

const SAFE_ID_RE = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;
const SAFE_VERSION_RE = /^[A-Za-z0-9][A-Za-z0-9._+-]*$/;

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function asNonEmptyString(value: unknown, field: string): string {
  if (typeof value !== 'string' || !value.trim()) {
    throw new Error(`graph-publish-rollback policy invalid ${field}`);
  }
  return value.trim();
}

function asPositiveInt(value: unknown, field: string): number {
  if (typeof value !== 'number' || !Number.isInteger(value) || value <= 0) {
    throw new Error(`graph-publish-rollback policy invalid ${field}`);
  }
  return value;
}

export function parseGraphPublishPolicy(raw: unknown): GraphPublishPolicy {
  if (!isRecord(raw)) {
    throw new Error('graph-publish-rollback policy must be an object');
  }
  const version = asPositiveInt(raw.version, 'version');
  const ledgerSubdir = asNonEmptyString(raw.ledger_subdir, 'ledger_subdir');
  const ledgerFile = asNonEmptyString(raw.ledger_file, 'ledger_file');
  const activeFile = asNonEmptyString(raw.active_file, 'active_file');
  const snapshotsSubdir = asNonEmptyString(raw.snapshots_subdir, 'snapshots_subdir');
  const maxHistoryEntries = asPositiveInt(raw.max_history_entries, 'max_history_entries');
  if (typeof raw.require_lowering_clean !== 'boolean') {
    throw new Error('graph-publish-rollback policy require_lowering_clean must be boolean');
  }
  return Object.freeze({
    version,
    ledgerSubdir,
    ledgerFile,
    activeFile,
    snapshotsSubdir,
    maxHistoryEntries,
    requireLoweringClean: raw.require_lowering_clean,
    ...(raw.apply_history_file === undefined ? {} : { applyHistoryFile: asNonEmptyString(raw.apply_history_file, 'apply_history_file') }),
  });
}

let cachedPolicy: GraphPublishPolicy | undefined;

export function loadGraphPublishPolicy(
  policyPath: string = DEFAULT_POLICY_PATH,
): GraphPublishPolicy {
  if (policyPath === DEFAULT_POLICY_PATH && cachedPolicy) return cachedPolicy;
  const parsed = parseGraphPublishPolicy(parseYaml(readFileSync(policyPath, 'utf8')));
  if (policyPath === DEFAULT_POLICY_PATH) cachedPolicy = parsed;
  return parsed;
}

export function resolveGraphPublishPolicyPath(repoRoot: string): string {
  return join(repoRoot, 'graphs/policies/graph-publish-rollback.yaml');
}

function sha256Text(text: string): string {
  return createHash('sha256').update(text, 'utf8').digest('hex');
}

function storeRoot(root: string | undefined, policy: GraphPublishPolicy): string {
  return join(root ?? effectiveInstanceRoot(), policy.ledgerSubdir);
}

function activeStorePath(root: string | undefined, policy: GraphPublishPolicy): string {
  return join(storeRoot(root, policy), policy.activeFile);
}

function ledgerStorePath(root: string | undefined, policy: GraphPublishPolicy): string {
  return join(storeRoot(root, policy), policy.ledgerFile);
}

function readAllActive(
  root: string | undefined,
  policy: GraphPublishPolicy,
): Record<string, GraphActiveRecord> {
  const path = activeStorePath(root, policy);
  if (!existsSync(path)) return {};
  const parsed = JSON.parse(readFileSync(path, 'utf8')) as unknown;
  if (!isRecord(parsed)) throw new Error(`invalid graph active store: ${path}`);
  return parsed as Record<string, GraphActiveRecord>;
}

function writeAllActiveAtomic(
  root: string | undefined,
  policy: GraphPublishPolicy,
  records: Record<string, GraphActiveRecord>,
): void {
  const path = activeStorePath(root, policy);
  mkdirSync(dirname(path), { recursive: true });
  const tmpPath = `${path}.tmp-${process.pid}-${Date.now()}`;
  writeFileSync(tmpPath, `${JSON.stringify(records, null, 2)}\n`, 'utf8');
  renameSync(tmpPath, path);
}

function appendLedgerEntry(
  root: string | undefined,
  policy: GraphPublishPolicy,
  entry: GraphPublishLedgerEntry,
): void {
  const path = ledgerStorePath(root, policy);
  mkdirSync(dirname(path), { recursive: true });
  appendFileSync(path, `${JSON.stringify(entry)}\n`, 'utf8');
}

/** Publish a graph YAML file into the immutable snapshot store, updating the active version pointer and appending the ledger. */
/** SPACE-AS-CANVAS-SCOPE: check→activate runs under the space lock store's mutex — a lock change cannot land between
 *  this graph's lock check and its activation. */
export function publishGraphVersion(opts: {
  readonly graphFile: string;
  readonly version?: string;
  readonly root?: string;
  readonly actor?: string;
  readonly reason?: string;
  readonly policy?: GraphPublishPolicy;
  readonly now?: () => string;
}): GraphPublishResult {
  const policy = opts.policy ?? loadGraphPublishPolicy();
  return withSpacePolicyLockMutex(storeRoot(opts.root, policy), () => publishGraphVersionUnlocked({ ...opts, policy }));
}

function publishGraphVersionUnlocked(opts: {
  readonly graphFile: string;
  readonly version?: string;
  readonly root?: string;
  readonly actor?: string;
  readonly reason?: string;
  readonly policy?: GraphPublishPolicy;
  readonly now?: () => string;
}): GraphPublishResult {
  const policy = opts.policy ?? loadGraphPublishPolicy();
  const absFile = resolve(opts.graphFile);
  if (!existsSync(absFile)) {
    return { ok: false, error: 'graph_file_missing', detail: `graph file not found: ${absFile}` };
  }
  const source = readFileSync(absFile, 'utf8');
  let doc: unknown;
  try {
    doc = parseYaml(source);
  } catch (err) {
    return {
      ok: false,
      error: 'invalid_yaml',
      detail: err instanceof Error ? err.message : String(err),
    };
  }
  if (!isRecord(doc)) {
    return { ok: false, error: 'invalid_graph', detail: 'graph YAML root must be an object' };
  }

  const graphMeta = isRecord(doc.graph) ? doc.graph : undefined;
  const graphIdRaw = typeof graphMeta?.id === 'string'
    ? graphMeta.id.trim()
    : (typeof doc.id === 'string' ? doc.id.trim() : '');
  if (!SAFE_ID_RE.test(graphIdRaw)) {
    return { ok: false, error: 'invalid_graph_id', detail: `unsafe or missing graph id: ${graphIdRaw}` };
  }

  const versionRaw = (
    opts.version
    ?? (typeof graphMeta?.version === 'string' ? graphMeta.version : undefined)
    ?? (typeof doc.version === 'string' ? doc.version : undefined)
    ?? ''
  ).trim();
  if (!SAFE_VERSION_RE.test(versionRaw)) {
    return { ok: false, error: 'invalid_version', detail: `unsafe or missing graph version: ${versionRaw}` };
  }

  let spaceLock;
  try { spaceLock = readSpacePolicyLock(join(storeRoot(opts.root, policy), 'space-policy-lock.json')); }
  catch (error) { return { ok: false, error: 'invalid_space_lock', detail: String(error) }; }
  if (spaceLock && doc.apiVersion !== 'elanous.dev/graph/v2') {
    return { ok: false, error: 'invalid_graph', detail: 'space policy locks require a v2 graph' };
  }
  if (spaceLock) {
    const lockIssues = spaceLockIssuesForSource(source, graphIdRaw, spaceLock);
    if (lockIssues.length) return { ok: false, error: 'lowering_failed', detail: lockIssues.map(e => `${e.path}: ${e.message}`).join('; ') };
  }
  if (doc.apiVersion === 'elanous.dev/graph/v2') {
    const lowered = lowerGraphV2(source, { label: graphIdRaw });
    const issues = policy.requireLoweringClean || spaceLock ? lowered.errors : lowered.errors.filter((issue) =>
      issue.path.endsWith('/recipe') || issue.message.includes('unknown word') || issue.message.includes('not carried yet'));
    if (issues.length > 0) {
      return {
        ok: false,
        error: 'lowering_failed',
        detail: issues.map((e) => `${e.path}: ${e.message}`).join('; '),
      };
    }
  }

  const digest = sha256Text(source);
  const allActive = readAllActive(opts.root, policy);
  const existing = allActive[graphIdRaw];
  const existingSameVer = existing?.versions[versionRaw];
  if (existingSameVer && existingSameVer.sha256 !== digest) {
    return {
      ok: false,
      error: 'version_conflict',
      detail: `version ${versionRaw} of ${graphIdRaw} is already published with a different sha256`,
    };
  }

  const snapDir = join(storeRoot(opts.root, policy), policy.snapshotsSubdir, graphIdRaw);
  mkdirSync(snapDir, { recursive: true });
  const snapshotPath = join(snapDir, `${versionRaw}.yaml`);
  if (existsSync(snapshotPath)) {
    if (sha256Text(readFileSync(snapshotPath, 'utf8')) !== digest) {
      return { ok: false, error: 'snapshot_integrity_mismatch', detail: `snapshot integrity mismatch: ${snapshotPath}` };
    }
  } else {
    writeFileSync(snapshotPath, source, 'utf8');
  }

  const at = (opts.now ?? (() => new Date().toISOString()))();
  const previousVersion = existing && existing.activeVersion !== versionRaw
    ? existing.activeVersion
    : (existing?.previousVersion ?? null);
  const versions: Record<string, GraphVersionSnapshotMeta> = {
    ...(existing?.versions ?? {}),
    [versionRaw]: {
      version: versionRaw,
      sha256: digest,
      snapshotPath,
      publishedAt: existingSameVer?.publishedAt ?? at,
    },
  };
  const nextActive: GraphActiveRecord = {
    graphId: graphIdRaw,
    activeVersion: versionRaw,
    previousVersion,
    sha256: digest,
    snapshotPath,
    updatedAt: at,
    versions,
  };
  allActive[graphIdRaw] = nextActive;
  writeAllActiveAtomic(opts.root, policy, allActive);

  const entry: GraphPublishLedgerEntry = {
    action: 'publish',
    graphId: graphIdRaw,
    version: versionRaw,
    previousVersion,
    sha256: digest,
    snapshotPath,
    actor: opts.actor?.trim() || 'cli',
    reason: opts.reason?.trim() || 'publish',
    at,
  };
  appendLedgerEntry(opts.root, policy, entry);
  return { ok: true, entry, active: nextActive };
}

/** Roll back a published graph's active version pointer to a previously published, SHA-verified snapshot. */
/** SPACE-AS-CANVAS-SCOPE: check→activate runs under the space lock store's mutex — a lock change cannot land between
 *  this graph's lock check and its activation. */
export function rollbackGraphVersion(opts: {
  readonly graphId: string;
  readonly toVersion?: string;
  readonly root?: string;
  readonly actor?: string;
  readonly reason?: string;
  readonly policy?: GraphPublishPolicy;
  readonly now?: () => string;
}): GraphPublishResult {
  const policy = opts.policy ?? loadGraphPublishPolicy();
  return withSpacePolicyLockMutex(storeRoot(opts.root, policy), () => rollbackGraphVersionUnlocked({ ...opts, policy }));
}

function rollbackGraphVersionUnlocked(opts: {
  readonly graphId: string;
  readonly toVersion?: string;
  readonly root?: string;
  readonly actor?: string;
  readonly reason?: string;
  readonly policy?: GraphPublishPolicy;
  readonly now?: () => string;
}): GraphPublishResult {
  const policy = opts.policy ?? loadGraphPublishPolicy();
  const graphId = opts.graphId.trim();
  if (!SAFE_ID_RE.test(graphId)) {
    return { ok: false, error: 'invalid_graph_id', detail: `unsafe graph id: ${graphId}` };
  }

  const allActive = readAllActive(opts.root, policy);
  const existing = allActive[graphId];
  if (!existing) {
    return { ok: false, error: 'graph_not_published', detail: `no published graph found: ${graphId}` };
  }

  const targetVersion = (opts.toVersion ?? existing.previousVersion ?? '').trim();
  if (!targetVersion) {
    return { ok: false, error: 'no_rollback_target', detail: `no previous version recorded for ${graphId}` };
  }
  if (targetVersion === existing.activeVersion) {
    return { ok: false, error: 'already_active', detail: `${graphId} is already at version ${targetVersion}` };
  }
  const targetMeta = existing.versions[targetVersion];
  if (!targetMeta) {
    return { ok: false, error: 'target_version_unknown', detail: `version ${targetVersion} not found for ${graphId}` };
  }
  if (!existsSync(targetMeta.snapshotPath)) {
    return { ok: false, error: 'snapshot_missing', detail: `snapshot missing for ${graphId}@${targetVersion}` };
  }
  const targetSource = readFileSync(targetMeta.snapshotPath, 'utf8');
  const actualSha = sha256Text(targetSource);
  if (actualSha !== targetMeta.sha256) {
    return {
      ok: false,
      error: 'snapshot_integrity_mismatch',
      detail: `snapshot sha256 mismatch for ${graphId}@${targetVersion}`,
    };
  }

  let spaceLock;
  try { spaceLock = readSpacePolicyLock(join(storeRoot(opts.root, policy), 'space-policy-lock.json')); }
  catch (error) { return { ok: false, error: 'invalid_space_lock', detail: String(error) }; }
  if (spaceLock) {
    let target: unknown;
    try { target = parseYaml(targetSource); }
    catch { return { ok: false, error: 'invalid_graph', detail: 'invalid rollback graph YAML' }; }
    if (!isRecord(target) || target.apiVersion !== 'elanous.dev/graph/v2') {
      return { ok: false, error: 'invalid_graph', detail: 'space policy locks require a v2 graph' };
    }
    const lowered = lowerGraphV2(targetSource, { label: graphId });
    const issues = [...lowered.errors, ...spaceLockIssuesForSource(targetSource, graphId, spaceLock)];
    if (issues.length) return { ok: false, error: 'lowering_failed', detail: issues.map(e => `${e.path}: ${e.message}`).join('; ') };
  }

  const at = (opts.now ?? (() => new Date().toISOString()))();
  const previousVersion = existing.activeVersion;
  const nextActive: GraphActiveRecord = {
    ...existing,
    activeVersion: targetVersion,
    previousVersion,
    sha256: targetMeta.sha256,
    snapshotPath: targetMeta.snapshotPath,
    updatedAt: at,
  };
  allActive[graphId] = nextActive;
  writeAllActiveAtomic(opts.root, policy, allActive);

  const entry: GraphPublishLedgerEntry = {
    action: 'rollback',
    graphId,
    version: targetVersion,
    previousVersion,
    sha256: targetMeta.sha256,
    snapshotPath: targetMeta.snapshotPath,
    actor: opts.actor?.trim() || 'cli',
    reason: opts.reason?.trim() || 'rollback',
    at,
  };
  appendLedgerEntry(opts.root, policy, entry);
  return { ok: true, entry, active: nextActive };
}

/** Every graph's active record (CANVAS-EDIT-DIFF: the canvas lists the stored v2 graphs it can reopen). */
export function listActiveGraphVersions(
  root?: string,
  policy: GraphPublishPolicy = loadGraphPublishPolicy(),
): Record<string, GraphActiveRecord> {
  return readAllActive(root, policy);
}

export function getActiveGraphVersion(
  graphId: string,
  root?: string,
  policy: GraphPublishPolicy = loadGraphPublishPolicy(),
): GraphActiveRecord | null {
  const all = readAllActive(root, policy);
  return all[graphId.trim()] ?? null;
}

export function readGraphPublishLedger(
  root?: string,
  graphId?: string,
  policy: GraphPublishPolicy = loadGraphPublishPolicy(),
): GraphPublishLedgerEntry[] {
  const path = ledgerStorePath(root, policy);
  if (!existsSync(path)) return [];
  const rows: GraphPublishLedgerEntry[] = [];
  for (const line of readFileSync(path, 'utf8').split('\n')) {
    if (!line.trim()) continue;
    try {
      const parsed = JSON.parse(line) as GraphPublishLedgerEntry;
      if (!graphId || parsed.graphId === graphId) {
        rows.push(parsed);
      }
    } catch {
      /* skip malformed line */
    }
  }
  return rows.slice(-policy.maxHistoryEntries);
}

export interface WeaveFleetFile {
  readonly oldFile: string;
  readonly weaveFile: string;
  readonly backupFile: string;
}

export interface WeaveFleetGateRow {
  readonly file: string;
  readonly status: string;
  readonly [key: string]: unknown;
}

export interface WeaveFleetSwitchResult {
  readonly ok: boolean;
  readonly error?: string;
  readonly detail?: string;
  readonly rows: readonly WeaveFleetGateRow[];
  readonly files: readonly WeaveFleetFile[];
}

function weaveFleetManifestPath(root: string | undefined, policy: GraphPublishPolicy): string {
  return join(storeRoot(root, policy), 'weave-switch', 'active.json');
}

/** Gate and atomically switch an operations inventory to sibling Weave files. Runs already in progress keep their runner snapshot. */
export function switchOperationsGraphsToWeave(opts: {
  readonly files: readonly string[];
  readonly check: (files: readonly string[]) => readonly WeaveFleetGateRow[];
  readonly convert: (file: string) => string;
  readonly root?: string;
  readonly policy?: GraphPublishPolicy;
}): WeaveFleetSwitchResult {
  const policy = opts.policy ?? loadGraphPublishPolicy();
  return withSpacePolicyLockMutex(storeRoot(opts.root, policy), () => {
    const files = opts.files.filter(file => !/\.weave\.ya?ml$/i.test(file));
    const rows = [...opts.check(files)];
    if (!files.length) return { ok: false, error: 'no_graphs', detail: 'no operations graph files found', rows, files: [] };
    const refused = rows.filter(row => row.status !== 'same');
    if (refused.length) return { ok: false, error: 'weave_gate_failed', detail: JSON.stringify(refused), rows, files: [] };
    const manifestPath = weaveFleetManifestPath(opts.root, policy);
    if (existsSync(manifestPath)) return { ok: false, error: 'switch_already_active', detail: manifestPath, rows, files: [] };
    const switchDir = join(dirname(manifestPath), `staging-${process.pid}-${Date.now()}`);
    const backupDir = join(dirname(manifestPath), 'backups');
    mkdirSync(switchDir, { recursive: true });
    mkdirSync(backupDir, { recursive: true });
    const switched: WeaveFleetFile[] = [];
    try {
      for (const [index, file] of files.entries()) {
        const weaveFile = file.replace(/\.ya?ml$/i, '.weave.yaml');
        if (existsSync(weaveFile)) throw new Error(`weave file already exists: ${weaveFile}`);
        const backupFile = join(backupDir, `${index}.yaml`);
        copyFileSync(file, backupFile);
        writeFileSync(join(switchDir, `${index}.weave.yaml`), opts.convert(file), 'utf8');
        switched.push({ oldFile: file, weaveFile, backupFile });
      }
      for (const [index, item] of switched.entries()) {
        renameSync(join(switchDir, `${index}.weave.yaml`), item.weaveFile);
        unlinkSync(item.oldFile);
      }
      mkdirSync(dirname(manifestPath), { recursive: true });
      const tmpManifest = `${manifestPath}.tmp-${process.pid}-${Date.now()}`;
      writeFileSync(tmpManifest, `${JSON.stringify(switched, null, 2)}\n`, 'utf8');
      renameSync(tmpManifest, manifestPath);
      rmSync(switchDir, { recursive: true, force: true });
      return { ok: true, rows, files: switched };
    } catch (error) {
      rmSync(switchDir, { recursive: true, force: true });
      return { ok: false, error: 'switch_failed', detail: error instanceof Error ? error.message : String(error), rows, files: switched };
    }
  });
}

/** Restore the exact old paths recorded by switchOperationsGraphsToWeave. */
export function rollbackOperationsGraphsFromWeave(opts: {
  readonly root?: string;
  readonly policy?: GraphPublishPolicy;
}): WeaveFleetSwitchResult {
  const policy = opts.policy ?? loadGraphPublishPolicy();
  return withSpacePolicyLockMutex(storeRoot(opts.root, policy), () => {
    const manifestPath = weaveFleetManifestPath(opts.root, policy);
    if (!existsSync(manifestPath)) return { ok: false, error: 'no_switch', detail: manifestPath, rows: [], files: [] };
    let files: WeaveFleetFile[];
    try { files = JSON.parse(readFileSync(manifestPath, 'utf8')) as WeaveFleetFile[]; }
    catch (error) { return { ok: false, error: 'invalid_switch_manifest', detail: String(error), rows: [], files: [] }; }
    if (!Array.isArray(files) || files.some(item => !item?.oldFile || !item?.weaveFile || !item?.backupFile)) {
      return { ok: false, error: 'invalid_switch_manifest', detail: manifestPath, rows: [], files: [] };
    }
    try {
      for (const item of files) {
        if (existsSync(item.oldFile)) throw new Error(`old file already exists: ${item.oldFile}`);
        if (!existsSync(item.backupFile) || !existsSync(item.weaveFile)) throw new Error(`switch file missing: ${item.oldFile}`);
      }
      for (const item of files) {
        copyFileSync(item.backupFile, `${item.oldFile}.restore-${process.pid}`);
        renameSync(`${item.oldFile}.restore-${process.pid}`, item.oldFile);
        unlinkSync(item.weaveFile);
      }
      unlinkSync(manifestPath);
      return { ok: true, rows: [], files };
    } catch (error) {
      return { ok: false, error: 'rollback_failed', detail: error instanceof Error ? error.message : String(error), rows: [], files };
    }
  });
}
