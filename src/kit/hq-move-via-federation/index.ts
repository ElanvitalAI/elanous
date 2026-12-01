/**
 * HQ-MOVE-VIA-FEDERATION — Guardian-driven HQ relocation orchestrator & actor-attributed ledger.
 *
 * Implements the end-to-end HQ relocation path declared in graphs/policies/hq-move-via-federation.yaml:
 *   OP decision -> freeze source HQ -> `federationExportYaml` -> copy credentials/ledgers/seat-state/msg.db(WAL)
 *   with SHA-256 verification (fail-closed on partial copy) -> `federationUp` on target HQ (restoring services,
 *   loop bodies, seat tabs) -> verify full parity (including SQLite mail ledger) -> retire old HQ to read-only.
 *   Supports 1-shot verified rollback (B -> A) with full actor-attributed ledger trail.
 */
import { Database } from 'bun:sqlite';
import { createHash } from 'node:crypto';
import {
  appendFileSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  statSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import { parse as parseYaml } from 'yaml';
import { parseWorkspaceConfig, type WorkspaceConfig } from '../../els/workspace-config.js';
import { federationExportYaml, type ExportInput } from '../../federation/export.js';
import { federationUp, type UpPorts, type UpResult } from '../../federation/up.js';

export type HqMoveStage =
  | 'freeze'
  | 'export'
  | 'transfer-data'
  | 'federation-up'
  | 'verify'
  | 'retire-old-readonly';

export type HqHostMode = 'active' | 'frozen' | 'readonly' | 'standby';

export interface HqMovePolicy {
  readonly schema: 1;
  readonly authority: {
    readonly decisionOwner: string;
    readonly executor: string;
    readonly requireActorAttribution: boolean;
    readonly requireOpDecision: boolean;
  };
  readonly stages: readonly HqMoveStage[];
  readonly dataArtifacts: readonly string[];
  readonly safety: {
    readonly failClosedOnPartialCopy: boolean;
    readonly failClosedOnUpFailure: boolean;
    readonly oldHqReadonlyAfterCutover: boolean;
    readonly allowRollback: boolean;
  };
}

export interface HqMoveLedgerRow {
  readonly schema: 'hq-move-ledger/v1';
  readonly runId: string;
  readonly action: 'move' | 'rollback';
  readonly stage: string;
  readonly status: 'ok' | 'failed' | 'refused';
  readonly actor: string;
  readonly opDecisionId: string;
  readonly fromHost: string;
  readonly toHost: string;
  readonly detail: string;
  readonly at: string;
}

export interface HqHostStatusRecord {
  readonly schema: 'hq-host-mode/v1';
  readonly host: string;
  readonly mode: HqHostMode;
  readonly runId: string;
  readonly actor: string;
  readonly updatedAt: string;
}

export interface HqMailLedgerSnapshot {
  readonly rowCount: number;
  readonly digest: string;
}

export interface HqMoveVerifySummary {
  readonly seatsRestored: number;
  readonly loopsRestored: number;
  readonly servicesUp: number;
  readonly servicesTotal: number;
  readonly mailRowsSource: number;
  readonly mailRowsTarget: number;
  readonly mailDigestMatch: boolean;
  readonly artifactsVerified: readonly string[];
}

export interface HqMoveResult {
  readonly ok: boolean;
  readonly refused: boolean;
  readonly runId: string;
  readonly fromHost: string;
  readonly toHost: string;
  readonly actor: string;
  readonly opDecisionId: string;
  readonly stagesCompleted: readonly string[];
  readonly sourceMode: HqHostMode;
  readonly targetMode: HqHostMode;
  readonly exportedYamlPath: string | null;
  readonly upResult: UpResult | null;
  readonly verify: HqMoveVerifySummary | null;
  readonly error: string | null;
  readonly ledgerPath: string;
}

export interface HqMoveRollbackResult {
  readonly ok: boolean;
  readonly refused: boolean;
  readonly runId: string;
  readonly fromHost: string;
  readonly toHost: string;
  readonly actor: string;
  readonly restoredHostMode: HqHostMode;
  readonly retiredHostMode: HqHostMode;
  readonly upResult: UpResult | null;
  readonly mailRowsRestored: number;
  readonly error: string | null;
  readonly ledgerPath: string;
}

export interface HqMoveHostLayout {
  readonly hostName: string;
  readonly rootDir: string;
  readonly homeDir: string;
}

export interface HqMoveFaultInjectors {
  readonly failArtifactCopy?: (artifact: string) => boolean;
  readonly corruptTargetArtifact?: (artifact: string) => boolean;
  readonly failFreeze?: () => boolean;
}

export const hqMovePolicyPath = (repoRoot = resolve(import.meta.dir, '../../..')): string =>
  join(repoRoot, 'graphs', 'policies', 'hq-move-via-federation.yaml');

const ALLOWED_STAGES = new Set<string>([
  'freeze',
  'export',
  'transfer-data',
  'federation-up',
  'verify',
  'retire-old-readonly',
]);

function reqStr(obj: Record<string, unknown>, key: string, ctx: string): string {
  const v = obj[key];
  if (typeof v !== 'string' || !v.trim()) throw new Error(`hq-move policy: invalid ${ctx}.${key}`);
  return v.trim();
}

function reqBool(obj: Record<string, unknown>, key: string, ctx: string): boolean {
  const v = obj[key];
  if (typeof v !== 'boolean') throw new Error(`hq-move policy: invalid ${ctx}.${key}`);
  return v;
}

/** Strict parser for graphs/policies/hq-move-via-federation.yaml. */
export function parseHqMovePolicy(text: string): HqMovePolicy {
  const raw = parseYaml(text) as Record<string, unknown> | null;
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw new Error('hq-move policy: root must be a mapping');
  if (raw.schema !== 1) throw new Error('hq-move policy: schema must be 1');
  const auth = raw.authority as Record<string, unknown> | undefined;
  const sf = raw.safety as Record<string, unknown> | undefined;
  if (!auth || typeof auth !== 'object') throw new Error('hq-move policy: missing authority');
  if (!sf || typeof sf !== 'object') throw new Error('hq-move policy: missing safety');
  const stages = raw.stages;
  if (!Array.isArray(stages) || stages.length === 0 || !stages.every((s) => typeof s === 'string' && ALLOWED_STAGES.has(s))) {
    throw new Error('hq-move policy: invalid stages');
  }
  const artifacts = raw.data_artifacts;
  if (!Array.isArray(artifacts) || artifacts.length === 0 || !artifacts.every((a) => typeof a === 'string' && a.trim())) {
    throw new Error('hq-move policy: invalid data_artifacts');
  }
  return {
    schema: 1,
    authority: {
      decisionOwner: reqStr(auth, 'decision_owner', 'authority'),
      executor: reqStr(auth, 'executor', 'authority'),
      requireActorAttribution: reqBool(auth, 'require_actor_attribution', 'authority'),
      requireOpDecision: reqBool(auth, 'require_op_decision', 'authority'),
    },
    stages: stages as HqMoveStage[],
    dataArtifacts: artifacts.map((a) => String(a).trim()),
    safety: {
      failClosedOnPartialCopy: reqBool(sf, 'fail_closed_on_partial_copy', 'safety'),
      failClosedOnUpFailure: reqBool(sf, 'fail_closed_on_up_failure', 'safety'),
      oldHqReadonlyAfterCutover: reqBool(sf, 'old_hq_readonly_after_cutover', 'safety'),
      allowRollback: reqBool(sf, 'allow_rollback', 'safety'),
    },
  };
}

export function loadHqMovePolicy(path = hqMovePolicyPath()): HqMovePolicy {
  return parseHqMovePolicy(readFileSync(path, 'utf8'));
}

export function hqMoveLedgerPath(ledgerRoot: string): string {
  return join(ledgerRoot, 'hq-move', 'ledger.jsonl');
}

export function hqHostModePath(hostRoot: string): string {
  return join(hostRoot, 'hq-host-mode.json');
}

export function hqMoveLockPath(ledgerRoot: string): string {
  return join(ledgerRoot, 'hq-move', 'active.lock.json');
}

export function readHqHostMode(hostRoot: string): HqHostStatusRecord | null {
  const p = hqHostModePath(hostRoot);
  if (!existsSync(p)) return null;
  try {
    return JSON.parse(readFileSync(p, 'utf8')) as HqHostStatusRecord;
  } catch {
    return null;
  }
}

export function writeHqHostMode(hostRoot: string, record: HqHostStatusRecord): void {
  mkdirSync(hostRoot, { recursive: true });
  writeFileSync(hqHostModePath(hostRoot), `${JSON.stringify(record, null, 2)}\n`, 'utf8');
}

/** Fail-closed guard proving an old/retired HQ rejects new mutations once set read-only. */
export function assertHqHostWritable(hostRoot: string): { readonly ok: true } | { readonly ok: false; readonly reason: string } {
  const rec = readHqHostMode(hostRoot);
  if (!rec) return { ok: true };
  if (rec.mode === 'readonly') return { ok: false, reason: `hq-readonly:${rec.host}` };
  if (rec.mode === 'frozen') return { ok: false, reason: `hq-frozen:${rec.host}` };
  return { ok: true };
}

export function appendHqMoveLedger(ledgerRoot: string, row: HqMoveLedgerRow): string {
  const p = hqMoveLedgerPath(ledgerRoot);
  mkdirSync(dirname(p), { recursive: true });
  appendFileSync(p, `${JSON.stringify(row)}\n`, 'utf8');
  return p;
}

export function readHqMoveLedger(ledgerRoot: string): HqMoveLedgerRow[] {
  const p = hqMoveLedgerPath(ledgerRoot);
  if (!existsSync(p)) return [];
  return readFileSync(p, 'utf8')
    .split('\n')
    .map((line) => line.trim())
    .filter(Boolean)
    .map((line) => JSON.parse(line) as HqMoveLedgerRow);
}

/** Snapshot & checkpoint a WAL-mode SQLite mail ledger (`msg.db`) and compute canonical row count + SHA-256 digest. */
export function snapshotMailLedger(dbPath: string): HqMailLedgerSnapshot {
  if (!existsSync(dbPath)) {
    throw new Error(`mail ledger missing: ${dbPath}`);
  }
  const db = new Database(dbPath);
  try {
    db.exec('PRAGMA wal_checkpoint(TRUNCATE);');
    const rows = db
      .query('SELECT id, sender, recipient, body FROM messages ORDER BY id ASC')
      .all() as Array<{ id: number; sender: string; recipient: string; body: string }>;
    const hash = createHash('sha256').update(JSON.stringify(rows)).digest('hex');
    return { rowCount: rows.length, digest: hash };
  } finally {
    db.close();
  }
}

/** Create a test/universe WAL-mode SQLite mail ledger with deterministic seed messages. */
export function createWalMailLedger(
  dbPath: string,
  messages: readonly { readonly id: number; readonly sender: string; readonly recipient: string; readonly body: string }[],
): HqMailLedgerSnapshot {
  mkdirSync(dirname(dbPath), { recursive: true });
  const db = new Database(dbPath);
  try {
    db.exec('PRAGMA journal_mode = WAL;');
    db.exec('CREATE TABLE IF NOT EXISTS messages (id INTEGER PRIMARY KEY, sender TEXT NOT NULL, recipient TEXT NOT NULL, body TEXT NOT NULL);');
    const stmt = db.prepare('INSERT OR REPLACE INTO messages (id, sender, recipient, body) VALUES (?, ?, ?, ?)');
    for (const m of messages) stmt.run(m.id, m.sender, m.recipient, m.body);
  } finally {
    db.close();
  }
  return snapshotMailLedger(dbPath);
}

function listFilesRecursive(dir: string): string[] {
  if (!existsSync(dir)) return [];
  const out: string[] = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) out.push(...listFilesRecursive(full));
    else if (entry.isFile()) out.push(full);
  }
  return out.sort();
}

function sha256File(filePath: string): string {
  return createHash('sha256').update(readFileSync(filePath)).digest('hex');
}

function copyTreeWithDigest(srcDir: string, dstDir: string): Map<string, string> {
  const digests = new Map<string, string>();
  const files = listFilesRecursive(srcDir);
  if (files.length === 0) throw new Error(`empty artifact tree: ${srcDir}`);
  for (const srcFile of files) {
    const rel = relative(srcDir, srcFile);
    const dstFile = join(dstDir, rel);
    mkdirSync(dirname(dstFile), { recursive: true });
    copyFileSync(srcFile, dstFile);
    const srcHash = sha256File(srcFile);
    const dstHash = sha256File(dstFile);
    if (srcHash !== dstHash) {
      throw new Error(`checksum mismatch copying ${rel}`);
    }
    digests.set(rel, dstHash);
  }
  return digests;
}

function verifyTreeDigests(dstDir: string, expected: Map<string, string>): boolean {
  for (const [rel, hash] of expected) {
    const dstFile = join(dstDir, rel);
    if (!existsSync(dstFile) || !statSync(dstFile).isFile()) return false;
    if (sha256File(dstFile) !== hash) return false;
  }
  return true;
}

function mapArtifactSubdir(artifact: string): string {
  if (artifact === 'credentials') return 'credentials';
  if (artifact === 'ledgers') return 'ledgers';
  if (artifact === 'seat-state') return 'seat-state';
  return artifact;
}

/**
 * Execute an OP-approved, Guardian-driven HQ relocation from source HQ A to target HQ B:
 *   freeze -> federation export -> transfer credentials/ledgers/seat-state/msg.db(WAL) -> federation up -> verify -> retire old HQ read-only.
 */
export async function executeHqMoveViaFederation(input: {
  readonly policy: HqMovePolicy;
  readonly ledgerRoot: string;
  readonly runId: string;
  readonly actor: string;
  readonly opDecisionId: string;
  readonly source: HqMoveHostLayout;
  readonly target: HqMoveHostLayout;
  readonly exportInput: ExportInput;
  readonly targetUpPorts: UpPorts;
  readonly now: () => Date;
  readonly faults?: HqMoveFaultInjectors;
}): Promise<HqMoveResult> {
  const { policy, ledgerRoot, runId, actor, opDecisionId, source, target, now, faults } = input;
  const iso = () => now().toISOString();
  const lPath = hqMoveLedgerPath(ledgerRoot);
  const stagesCompleted: string[] = [];

  const log = (stage: string, status: HqMoveLedgerRow['status'], detail: string) =>
    appendHqMoveLedger(ledgerRoot, {
      schema: 'hq-move-ledger/v1',
      runId,
      action: 'move',
      stage,
      status,
      actor: actor.trim() || 'missing-actor',
      opDecisionId: opDecisionId.trim() || 'missing-decision',
      fromHost: source.hostName,
      toHost: target.hostName,
      detail,
      at: iso(),
    });

  // Authority & actor gate (fail-closed)
  if (policy.authority.requireActorAttribution && !actor.trim()) {
    log('authority', 'refused', 'actor attribution required');
    return {
      ok: false,
      refused: true,
      runId,
      fromHost: source.hostName,
      toHost: target.hostName,
      actor,
      opDecisionId,
      stagesCompleted,
      sourceMode: readHqHostMode(source.rootDir)?.mode ?? 'active',
      targetMode: readHqHostMode(target.rootDir)?.mode ?? 'standby',
      exportedYamlPath: null,
      upResult: null,
      verify: null,
      error: 'refused: missing actor attribution',
      ledgerPath: lPath,
    };
  }
  if (policy.authority.requireOpDecision && !opDecisionId.trim()) {
    log('authority', 'refused', `decision from ${policy.authority.decisionOwner} required`);
    return {
      ok: false,
      refused: true,
      runId,
      fromHost: source.hostName,
      toHost: target.hostName,
      actor,
      opDecisionId,
      stagesCompleted,
      sourceMode: readHqHostMode(source.rootDir)?.mode ?? 'active',
      targetMode: readHqHostMode(target.rootDir)?.mode ?? 'standby',
      exportedYamlPath: null,
      upResult: null,
      verify: null,
      error: `refused: missing ${policy.authority.decisionOwner} decision id`,
      ledgerPath: lPath,
    };
  }

  // Single-flight active move lock (prevents concurrent double relocation)
  const lockPath = hqMoveLockPath(ledgerRoot);
  if (existsSync(lockPath)) {
    log('lock', 'refused', 'concurrent move lock already held');
    return {
      ok: false,
      refused: true,
      runId,
      fromHost: source.hostName,
      toHost: target.hostName,
      actor,
      opDecisionId,
      stagesCompleted,
      sourceMode: readHqHostMode(source.rootDir)?.mode ?? 'active',
      targetMode: readHqHostMode(target.rootDir)?.mode ?? 'standby',
      exportedYamlPath: null,
      upResult: null,
      verify: null,
      error: 'refused: concurrent HQ move lock held',
      ledgerPath: lPath,
    };
  }

  mkdirSync(dirname(lockPath), { recursive: true });
  writeFileSync(lockPath, JSON.stringify({ runId, actor, opDecisionId, at: iso() }), 'utf8');

  const releaseLock = () => {
    try {
      if (existsSync(lockPath)) {
        writeFileSync(`${lockPath}.last`, readFileSync(lockPath, 'utf8'), 'utf8');
        unlinkSync(lockPath);
      }
    } catch {
      /* ignore */
    }
  };

  const restoreSourceActive = () => {
    writeHqHostMode(source.rootDir, {
      schema: 'hq-host-mode/v1',
      host: source.hostName,
      mode: 'active',
      runId,
      actor,
      updatedAt: iso(),
    });
    writeHqHostMode(target.rootDir, {
      schema: 'hq-host-mode/v1',
      host: target.hostName,
      mode: 'standby',
      runId,
      actor,
      updatedAt: iso(),
    });
  };

  let exportedYamlPath: string | null = null;
  let parsedConfig: WorkspaceConfig | null = null;
  let sourceMailSnap: HqMailLedgerSnapshot | null = null;
  const artifactDigests = new Map<string, Map<string, string>>();
  let upResult: UpResult | null = null;

  try {
    // 1. FREEZE source HQ A
    if (faults?.failFreeze?.()) {
      throw new Error('freeze failed on source HQ');
    }
    writeHqHostMode(source.rootDir, {
      schema: 'hq-host-mode/v1',
      host: source.hostName,
      mode: 'frozen',
      runId,
      actor,
      updatedAt: iso(),
    });
    stagesCompleted.push('freeze');
    log('freeze', 'ok', `source ${source.hostName} frozen`);

    // 2. EXPORT via real federationExportYaml + parseWorkspaceConfig
    const yamlText = federationExportYaml(
      input.exportInput,
      `federation.yaml exported for HQ move ${source.hostName} -> ${target.hostName} (run=${runId}, actor=${actor}, decision=${opDecisionId})`,
    );
    exportedYamlPath = join(target.rootDir, 'federation.yaml');
    mkdirSync(dirname(exportedYamlPath), { recursive: true });
    writeFileSync(exportedYamlPath, yamlText, 'utf8');
    const parsed = parseWorkspaceConfig(yamlText, exportedYamlPath, target.homeDir);
    if (!parsed.config || parsed.errors.length > 0) {
      throw new Error(`exported federation.yaml invalid: ${parsed.errors.join('; ')}`);
    }
    parsedConfig = parsed.config;
    stagesCompleted.push('export');
    log('export', 'ok', `exported ${Object.keys(parsedConfig.seats).length} seats, ${Object.keys(parsedConfig.loops ?? {}).length} loops`);

    // 3. TRANSFER-DATA (credentials, ledgers, seat-state, msg-db-wal) with fail-closed checksum verification
    const artifactsVerified: string[] = [];
    for (const artifact of policy.dataArtifacts) {
      if (faults?.failArtifactCopy?.(artifact)) {
        throw new Error(`partial copy failure on artifact ${artifact}`);
      }
      if (artifact === 'msg-db-wal') {
        const srcDb = join(source.rootDir, 'mail', 'msg.db');
        const dstDb = join(target.rootDir, 'mail', 'msg.db');
        sourceMailSnap = snapshotMailLedger(srcDb);
        mkdirSync(dirname(dstDb), { recursive: true });
        copyFileSync(srcDb, dstDb);
        if (faults?.corruptTargetArtifact?.(artifact)) {
          writeFileSync(dstDb, 'corrupted-sqlite-bytes', 'utf8');
        }
        const targetMailSnap = snapshotMailLedger(dstDb);
        if (targetMailSnap.rowCount !== sourceMailSnap.rowCount || targetMailSnap.digest !== sourceMailSnap.digest) {
          throw new Error(`mail WAL verification mismatch: src=${sourceMailSnap.rowCount} dst=${targetMailSnap.rowCount}`);
        }
        artifactsVerified.push(artifact);
      } else {
        const sub = mapArtifactSubdir(artifact);
        const srcSub = join(source.rootDir, sub);
        const dstSub = join(target.rootDir, sub);
        const digests = copyTreeWithDigest(srcSub, dstSub);
        if (faults?.corruptTargetArtifact?.(artifact)) {
          const firstRel = [...digests.keys()][0];
          if (firstRel) writeFileSync(join(dstSub, firstRel), 'corrupted-artifact-data', 'utf8');
        }
        if (policy.safety.failClosedOnPartialCopy && !verifyTreeDigests(dstSub, digests)) {
          throw new Error(`artifact integrity mismatch after copy: ${artifact}`);
        }
        artifactDigests.set(artifact, digests);
        artifactsVerified.push(artifact);
      }
    }
    stagesCompleted.push('transfer-data');
    log('transfer-data', 'ok', `verified artifacts: ${artifactsVerified.join(',')}`);

    // 4. FEDERATION UP on target HQ B using real federationUp()
    upResult = await federationUp(parsedConfig, input.targetUpPorts, {
      ledger: join(target.rootDir, 'federation', 'up.jsonl'),
    });
    const serviceSteps = upResult.steps.filter((s) => s.kind === 'service');
    const servicesDown = serviceSteps.filter((s) => s.action === 'down');
    if (policy.safety.failClosedOnUpFailure && (upResult.failed > 0 || servicesDown.length > 0)) {
      throw new Error(`federation up incomplete: failed=${upResult.failed} servicesDown=${servicesDown.length}`);
    }
    stagesCompleted.push('federation-up');
    log('federation-up', 'ok', `changed=${upResult.changed} failed=${upResult.failed} steps=${upResult.steps.length}`);

    // 5. VERIFY full parity (seats, loops, services, mail ledger, artifacts)
    const targetMailSnap = snapshotMailLedger(join(target.rootDir, 'mail', 'msg.db'));
    if (!sourceMailSnap || targetMailSnap.rowCount !== sourceMailSnap.rowCount || targetMailSnap.digest !== sourceMailSnap.digest) {
      throw new Error('post-up mail ledger parity check failed');
    }
    for (const [artifact, digests] of artifactDigests) {
      if (!verifyTreeDigests(join(target.rootDir, mapArtifactSubdir(artifact)), digests)) {
        throw new Error(`post-up artifact parity failed: ${artifact}`);
      }
    }
    const verify: HqMoveVerifySummary = {
      seatsRestored: Object.keys(parsedConfig.seats).length,
      loopsRestored: Object.keys(parsedConfig.loops ?? {}).length,
      servicesUp: serviceSteps.filter((s) => s.action === 'ok').length,
      servicesTotal: serviceSteps.length,
      mailRowsSource: sourceMailSnap.rowCount,
      mailRowsTarget: targetMailSnap.rowCount,
      mailDigestMatch: targetMailSnap.digest === sourceMailSnap.digest,
      artifactsVerified,
    };
    stagesCompleted.push('verify');
    log('verify', 'ok', `seats=${verify.seatsRestored} loops=${verify.loopsRestored} services=${verify.servicesUp}/${verify.servicesTotal} mail=${verify.mailRowsTarget}`);

    // 6. RETIRE OLD HQ READ-ONLY & PROMOTE TARGET HQ ACTIVE
    const sourceFinalMode: HqHostMode = policy.safety.oldHqReadonlyAfterCutover ? 'readonly' : 'standby';
    writeHqHostMode(source.rootDir, {
      schema: 'hq-host-mode/v1',
      host: source.hostName,
      mode: sourceFinalMode,
      runId,
      actor,
      updatedAt: iso(),
    });
    writeHqHostMode(target.rootDir, {
      schema: 'hq-host-mode/v1',
      host: target.hostName,
      mode: 'active',
      runId,
      actor,
      updatedAt: iso(),
    });
    stagesCompleted.push('retire-old-readonly');
    log('retire-old-readonly', 'ok', `${source.hostName}=${sourceFinalMode} ${target.hostName}=active`);
    releaseLock();

    return {
      ok: true,
      refused: false,
      runId,
      fromHost: source.hostName,
      toHost: target.hostName,
      actor,
      opDecisionId,
      stagesCompleted,
      sourceMode: sourceFinalMode,
      targetMode: 'active',
      exportedYamlPath,
      upResult,
      verify,
      error: null,
      ledgerPath: lPath,
    };
  } catch (error) {
    const msg = error instanceof Error ? error.message : String(error);
    // Fail-closed: NEVER leave target promoted or source read-only after a failed relocation
    restoreSourceActive();
    log(stagesCompleted[stagesCompleted.length - 1] ?? 'move', 'failed', msg);
    releaseLock();
    return {
      ok: false,
      refused: false,
      runId,
      fromHost: source.hostName,
      toHost: target.hostName,
      actor,
      opDecisionId,
      stagesCompleted,
      sourceMode: 'active',
      targetMode: 'standby',
      exportedYamlPath,
      upResult,
      verify: null,
      error: msg,
      ledgerPath: lPath,
    };
  }
}

/**
 * Verified 1-shot rollback from target HQ B back to original HQ A:
 *   - Requires actor attribution & policy allowRollback
 *   - Restores mail ledger + federation config back to A via `federationUp`
 *   - Marks B read-only and A active, appending actor-attributed rollback rows to the ledger.
 */
export async function rollbackHqMoveViaFederation(input: {
  readonly policy: HqMovePolicy;
  readonly ledgerRoot: string;
  readonly runId: string;
  readonly actor: string;
  readonly opDecisionId: string;
  readonly originalSource: HqMoveHostLayout;
  readonly currentTarget: HqMoveHostLayout;
  readonly sourceUpPorts: UpPorts;
  readonly now: () => Date;
}): Promise<HqMoveRollbackResult> {
  const { policy, ledgerRoot, runId, actor, opDecisionId, originalSource, currentTarget, now } = input;
  const iso = () => now().toISOString();
  const lPath = hqMoveLedgerPath(ledgerRoot);

  const log = (stage: string, status: HqMoveLedgerRow['status'], detail: string) =>
    appendHqMoveLedger(ledgerRoot, {
      schema: 'hq-move-ledger/v1',
      runId,
      action: 'rollback',
      stage,
      status,
      actor: actor.trim() || 'missing-actor',
      opDecisionId: opDecisionId.trim() || 'missing-decision',
      fromHost: currentTarget.hostName,
      toHost: originalSource.hostName,
      detail,
      at: iso(),
    });

  if (!policy.safety.allowRollback || !actor.trim()) {
    log('rollback-guard', 'refused', !actor.trim() ? 'missing actor' : 'rollback disabled by policy');
    return {
      ok: false,
      refused: true,
      runId,
      fromHost: currentTarget.hostName,
      toHost: originalSource.hostName,
      actor,
      restoredHostMode: readHqHostMode(originalSource.rootDir)?.mode ?? 'readonly',
      retiredHostMode: readHqHostMode(currentTarget.rootDir)?.mode ?? 'active',
      upResult: null,
      mailRowsRestored: 0,
      error: 'refused: rollback guard failed',
      ledgerPath: lPath,
    };
  }

  try {
    // 1. Freeze current target HQ B and sync mail ledger back to original source A
    writeHqHostMode(currentTarget.rootDir, {
      schema: 'hq-host-mode/v1',
      host: currentTarget.hostName,
      mode: 'frozen',
      runId,
      actor,
      updatedAt: iso(),
    });
    const targetDb = join(currentTarget.rootDir, 'mail', 'msg.db');
    const sourceDb = join(originalSource.rootDir, 'mail', 'msg.db');
    const targetSnap = snapshotMailLedger(targetDb);
    copyFileSync(targetDb, sourceDb);
    const restoredSnap = snapshotMailLedger(sourceDb);
    if (restoredSnap.rowCount !== targetSnap.rowCount || restoredSnap.digest !== targetSnap.digest) {
      throw new Error('rollback mail ledger digest mismatch');
    }

    // 2. Restore original source HQ A via real federationUp using the exported federation.yaml
    const exportedPath = join(currentTarget.rootDir, 'federation.yaml');
    const yamlText = readFileSync(exportedPath, 'utf8');
    const parsed = parseWorkspaceConfig(yamlText, exportedPath, originalSource.homeDir);
    if (!parsed.config || parsed.errors.length > 0) {
      throw new Error(`rollback federation.yaml invalid: ${parsed.errors.join('; ')}`);
    }
    const upResult = await federationUp(parsed.config, input.sourceUpPorts, {
      ledger: join(originalSource.rootDir, 'federation', 'up.jsonl'),
    });
    if (upResult.failed > 0) {
      throw new Error(`rollback federation up failed: failed=${upResult.failed}`);
    }

    // 3. Flip modes: A active, B read-only
    writeHqHostMode(originalSource.rootDir, {
      schema: 'hq-host-mode/v1',
      host: originalSource.hostName,
      mode: 'active',
      runId,
      actor,
      updatedAt: iso(),
    });
    writeHqHostMode(currentTarget.rootDir, {
      schema: 'hq-host-mode/v1',
      host: currentTarget.hostName,
      mode: 'readonly',
      runId,
      actor,
      updatedAt: iso(),
    });
    log('rollback-complete', 'ok', `restored=${originalSource.hostName} readonly=${currentTarget.hostName} mail=${restoredSnap.rowCount}`);

    return {
      ok: true,
      refused: false,
      runId,
      fromHost: currentTarget.hostName,
      toHost: originalSource.hostName,
      actor,
      restoredHostMode: 'active',
      retiredHostMode: 'readonly',
      upResult,
      mailRowsRestored: restoredSnap.rowCount,
      error: null,
      ledgerPath: lPath,
    };
  } catch (error) {
    const msg = error instanceof Error ? error.message : String(error);
    log('rollback-failed', 'failed', msg);
    return {
      ok: false,
      refused: false,
      runId,
      fromHost: currentTarget.hostName,
      toHost: originalSource.hostName,
      actor,
      restoredHostMode: readHqHostMode(originalSource.rootDir)?.mode ?? 'readonly',
      retiredHostMode: readHqHostMode(currentTarget.rootDir)?.mode ?? 'frozen',
      upResult: null,
      mailRowsRestored: 0,
      error: msg,
      ledgerPath: lPath,
    };
  }
}
