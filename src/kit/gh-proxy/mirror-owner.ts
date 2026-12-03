// Kit gh-proxy · MIRROR-OWNER-ONE (0.4.5 P1 · OCCAM-OPS-REVIEW §6 #2).
// Enforces a single git-mirror writer (`gh-mirror`) across scheduled units and consumer git `url.*.insteadOf` rules,
// retires the 6 legacy mirror writers with reversible rc receipts, verifies `origin` URL preservation under mirror +
// fallback modes, and retires `mirror-guard` only after single-owner + origin-safe invariants hold.
import { mkdirSync, readFileSync, renameSync, statSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { parse } from 'yaml';
import { mirrorHome, readMirrorState, type GitRun, type MirrorState } from './mirror.js';

export type MirrorUnitKind = 'cron' | 'launchd' | 'process' | 'graph';

export interface MirrorWriterRule {
  readonly id: string;
  readonly pattern: string;
  readonly kinds: readonly MirrorUnitKind[];
}

export interface MirrorGuardRule extends MirrorWriterRule {
  readonly retireWhen: 'single_owner_and_origin_safe';
}

export interface MirrorOwnerPolicy {
  readonly schema: 1;
  readonly canonicalOwner: {
    readonly id: string;
    readonly graph: string;
    readonly recipe: string;
    readonly pattern: string;
  };
  readonly legacyWriters: readonly MirrorWriterRule[];
  readonly legacyGuards: readonly MirrorGuardRule[];
}

export interface ScheduledMirrorUnit {
  readonly id: string;
  readonly kind: MirrorUnitKind;
  readonly command: string;
  readonly enabled: boolean;
  readonly lineIndex?: number;
  readonly plistPath?: string;
  readonly pid?: number;
}

export interface MatchedMirrorUnit {
  readonly unit: ScheduledMirrorUnit;
  readonly role: 'canonical' | 'legacy-writer' | 'legacy-guard';
  readonly familyId: string;
}

export interface InsteadOfRule {
  readonly key: string;
  readonly target: string;
  readonly upstream: string;
  readonly owner: 'gh-mirror' | 'legacy';
}

export interface OriginUrlCheck {
  readonly gitDir: string;
  readonly originUrl: string;
  readonly pushUrl: string;
  readonly fetchResolvedUrl: string;
  readonly insteadOfRules: readonly InsteadOfRule[];
  readonly legacyInsteadOfRules: readonly InsteadOfRule[];
  readonly originPreserved: boolean;
  readonly pushPinnedToUpstream: boolean;
  readonly fetchMatchesExpected: boolean;
  readonly singleInsteadOfOwner: boolean;
  readonly safe: boolean;
  readonly errors: readonly string[];
}

export interface MirrorOwnershipAudit {
  readonly canonicalOwner: string;
  readonly canonicalRegistered: boolean;
  readonly canonicalTriggerActive: boolean;
  readonly activeWriters: readonly string[];
  readonly legacyWritersActive: readonly MatchedMirrorUnit[];
  readonly legacyGuardsActive: readonly MatchedMirrorUnit[];
  readonly consumerChecks: readonly OriginUrlCheck[];
  readonly insteadOfWriterCount: number;
  readonly mirrorGuardActive: boolean;
  readonly singleOwner: boolean;
  readonly reasons: readonly string[];
}

export interface RetirementActionReceipt {
  readonly unitId: string;
  readonly familyId: string;
  readonly kind: MirrorUnitKind | 'insteadOf';
  readonly action: string;
  readonly rc: number;
  readonly rollbackCmd: string;
  readonly error?: string;
}

export interface MirrorRetirementReceipt {
  readonly schema: 1;
  readonly at: string;
  readonly canonicalOwner: string;
  readonly retiredCount: number;
  readonly failedCount: number;
  readonly mirrorGuardStopped: boolean;
  readonly actions: readonly RetirementActionReceipt[];
  readonly before: MirrorOwnershipAudit;
  readonly after: MirrorOwnershipAudit;
  readonly singleOwnerAfter: boolean;
  readonly ok: boolean;
}

export interface RetirementPortResult {
  readonly rc: number;
  readonly rollbackCmd: string;
  readonly error?: string;
}

export interface MirrorRetirementPorts {
  readonly disableCron?: (unit: ScheduledMirrorUnit) => RetirementPortResult;
  readonly bootoutLaunchd?: (unit: ScheduledMirrorUnit) => RetirementPortResult;
  readonly stopProcess?: (unit: ScheduledMirrorUnit) => RetirementPortResult;
  readonly disableGraph?: (unit: ScheduledMirrorUnit) => RetirementPortResult;
  readonly unsetLegacyInsteadOf?: (gitDir: string, rule: InsteadOfRule) => RetirementPortResult;
}

export interface AuditMirrorOwnershipOptions {
  readonly stateRoot: string;
  readonly git: GitRun;
  readonly policy: MirrorOwnerPolicy;
  readonly units: readonly ScheduledMirrorUnit[];
  readonly expectedFresh?: boolean;
}

export interface RetireLegacyMirrorWritersOptions extends AuditMirrorOwnershipOptions {
  readonly now?: () => number;
  readonly ports?: MirrorRetirementPorts;
  readonly reloadUnits?: () => readonly ScheduledMirrorUnit[];
  readonly dryRun?: boolean;
  readonly writeReceipt?: boolean;
}

const VALID_KINDS = new Set<MirrorUnitKind>(['cron', 'launchd', 'process', 'graph']);

export const mirrorOwnerPolicyPath = (root = resolve(import.meta.dir, '../../..')): string =>
  join(root, 'graphs', 'policies', 'mirror-owner.yaml');

export const mirrorOwnerReceiptPath = (stateRoot: string): string =>
  join(mirrorHome(stateRoot), 'mirror-owner-receipt.json');

function assertRegex(pattern: unknown, label: string): string {
  if (typeof pattern !== 'string' || pattern.trim().length === 0) {
    throw new Error(`mirror-owner policy: invalid ${label}`);
  }
  // Validate regex compiles cleanly.
  new RegExp(pattern, 'i');
  return pattern;
}

function parseKinds(raw: unknown, label: string): MirrorUnitKind[] {
  if (!Array.isArray(raw) || raw.length === 0) {
    throw new Error(`mirror-owner policy: invalid ${label}`);
  }
  const out: MirrorUnitKind[] = [];
  for (const k of raw) {
    if (typeof k !== 'string' || !VALID_KINDS.has(k as MirrorUnitKind)) {
      throw new Error(`mirror-owner policy: unsupported kind ${String(k)} in ${label}`);
    }
    out.push(k as MirrorUnitKind);
  }
  return out;
}

export function parseMirrorOwnerPolicy(text: string): MirrorOwnerPolicy {
  const v = parse(text) as Record<string, unknown> | null;
  if (!v || v.schema !== 1) throw new Error('mirror-owner policy: schema must be 1');

  const canon = v.canonical_owner as Record<string, unknown> | undefined;
  if (!canon || typeof canon.id !== 'string' || !canon.id.trim() || typeof canon.graph !== 'string' || typeof canon.recipe !== 'string') {
    throw new Error('mirror-owner policy: missing canonical_owner');
  }
  const canonicalPattern = assertRegex(canon.pattern, 'canonical_owner.pattern');

  const rawLegacy = v.legacy_writers;
  if (!Array.isArray(rawLegacy) || rawLegacy.length === 0) {
    throw new Error('mirror-owner policy: legacy_writers must be non-empty');
  }
  const legacyWriters: MirrorWriterRule[] = rawLegacy.map((item, idx) => {
    const r = item as Record<string, unknown> | null;
    if (!r || typeof r.id !== 'string' || !r.id.trim()) {
      throw new Error(`mirror-owner policy: invalid legacy_writers[${idx}].id`);
    }
    return {
      id: r.id.trim(),
      pattern: assertRegex(r.pattern, `legacy_writers[${idx}].pattern`),
      kinds: parseKinds(r.kinds, `legacy_writers[${idx}].kinds`),
    };
  });

  const rawGuards = v.legacy_guards;
  if (!Array.isArray(rawGuards) || rawGuards.length === 0) {
    throw new Error('mirror-owner policy: legacy_guards must be non-empty');
  }
  const legacyGuards: MirrorGuardRule[] = rawGuards.map((item, idx) => {
    const r = item as Record<string, unknown> | null;
    if (!r || typeof r.id !== 'string' || !r.id.trim()) {
      throw new Error(`mirror-owner policy: invalid legacy_guards[${idx}].id`);
    }
    if (r.retire_when !== 'single_owner_and_origin_safe') {
      throw new Error(`mirror-owner policy: invalid legacy_guards[${idx}].retire_when`);
    }
    return {
      id: r.id.trim(),
      pattern: assertRegex(r.pattern, `legacy_guards[${idx}].pattern`),
      kinds: parseKinds(r.kinds, `legacy_guards[${idx}].kinds`),
      retireWhen: 'single_owner_and_origin_safe',
    };
  });

  return {
    schema: 1,
    canonicalOwner: {
      id: canon.id.trim(),
      graph: canon.graph.trim(),
      recipe: canon.recipe.trim(),
      pattern: canonicalPattern,
    },
    legacyWriters,
    legacyGuards,
  };
}

let memo: { path: string; mtimeMs: number; policy: MirrorOwnerPolicy | null } | null = null;

export function liveMirrorOwnerPolicy(path = mirrorOwnerPolicyPath()): MirrorOwnerPolicy | null {
  try {
    const mtimeMs = statSync(path).mtimeMs;
    if (memo && memo.path === path && memo.mtimeMs === mtimeMs) return memo.policy;
    let policy: MirrorOwnerPolicy | null = null;
    try { policy = parseMirrorOwnerPolicy(readFileSync(path, 'utf8')); } catch { policy = null; }
    memo = { path, mtimeMs, policy };
    return policy;
  } catch {
    return null;
  }
}

/** Parse active crontab lines into scheduled units (ignores empty lines, comments, and VAR=val assignments). */
export function parseCrontabUnits(crontabText: string): ScheduledMirrorUnit[] {
  const units: ScheduledMirrorUnit[] = [];
  const lines = crontabText.split('\n');
  for (let i = 0; i < lines.length; i++) {
    const raw = lines[i] ?? '';
    const trimmed = raw.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;
    if (/^[A-Za-z_][A-Za-z0-9_]*=/.test(trimmed)) continue;
    const match = trimmed.match(/^(?:@\S+|\S+\s+\S+\s+\S+\s+\S+\s+\S+)\s+(.+)$/);
    if (!match) continue;
    const command = match[1]!.trim();
    const tagMatch = command.match(/#\s*([A-Za-z0-9._-]+)\s*$/);
    const id = tagMatch ? tagMatch[1]! : `cron-line-${i + 1}`;
    units.push({ id, kind: 'cron', command, enabled: true, lineIndex: i + 1 });
  }
  return units;
}

/** Classify a scheduled unit against the single-owner mirror policy. */
export function classifyMirrorUnit(unit: ScheduledMirrorUnit, policy: MirrorOwnerPolicy): MatchedMirrorUnit | null {
  const haystack = `${unit.id} ${unit.command} ${unit.plistPath ?? ''}`;
  for (const rule of policy.legacyWriters) {
    if (rule.kinds.includes(unit.kind) && new RegExp(rule.pattern, 'i').test(haystack)) {
      return { unit, role: 'legacy-writer', familyId: rule.id };
    }
  }
  for (const guard of policy.legacyGuards) {
    if (guard.kinds.includes(unit.kind) && new RegExp(guard.pattern, 'i').test(haystack)) {
      return { unit, role: 'legacy-guard', familyId: guard.id };
    }
  }
  if (new RegExp(policy.canonicalOwner.pattern, 'i').test(haystack)) {
    return { unit, role: 'canonical', familyId: policy.canonicalOwner.id };
  }
  return null;
}

/** Inspect all `url.*.insteadOf` rules affecting `mirrorState.upstream` on a consumer git dir. */
export function inspectInsteadOfRules(
  git: GitRun,
  gitDir: string,
  mirrorState: Pick<MirrorState, 'mirror' | 'upstream'>,
): InsteadOfRule[] {
  const res = git(['--git-dir', gitDir, 'config', '--get-regexp', '^url\\..*\\.insteadof$']);
  if (res.status !== 0) return [];
  const canonicalKey = `url.${mirrorState.mirror}.insteadOf`.toLowerCase();
  const out: InsteadOfRule[] = [];
  for (const line of res.stdout.split('\n')) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    const match = trimmed.match(/^(\S+)\s+(.+)$/);
    if (!match) continue;
    const key = match[1]!;
    const upstream = match[2]!.trim();
    if (!mirrorState.upstream.startsWith(upstream)) continue;
    const targetMatch = key.match(/^url\.(.+)\.insteadof$/i);
    const target = targetMatch ? targetMatch[1]! : key;
    const isCanonical = key.toLowerCase() === canonicalKey && upstream === mirrorState.upstream;
    out.push({ key, target, upstream, owner: isCanonical ? 'gh-mirror' : 'legacy' });
  }
  return out;
}

/** Verify `origin` URL preservation + push URL pin + single `insteadOf` writer on one consumer repository. */
export function verifyOriginUrlSafe(
  git: GitRun,
  gitDir: string,
  mirrorState: Pick<MirrorState, 'mirror' | 'upstream'>,
  expectedFresh?: boolean,
): OriginUrlCheck {
  const errors: string[] = [];
  const originRes = git(['--git-dir', gitDir, 'config', '--get', 'remote.origin.url']);
  const originUrl = originRes.status === 0 ? originRes.stdout.trim() : '';
  const pushRes = git(['--git-dir', gitDir, 'remote', 'get-url', '--push', 'origin']);
  const pushUrl = pushRes.status === 0 ? pushRes.stdout.trim() : '';
  const fetchRes = git(['--git-dir', gitDir, 'ls-remote', '--get-url', 'origin']);
  const fetchResolvedUrl = fetchRes.status === 0 ? fetchRes.stdout.trim() : '';

  const insteadOfRules = inspectInsteadOfRules(git, gitDir, mirrorState);
  const legacyInsteadOfRules = insteadOfRules.filter(r => r.owner === 'legacy');
  const canonicalRules = insteadOfRules.filter(r => r.owner === 'gh-mirror');

  const originPreserved = originUrl === mirrorState.upstream;
  if (!originPreserved) {
    errors.push(`remote.origin.url drifted: expected ${mirrorState.upstream}, got ${originUrl || '<missing>'}`);
  }
  const pushPinnedToUpstream = pushUrl === mirrorState.upstream;
  if (!pushPinnedToUpstream) {
    errors.push(`origin push URL drifted: expected ${mirrorState.upstream}, got ${pushUrl || '<missing>'}`);
  }
  if (legacyInsteadOfRules.length > 0) {
    errors.push(`legacy url.*.insteadOf rules active (${legacyInsteadOfRules.map(r => r.key).join(', ')})`);
  }
  const singleInsteadOfOwner = legacyInsteadOfRules.length === 0 && canonicalRules.length <= 1;

  let fetchMatchesExpected = true;
  if (expectedFresh === true) {
    fetchMatchesExpected = fetchResolvedUrl === mirrorState.mirror && canonicalRules.length === 1;
    if (!fetchMatchesExpected) {
      errors.push(`fresh mirror fetch expected ${mirrorState.mirror}, got ${fetchResolvedUrl || '<missing>'}`);
    }
  } else if (expectedFresh === false) {
    fetchMatchesExpected = fetchResolvedUrl === mirrorState.upstream && canonicalRules.length === 0;
    if (!fetchMatchesExpected) {
      errors.push(`stale fallback fetch expected ${mirrorState.upstream}, got ${fetchResolvedUrl || '<missing>'}`);
    }
  }

  return {
    gitDir,
    originUrl,
    pushUrl,
    fetchResolvedUrl,
    insteadOfRules,
    legacyInsteadOfRules,
    originPreserved,
    pushPinnedToUpstream,
    fetchMatchesExpected,
    singleInsteadOfOwner,
    safe: errors.length === 0,
    errors,
  };
}

/** Audit scheduled units + registered consumers to verify `gh-mirror` is the sole git-mirror writer. */
export function auditMirrorOwnership(opts: AuditMirrorOwnershipOptions): MirrorOwnershipAudit {
  const state = readMirrorState(opts.stateRoot);
  const enabledUnits = opts.units.filter(u => u.enabled);
  const canonicalMatches: MatchedMirrorUnit[] = [];
  const legacyWritersActive: MatchedMirrorUnit[] = [];
  const legacyGuardsActive: MatchedMirrorUnit[] = [];

  for (const unit of enabledUnits) {
    const matched = classifyMirrorUnit(unit, opts.policy);
    if (!matched) continue;
    if (matched.role === 'canonical') canonicalMatches.push(matched);
    else if (matched.role === 'legacy-writer') legacyWritersActive.push(matched);
    else legacyGuardsActive.push(matched);
  }

  const canonicalRegistered = state !== null;
  const canonicalTriggerActive = canonicalMatches.length > 0;
  const activeWriterIds = new Set<string>();
  if (canonicalRegistered || canonicalTriggerActive) activeWriterIds.add(opts.policy.canonicalOwner.id);
  for (const m of legacyWritersActive) activeWriterIds.add(m.unit.id);

  const expectedFresh = opts.expectedFresh ?? (state ? !state.fallback : undefined);
  const consumerChecks: OriginUrlCheck[] = state
    ? state.consumers.map(gitDir => verifyOriginUrlSafe(opts.git, gitDir, state, expectedFresh))
    : [];

  const insteadOfOwners = new Set<string>();
  for (const check of consumerChecks) {
    for (const rule of check.insteadOfRules) {
      insteadOfOwners.add(rule.owner === 'gh-mirror' ? opts.policy.canonicalOwner.id : `legacy:${rule.key}`);
    }
  }
  const insteadOfWriterCount = insteadOfOwners.size;

  const reasons: string[] = [];
  if (!canonicalRegistered) reasons.push('gh-mirror state not registered');
  if (!canonicalTriggerActive) reasons.push('canonical gh-mirror scheduled trigger not active');
  if (legacyWritersActive.length > 0) {
    reasons.push(`legacy mirror writers still active: ${legacyWritersActive.map(m => m.unit.id).join(', ')}`);
  }
  if (legacyGuardsActive.length > 0) {
    reasons.push(`legacy guard still active: ${legacyGuardsActive.map(m => m.unit.id).join(', ')}`);
  }
  for (const check of consumerChecks) {
    if (!check.safe) {
      reasons.push(`consumer ${check.gitDir}: ${check.errors.join('; ')}`);
    }
  }

  const singleOwner = reasons.length === 0;
  return {
    canonicalOwner: opts.policy.canonicalOwner.id,
    canonicalRegistered,
    canonicalTriggerActive,
    activeWriters: [...activeWriterIds],
    legacyWritersActive,
    legacyGuardsActive,
    consumerChecks,
    insteadOfWriterCount,
    mirrorGuardActive: legacyGuardsActive.length > 0,
    singleOwner,
    reasons,
  };
}

function writeJsonAtomic(path: string, value: unknown): void {
  mkdirSync(join(path, '..'), { recursive: true });
  const tmp = `${path}.${process.pid}.${Math.floor(Math.random() * 1e9)}.tmp`;
  writeFileSync(tmp, `${JSON.stringify(value, null, 1)}\n`);
  renameSync(tmp, path);
}

function defaultUnsetLegacyInsteadOf(git: GitRun): (gitDir: string, rule: InsteadOfRule) => RetirementPortResult {
  return (gitDir, rule) => {
    const r = git(['--git-dir', gitDir, 'config', '--fixed-value', '--unset-all', rule.key, rule.upstream]);
    return {
      rc: r.status,
      rollbackCmd: `git --git-dir '${gitDir}' config --add '${rule.key}' '${rule.upstream}'`,
      ...(r.status !== 0 ? { error: r.stderr.trim() || `git config unset rc=${r.status}` } : {}),
    };
  };
}

function executeUnitRetirement(
  matched: MatchedMirrorUnit,
  ports: MirrorRetirementPorts,
  dryRun: boolean,
): RetirementActionReceipt {
  const { unit, familyId } = matched;
  if (dryRun) {
    return {
      unitId: unit.id,
      familyId,
      kind: unit.kind,
      action: `dry-run:retire-${unit.kind}`,
      rc: 0,
      rollbackCmd: `re-enable ${unit.kind} ${unit.id}`,
    };
  }
  const fn =
    unit.kind === 'cron' ? ports.disableCron
      : unit.kind === 'launchd' ? ports.bootoutLaunchd
        : unit.kind === 'process' ? ports.stopProcess
          : ports.disableGraph;
  if (!fn) {
    return {
      unitId: unit.id,
      familyId,
      kind: unit.kind,
      action: `retire-${unit.kind}`,
      rc: 1,
      rollbackCmd: '',
      error: `no retirement port wired for kind=${unit.kind}`,
    };
  }
  const res = fn(unit);
  return {
    unitId: unit.id,
    familyId,
    kind: unit.kind,
    action: unit.kind === 'launchd' ? 'launchctl-bootout' : unit.kind === 'cron' ? 'cron-disable' : unit.kind === 'process' ? 'process-stop' : 'graph-disable',
    rc: res.rc,
    rollbackCmd: res.rollbackCmd,
    ...(res.error ? { error: res.error } : {}),
  };
}

/**
 * Retire all legacy mirror writers + conflicting legacy `url.*.insteadOf` rules, then stop `mirror-guard`
 * ONLY when every legacy writer is retired and every registered consumer passes `verifyOriginUrlSafe`.
 */
export function retireLegacyMirrorWriters(opts: RetireLegacyMirrorWritersOptions): MirrorRetirementReceipt {
  const nowMs = (opts.now ?? Date.now)();
  const dryRun = opts.dryRun === true;
  const ports: MirrorRetirementPorts = {
    ...opts.ports,
    unsetLegacyInsteadOf: opts.ports?.unsetLegacyInsteadOf ?? defaultUnsetLegacyInsteadOf(opts.git),
  };

  const before = auditMirrorOwnership(opts);
  const actions: RetirementActionReceipt[] = [];
  const retiredUnitIds = new Set<string>();

  // Step 1: Retire every active legacy mirror writer (cron / launchd / graph).
  for (const matched of before.legacyWritersActive) {
    const rec = executeUnitRetirement(matched, ports, dryRun);
    actions.push(rec);
    if (rec.rc === 0) retiredUnitIds.add(matched.unit.id);
  }

  // Step 2: Remove every conflicting legacy `url.*.insteadOf` rule on consumers (never touch `gh-mirror`'s own rule).
  for (const check of before.consumerChecks) {
    for (const rule of check.legacyInsteadOfRules) {
      if (dryRun) {
        actions.push({
          unitId: `${check.gitDir}:${rule.key}`,
          familyId: 'legacy-insteadof',
          kind: 'insteadOf',
          action: 'dry-run:unset-legacy-insteadof',
          rc: 0,
          rollbackCmd: `git --git-dir '${check.gitDir}' config --add '${rule.key}' '${rule.upstream}'`,
        });
      } else {
        const res = ports.unsetLegacyInsteadOf!(check.gitDir, rule);
        actions.push({
          unitId: `${check.gitDir}:${rule.key}`,
          familyId: 'legacy-insteadof',
          kind: 'insteadOf',
          action: 'git-config-unset-legacy-insteadof',
          rc: res.rc,
          rollbackCmd: res.rollbackCmd,
          ...(res.error ? { error: res.error } : {}),
        });
      }
    }
  }

  // Step 3: Check pre-guard-stop invariants: fail closed — keep `mirror-guard` running if ANY writer retirement failed
  // or ANY consumer still has an unsafe origin URL!
  const midUnits = opts.reloadUnits
    ? opts.reloadUnits()
    : opts.units.map(u => (retiredUnitIds.has(u.id) ? { ...u, enabled: false } : u));
  const mid = auditMirrorOwnership({ ...opts, units: midUnits });
  const writerRetireFailed = actions.some(a => a.rc !== 0);
  const consumersAllSafe = mid.consumerChecks.every(c => c.originPreserved && c.pushPinnedToUpstream && c.singleInsteadOfOwner);
  const canStopGuards = !writerRetireFailed && mid.canonicalRegistered && mid.canonicalTriggerActive && mid.legacyWritersActive.length === 0 && consumersAllSafe;

  let mirrorGuardStopped = before.legacyGuardsActive.length === 0;
  if (before.legacyGuardsActive.length > 0 && canStopGuards) {
    let allStopped = true;
    for (const guard of before.legacyGuardsActive) {
      const rec = executeUnitRetirement(guard, ports, dryRun);
      actions.push(rec);
      if (rec.rc === 0) retiredUnitIds.add(guard.unit.id);
      else allStopped = false;
    }
    mirrorGuardStopped = allStopped;
  }

  const afterUnits = opts.reloadUnits
    ? opts.reloadUnits()
    : opts.units.map(u => (retiredUnitIds.has(u.id) ? { ...u, enabled: false } : u));
  const after = auditMirrorOwnership({ ...opts, units: afterUnits });

  const retiredCount = actions.filter(a => a.rc === 0).length;
  const failedCount = actions.filter(a => a.rc !== 0).length;
  const receipt: MirrorRetirementReceipt = {
    schema: 1,
    at: new Date(nowMs).toISOString(),
    canonicalOwner: opts.policy.canonicalOwner.id,
    retiredCount,
    failedCount,
    mirrorGuardStopped,
    actions,
    before,
    after,
    singleOwnerAfter: after.singleOwner,
    ok: failedCount === 0 && after.singleOwner && mirrorGuardStopped,
  };

  if (opts.writeReceipt !== false && !dryRun) {
    const existing = readMirrorOwnerReceipt(opts.stateRoot);
    // Idempotence: a no-op green re-run (nothing left to retire) must not clobber the receipt of
    // the run that actually retired the writers — e.g. after a process restart the persisted
    // receipt stays the audit trail of record.
    const isNoOpGreen = actions.length === 0 && failedCount === 0 && after.singleOwner && mirrorGuardStopped;
    if (!(isNoOpGreen && existing?.ok === true)) {
      writeJsonAtomic(mirrorOwnerReceiptPath(opts.stateRoot), receipt);
    }
  }
  return receipt;
}

export function readMirrorOwnerReceipt(stateRoot: string): MirrorRetirementReceipt | null {
  try {
    const parsed = JSON.parse(readFileSync(mirrorOwnerReceiptPath(stateRoot), 'utf8')) as Partial<MirrorRetirementReceipt>;
    if (parsed.schema !== 1 || typeof parsed.canonicalOwner !== 'string' || !Array.isArray(parsed.actions)) return null;
    return parsed as MirrorRetirementReceipt;
  } catch {
    return null;
  }
}
