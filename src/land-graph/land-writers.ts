// Land graph · LAND-WRITERS-ONE (0.4.5 P1 · OCCAM-OPS-REVIEW §6 #4).
// Enforces a single landing writer (`land-graph`) across scheduled triggers, launchd units, crontab, and processes,
// retires the 7 legacy landing writers with reversible rc receipts only after `land-graph` is live, and verifies that
// hourly landing throughput does not regress against baseline or policy floor.
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import { parse } from 'yaml';
import { HOUR_MS, inWindow } from '../kit/kpi/index.js';
import { listOpsWork } from '../kit/ops-work/index.js';
import { stewardHome } from '../land-steward/memory.js';
import { listTriggers, openTriggerRegistry, readTriggerDecl } from '../loops/trigger-registry.js';
import { landHome, readLedger } from './land-graph.js';
import { landedTimestamp } from './metrics.js';

export type LandWriterKind = 'launchd' | 'cron' | 'trigger' | 'process' | 'script';

export interface LegacyLandWriterRule {
  readonly id: string;
  readonly label: string;
  readonly scriptPath: string | null;
  readonly pattern: string;
  readonly kinds: readonly LandWriterKind[];
}

export interface LandWritersPolicy {
  readonly schema: 1;
  readonly canonicalOwner: {
    readonly id: string;
    readonly graph: string;
    readonly agentCard: string;
    readonly recipe: string;
    readonly pattern: string;
  };
  readonly throughputGuard: {
    readonly minLandsPerHour: number;
    readonly maxDropRatio: number;
  };
  readonly legacyWriters: readonly LegacyLandWriterRule[];
}

export interface ScheduledLandWriterUnit {
  readonly id: string;
  readonly kind: LandWriterKind;
  readonly command: string;
  readonly enabled: boolean;
  readonly lineIndex?: number;
  readonly plistPath?: string;
  readonly pid?: number;
}

export interface MatchedLandWriterUnit {
  readonly unit: ScheduledLandWriterUnit;
  readonly role: 'canonical' | 'legacy-writer';
  readonly familyId: string;
}

export interface LandThroughputReport {
  readonly landsPerHour: number | null;
  readonly landsToday: number | null;
  readonly landableRatio: number | null;
  readonly baselineLandsPerHour: number | null;
  readonly minAllowedLandsPerHour: number | null;
  readonly targetLandsPerHour: number;
  readonly meetsTargetFloor: boolean;
  readonly nonRegressing: boolean;
  readonly source: 'last-tick' | 'ledger' | 'none';
  readonly error?: string;
}

export interface LandWritersAudit {
  readonly canonicalOwner: string;
  readonly canonicalRegistered: boolean;
  readonly canonicalTriggerActive: boolean;
  readonly canonicalAbsorbsCronFeed: boolean;
  readonly canonicalReplacesCount: number;
  readonly activeWriters: readonly string[];
  readonly activeWriterCount: number;
  readonly legacyWritersActive: readonly MatchedLandWriterUnit[];
  readonly throughput: LandThroughputReport;
  readonly singleWriter: boolean;
  readonly ready: boolean;
  readonly reasons: readonly string[];
}

export interface LandWriterRetirementReceiptEntry {
  readonly unitId: string;
  readonly familyId: string;
  readonly kind: LandWriterKind;
  readonly action: string;
  readonly rc: number;
  readonly rollbackCmd: string;
  readonly error?: string;
}

export interface LandWritersReceipt {
  readonly schema: 1;
  readonly at: string;
  readonly actor: string;
  readonly canonicalOwner: string;
  readonly baselineLandsPerHour: number | null;
  readonly preActiveWriters: readonly string[];
  readonly postActiveWriters: readonly string[];
  readonly retired: readonly LandWriterRetirementReceiptEntry[];
  readonly postThroughput: LandThroughputReport;
  readonly singleWriter: boolean;
  readonly ok: boolean;
  readonly error?: string;
}

export const LAND_WRITERS_POLICY_REL = 'graphs/policies/land-writers.yaml';
const DEFAULT_REPO_ROOT = resolve(import.meta.dir, '../..');

const rec = (v: unknown): Record<string, unknown> => (v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : {});
const VALID_KINDS = new Set<LandWriterKind>(['launchd', 'cron', 'trigger', 'process', 'script']);

function reqStr(obj: Record<string, unknown>, key: string, ctx: string): string {
  const v = obj[key];
  if (typeof v !== 'string' || !v.trim()) throw new Error(`land-writers policy: ${ctx}.${key} must be a non-empty string`);
  return v.trim();
}

function reqKinds(v: unknown, ctx: string): LandWriterKind[] {
  if (!Array.isArray(v) || v.length === 0) throw new Error(`land-writers policy: ${ctx}.kinds must be a non-empty list`);
  return v.map((k) => {
    if (typeof k !== 'string' || !VALID_KINDS.has(k as LandWriterKind)) throw new Error(`land-writers policy: invalid kind ${String(k)} in ${ctx}`);
    return k as LandWriterKind;
  });
}

function validateRegex(pattern: string, ctx: string): string {
  try { new RegExp(pattern, 'i'); return pattern; } catch (e) { throw new Error(`land-writers policy: invalid regex in ${ctx}: ${String(e)}`); }
}

export function parseLandWritersPolicy(rawYaml: string): LandWritersPolicy {
  const doc = rec(parse(rawYaml));
  if (doc.schema !== 1) throw new Error('land-writers policy: schema must be 1');
  const co = rec(doc.canonical_owner);
  const tg = rec(doc.throughput_guard);
  const minLands = tg.min_lands_per_hour;
  const maxDrop = tg.max_drop_ratio;
  if (typeof minLands !== 'number' || !Number.isFinite(minLands) || minLands < 0) throw new Error('land-writers policy: throughput_guard.min_lands_per_hour must be >= 0');
  if (typeof maxDrop !== 'number' || !Number.isFinite(maxDrop) || maxDrop < 0 || maxDrop > 1) throw new Error('land-writers policy: throughput_guard.max_drop_ratio must be in [0, 1]');
  if (!Array.isArray(doc.legacy_writers) || doc.legacy_writers.length === 0) throw new Error('land-writers policy: legacy_writers must be non-empty');
  const legacyWriters: LegacyLandWriterRule[] = doc.legacy_writers.map((item, idx) => {
    const r = rec(item);
    const ctx = `legacy_writers[${idx}]`;
    const sp = r.script_path;
    if (sp !== null && sp !== undefined && typeof sp !== 'string') throw new Error(`land-writers policy: ${ctx}.script_path must be string or null`);
    return {
      id: reqStr(r, 'id', ctx),
      label: reqStr(r, 'label', ctx),
      scriptPath: typeof sp === 'string' ? sp.trim() : null,
      pattern: validateRegex(reqStr(r, 'pattern', ctx), `${ctx}.pattern`),
      kinds: reqKinds(r.kinds, ctx),
    };
  });
  return {
    schema: 1,
    canonicalOwner: {
      id: reqStr(co, 'id', 'canonical_owner'),
      graph: reqStr(co, 'graph', 'canonical_owner'),
      agentCard: reqStr(co, 'agent_card', 'canonical_owner'),
      recipe: reqStr(co, 'recipe', 'canonical_owner'),
      pattern: validateRegex(reqStr(co, 'pattern', 'canonical_owner'), 'canonical_owner.pattern'),
    },
    throughputGuard: { minLandsPerHour: minLands, maxDropRatio: maxDrop },
    legacyWriters,
  };
}

export function liveLandWritersPolicy(repoRoot = resolve(import.meta.dir, '../..')): LandWritersPolicy {
  return parseLandWritersPolicy(readFileSync(join(repoRoot, LAND_WRITERS_POLICY_REL), 'utf8'));
}

export function classifyLandWriterUnit(unit: ScheduledLandWriterUnit, policy: LandWritersPolicy): MatchedLandWriterUnit | null {
  const hay = `${unit.id} ${unit.command} ${unit.plistPath ?? ''}`;
  for (const rule of policy.legacyWriters) {
    if (!rule.kinds.includes(unit.kind)) continue;
    if (new RegExp(rule.pattern, 'i').test(hay)) return { unit, role: 'legacy-writer', familyId: rule.id };
  }
  if (new RegExp(policy.canonicalOwner.pattern, 'i').test(hay)) {
    return { unit, role: 'canonical', familyId: policy.canonicalOwner.id };
  }
  return null;
}

export function inspectLandThroughput(
  stateRoot: string,
  policy: LandWritersPolicy,
  opts: { nowMs?: number; baselineLandsPerHour?: number | null } = {},
): LandThroughputReport {
  const nowMs = opts.nowMs ?? Date.now();
  const baseline = opts.baselineLandsPerHour ?? null;
  const minAllowed = baseline !== null && baseline > 0 ? Math.max(0, baseline * (1 - policy.throughputGuard.maxDropRatio)) : null;

  for (const dir of [landHome(stateRoot), stewardHome(stateRoot)]) {
    const tickPath = join(dir, 'last-tick.json');
    if (!existsSync(tickPath)) continue;
    try {
      const parsed = JSON.parse(readFileSync(tickPath, 'utf8')) as {
        kpi?: { landsLastHour?: unknown; landsToday?: unknown; landableRatio?: unknown };
        landsLastHour?: unknown;
      };
      const kpi = parsed.kpi ?? parsed;
      const landsPerHour = typeof kpi.landsLastHour === 'number' && Number.isFinite(kpi.landsLastHour) ? kpi.landsLastHour : null;
      const landsToday = typeof parsed.kpi?.landsToday === 'number' ? parsed.kpi.landsToday : null;
      const landableRatio = typeof parsed.kpi?.landableRatio === 'number' ? parsed.kpi.landableRatio : null;
      if (landsPerHour !== null) {
        const nonRegressing = minAllowed === null ? true : landsPerHour >= minAllowed;
        return {
          landsPerHour,
          landsToday,
          landableRatio,
          baselineLandsPerHour: baseline,
          minAllowedLandsPerHour: minAllowed,
          targetLandsPerHour: policy.throughputGuard.minLandsPerHour,
          meetsTargetFloor: landsPerHour >= policy.throughputGuard.minLandsPerHour,
          nonRegressing,
          source: 'last-tick',
        };
      }
    } catch (e) {
      return {
        landsPerHour: null, landsToday: null, landableRatio: null,
        baselineLandsPerHour: baseline, minAllowedLandsPerHour: minAllowed,
        targetLandsPerHour: policy.throughputGuard.minLandsPerHour,
        meetsTargetFloor: false, nonRegressing: false, source: 'none',
        error: `unreadable last-tick.json: ${String(e)}`,
      };
    }
  }

  const rows = readLedger(stateRoot).filter((r) => !r.synthetic && r.event === 'landed');
  if (rows.length > 0) {
    const seen = new Map<number, string>();
    for (const r of rows) {
      const ts = landedTimestamp(r);
      const ms = Date.parse(ts);
      if (!Number.isFinite(ms)) continue;
      const prev = seen.get(r.pr);
      if (prev === undefined || ms < Date.parse(prev)) seen.set(r.pr, ts);
    }
    const landsPerHour = [...seen.values()].filter((ts) => inWindow(ts, nowMs, HOUR_MS)).length;
    const midnight = new Date(nowMs);
    midnight.setHours(0, 0, 0, 0);
    const landsToday = [...seen.values()].filter((ts) => {
      const ms = Date.parse(ts);
      return Number.isFinite(ms) && ms >= midnight.getTime() && ms <= nowMs;
    }).length;
    const nonRegressing = minAllowed === null ? true : landsPerHour >= minAllowed;
    return {
      landsPerHour,
      landsToday,
      landableRatio: null,
      baselineLandsPerHour: baseline,
      minAllowedLandsPerHour: minAllowed,
      targetLandsPerHour: policy.throughputGuard.minLandsPerHour,
      meetsTargetFloor: landsPerHour >= policy.throughputGuard.minLandsPerHour,
      nonRegressing,
      source: 'ledger',
    };
  }

  return {
    landsPerHour: null, landsToday: null, landableRatio: null,
    baselineLandsPerHour: baseline, minAllowedLandsPerHour: minAllowed,
    targetLandsPerHour: policy.throughputGuard.minLandsPerHour,
    meetsTargetFloor: false,
    nonRegressing: baseline === null || baseline === 0,
    source: 'none',
  };
}

export function auditLandWriters(input: {
  readonly policy: LandWritersPolicy;
  readonly stateRoot: string;
  readonly repoRoot?: string;
  readonly scheduledUnits: readonly ScheduledLandWriterUnit[];
  readonly canonicalRegistered: boolean;
  readonly canonicalTriggerActive: boolean;
  readonly canonicalAbsorbsCronFeed?: boolean;
  readonly canonicalReplacesCount?: number;
  readonly baselineLandsPerHour?: number | null;
  readonly nowMs?: number;
}): LandWritersAudit {
  const { policy } = input;
  const legacyWritersActive: MatchedLandWriterUnit[] = [];
  for (const unit of input.scheduledUnits) {
    if (!unit.enabled) continue;
    const m = classifyLandWriterUnit(unit, policy);
    if (m?.role === 'legacy-writer') legacyWritersActive.push(m);
  }
  const activeWriters: string[] = [];
  if (input.canonicalRegistered && input.canonicalTriggerActive) activeWriters.push(policy.canonicalOwner.id);
  for (const m of legacyWritersActive) {
    if (!activeWriters.includes(m.familyId)) activeWriters.push(m.familyId);
  }

  const repoRoot = input.repoRoot ?? DEFAULT_REPO_ROOT;
  let absorbsCronFeed = input.canonicalAbsorbsCronFeed;
  let replacesCount = input.canonicalReplacesCount;
  if (absorbsCronFeed === undefined || replacesCount === undefined) {
    try {
      const decl = readTriggerDecl(policy.canonicalOwner.graph, repoRoot);
      absorbsCronFeed ??= (decl.absorbs ?? []).includes('cron-land-feed-a38f');
      const opsEntry = listOpsWork(repoRoot).find((e) => e.graphId === policy.canonicalOwner.id);
      replacesCount ??= opsEntry?.header.replaces.length ?? 0;
    } catch {
      absorbsCronFeed ??= false;
      replacesCount ??= 0;
    }
  }

  const throughput = inspectLandThroughput(input.stateRoot, policy, {
    nowMs: input.nowMs,
    baselineLandsPerHour: input.baselineLandsPerHour,
  });

  const reasons: string[] = [];
  if (!input.canonicalRegistered) reasons.push(`canonical trigger ${policy.canonicalOwner.id} is not registered`);
  if (!input.canonicalTriggerActive) reasons.push(`canonical trigger ${policy.canonicalOwner.id} is not active`);
  if (legacyWritersActive.length > 0) {
    reasons.push(`legacy landing writers active: ${legacyWritersActive.map((m) => `${m.familyId}(${m.unit.kind}:${m.unit.id})`).join(', ')}`);
  }
  if (!throughput.nonRegressing) {
    reasons.push(throughput.error ?? `throughput regression: ${throughput.landsPerHour ?? 'null'}/h < floor ${throughput.minAllowedLandsPerHour}/h`);
  }

  const singleWriter =
    input.canonicalRegistered &&
    input.canonicalTriggerActive &&
    legacyWritersActive.length === 0 &&
    activeWriters.length === 1 &&
    activeWriters[0] === policy.canonicalOwner.id;

  return {
    canonicalOwner: policy.canonicalOwner.id,
    canonicalRegistered: input.canonicalRegistered,
    canonicalTriggerActive: input.canonicalTriggerActive,
    canonicalAbsorbsCronFeed: absorbsCronFeed ?? false,
    canonicalReplacesCount: replacesCount ?? 0,
    activeWriters,
    activeWriterCount: activeWriters.length,
    legacyWritersActive,
    throughput,
    singleWriter,
    ready: singleWriter && throughput.nonRegressing,
    reasons,
  };
}

export type RetireLandWriterPort = (match: MatchedLandWriterUnit) => LandWriterRetirementReceiptEntry;

function atomicWriteJson(filePath: string, value: unknown): void {
  mkdirSync(resolve(filePath, '..'), { recursive: true });
  const tmp = `${filePath}.${process.pid}.${Date.now()}.tmp`;
  writeFileSync(tmp, `${JSON.stringify(value, null, 2)}\n`, 'utf8');
  renameSync(tmp, filePath);
}

export function landWritersReceiptPath(stateRoot: string): string {
  return join(landHome(stateRoot), 'land-writers-receipt.json');
}

export function retireLegacyLandWriters(input: {
  readonly policy: LandWritersPolicy;
  readonly stateRoot: string;
  readonly repoRoot?: string;
  readonly actor: string;
  readonly nowIso?: string;
  readonly nowMs?: number;
  readonly baselineLandsPerHour?: number | null;
  readonly canonicalRegistered: boolean;
  readonly canonicalTriggerActive: boolean;
  readonly readUnits: () => readonly ScheduledLandWriterUnit[];
  readonly retireUnit: RetireLandWriterPort;
}): {
  readonly ok: boolean;
  readonly receiptPath: string;
  readonly receipt: LandWritersReceipt;
  readonly postAudit: LandWritersAudit;
  readonly error?: string;
} {
  const nowIso = input.nowIso ?? new Date(input.nowMs ?? Date.now()).toISOString();
  const receiptPath = landWritersReceiptPath(input.stateRoot);
  const preAudit = auditLandWriters({
    policy: input.policy,
    stateRoot: input.stateRoot,
    repoRoot: input.repoRoot,
    scheduledUnits: input.readUnits(),
    canonicalRegistered: input.canonicalRegistered,
    canonicalTriggerActive: input.canonicalTriggerActive,
    baselineLandsPerHour: input.baselineLandsPerHour,
    nowMs: input.nowMs,
  });

  if (!input.canonicalRegistered || !input.canonicalTriggerActive) {
    const error = `refusing retirement: canonical writer ${input.policy.canonicalOwner.id} is not registered+active`;
    const receipt: LandWritersReceipt = {
      schema: 1, at: nowIso, actor: input.actor, canonicalOwner: input.policy.canonicalOwner.id,
      baselineLandsPerHour: input.baselineLandsPerHour ?? null,
      preActiveWriters: preAudit.activeWriters, postActiveWriters: preAudit.activeWriters,
      retired: [], postThroughput: preAudit.throughput, singleWriter: false, ok: false, error,
    };
    atomicWriteJson(receiptPath, receipt);
    return { ok: false, receiptPath, receipt, postAudit: preAudit, error };
  }

  if (!preAudit.throughput.nonRegressing) {
    const error = preAudit.throughput.error ?? `refusing retirement: pre-cutover throughput regression (${preAudit.throughput.landsPerHour ?? 'null'}/h)`;
    const receipt: LandWritersReceipt = {
      schema: 1, at: nowIso, actor: input.actor, canonicalOwner: input.policy.canonicalOwner.id,
      baselineLandsPerHour: input.baselineLandsPerHour ?? null,
      preActiveWriters: preAudit.activeWriters, postActiveWriters: preAudit.activeWriters,
      retired: [], postThroughput: preAudit.throughput, singleWriter: false, ok: false, error,
    };
    atomicWriteJson(receiptPath, receipt);
    return { ok: false, receiptPath, receipt, postAudit: preAudit, error };
  }

  const retired: LandWriterRetirementReceiptEntry[] = [];
  let failureError: string | undefined;
  for (const match of preAudit.legacyWritersActive) {
    const entry = input.retireUnit(match);
    retired.push(entry);
    if (entry.rc !== 0) {
      failureError = `retire ${match.unit.id} (${match.unit.kind}) failed with rc=${entry.rc}${entry.error ? `: ${entry.error}` : ''}`;
      break;
    }
  }

  const postAudit = auditLandWriters({
    policy: input.policy,
    stateRoot: input.stateRoot,
    repoRoot: input.repoRoot,
    scheduledUnits: input.readUnits(),
    canonicalRegistered: input.canonicalRegistered,
    canonicalTriggerActive: input.canonicalTriggerActive,
    baselineLandsPerHour: input.baselineLandsPerHour,
    nowMs: input.nowMs,
  });

  if (!failureError && !postAudit.ready) {
    failureError = postAudit.reasons.join('; ') || 'post-retirement single-writer invariant failed';
  }

  const ok = !failureError && postAudit.ready && retired.every((r) => r.rc === 0);
  const receipt: LandWritersReceipt = {
    schema: 1,
    at: nowIso,
    actor: input.actor,
    canonicalOwner: input.policy.canonicalOwner.id,
    baselineLandsPerHour: input.baselineLandsPerHour ?? null,
    preActiveWriters: preAudit.activeWriters,
    postActiveWriters: postAudit.activeWriters,
    retired,
    postThroughput: postAudit.throughput,
    singleWriter: postAudit.singleWriter,
    ok,
    ...(failureError ? { error: failureError } : {}),
  };
  atomicWriteJson(receiptPath, receipt);
  return { ok, receiptPath, receipt, postAudit, ...(failureError ? { error: failureError } : {}) };
}

function triggerRollbackLabel(unitId: string): string {
  return `restore trigger seat-state/OPS/triggers/${unitId}.yaml`;
}

export function readLiveLandWriterUnits(stateRoot: string, policy: LandWritersPolicy, home = homedir()): {
  readonly canonicalRegistered: boolean;
  readonly canonicalTriggerActive: boolean;
  readonly scheduledUnits: ScheduledLandWriterUnit[];
} {
  const units: ScheduledLandWriterUnit[] = [];
  let canonicalRegistered = false;
  let canonicalTriggerActive = false;

  try {
    const db = openTriggerRegistry(stateRoot);
    try {
      for (const row of listTriggers(db)) {
        if (row.graphId === policy.canonicalOwner.id) {
          canonicalRegistered = row.stage !== 'retired';
          canonicalTriggerActive = row.stage === 'live';
        }
        units.push({
          id: row.graphId,
          kind: 'trigger',
          command: row.graphId,
          enabled: row.stage !== 'retired',
        });
      }
    } finally {
      db.close();
    }
  } catch { /* unreadable trigger registry stays false (fail-closed) */ }

  let loadedLaunchdLabels = new Set<string>();
  try {
    const out = execFileSync('launchctl', ['list'], { encoding: 'utf8', timeout: 10_000 });
    loadedLaunchdLabels = new Set(out.split('\n').map((l) => l.trim().split(/\s+/).at(-1) ?? '').filter(Boolean));
  } catch { /* ignore on non-macOS or unavailable launchctl */ }

  const launchDir = join(home, 'Library', 'LaunchAgents');
  if (existsSync(launchDir)) {
    for (const file of readdirSync(launchDir)) {
      if (!file.endsWith('.plist')) continue;
      const plistPath = join(launchDir, file);
      const id = file.slice(0, -'.plist'.length);
      try {
        const xml = execFileSync('plutil', ['-convert', 'json', '-o', '-', plistPath], { encoding: 'utf8', timeout: 10_000 });
        const parsed = JSON.parse(xml) as { Label?: string; ProgramArguments?: string[]; Program?: string };
        const label = parsed.Label ?? id;
        const command = parsed.ProgramArguments?.join(' ') ?? parsed.Program ?? '';
        units.push({ id: label, kind: 'launchd', command, enabled: loadedLaunchdLabels.has(label), plistPath });
      } catch { /* skip unreadable plist */ }
    }
  }

  try {
    const cron = execFileSync('crontab', ['-l'], { encoding: 'utf8', timeout: 10_000 });
    cron.split('\n').forEach((raw, idx) => {
      const line = raw.trim();
      if (!line || line.startsWith('#')) return;
      units.push({ id: `cron-line-${idx + 1}`, kind: 'cron', command: line, enabled: true, lineIndex: idx });
    });
  } catch { /* no crontab */ }

  try {
    const ps = execFileSync('ps', ['-axo', 'pid=,command='], { encoding: 'utf8', timeout: 10_000 });
    for (const raw of ps.split('\n')) {
      const m = /^\s*(\d+)\s+(.+)$/u.exec(raw);
      if (!m) continue;
      const pid = Number(m[1]);
      if (pid === process.pid) continue;
      units.push({ id: `pid-${pid}`, kind: 'process', command: m[2]!.trim(), enabled: true, pid });
    }
  } catch { /* ignore ps error */ }

  return { canonicalRegistered, canonicalTriggerActive, scheduledUnits: units };
}

export function retireLiveLandUnit(match: MatchedLandWriterUnit, stateRoot: string): LandWriterRetirementReceiptEntry {
  const { unit, familyId } = match;
  const uid = typeof process.getuid === 'function' ? process.getuid() : 501;
  if (unit.kind === 'launchd' && unit.plistPath) {
    const rollbackCmd = `launchctl bootstrap gui/${uid} ${unit.plistPath}`;
    try {
      execFileSync('launchctl', ['bootout', `gui/${uid}`, unit.plistPath], { encoding: 'utf8', timeout: 15_000 });
      return { unitId: unit.id, familyId, kind: 'launchd', action: `launchctl bootout gui/${uid} ${unit.plistPath}`, rc: 0, rollbackCmd };
    } catch (e) {
      return { unitId: unit.id, familyId, kind: 'launchd', action: `launchctl bootout gui/${uid} ${unit.plistPath}`, rc: 1, rollbackCmd, error: String(e) };
    }
  }
  if (unit.kind === 'trigger') {
    const rollbackCmd = triggerRollbackLabel(unit.id);
    try {
      const db = openTriggerRegistry(stateRoot);
      try {
        db.query("UPDATE graph_trigger_registry SET stage = 'retired', updated_at = ? WHERE graph_id = ?").run(new Date().toISOString(), unit.id);
      } finally {
        db.close();
      }
      return { unitId: unit.id, familyId, kind: 'trigger', action: `retire trigger ${unit.id}`, rc: 0, rollbackCmd };
    } catch (e) {
      return { unitId: unit.id, familyId, kind: 'trigger', action: `retire trigger ${unit.id}`, rc: 1, rollbackCmd, error: String(e) };
    }
  }
  return {
    unitId: unit.id,
    familyId,
    kind: unit.kind,
    action: `manual-${unit.kind}-retirement-required`,
    rc: 2,
    rollbackCmd: `# no automatic mutation for ${unit.kind}:${unit.id}`,
    error: `unsupported automatic mutation for ${unit.kind}:${unit.id} — requires explicit host step`,
  };
}
