// INCIDENT-MODE (0.4.6 P1 · OP):
// Codified emergency incident mode: open/close, single commander designation, steward priority cell routing,
// info-mail batching (while keeping alert/P0/crown-directive unfolded), land/rail freeze with emergency-repair
// override, 10-minute status report cadence (status / next action / ETA), and mandatory closure retrospective.
import { appendFileSync, existsSync, lstatSync, mkdirSync, readFileSync, renameSync, rmSync, unlinkSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { parse as parseYaml } from 'yaml';

export type IncidentFreezeTarget = 'land' | 'rail';

export interface IncidentModePolicy {
  readonly version: number;
  readonly reportCadenceMinutes: number;
  readonly allowedOpeners: readonly string[];
  readonly freezeTargets: readonly IncidentFreezeTarget[];
  readonly batchInfoMail: boolean;
  readonly unfoldedMailKinds: readonly string[];
}

export interface IncidentReportEntry {
  readonly seq: number;
  readonly at: string;
  readonly actor: string;
  readonly status: string;
  readonly nextAction: string;
  readonly eta: string;
  readonly line: string;
}

export interface ActiveIncidentState {
  readonly schema: 1;
  readonly id: string;
  readonly status: 'open';
  readonly severity: 'P0' | 'P1';
  readonly summary: string;
  readonly openedBy: string;
  readonly commander: string;
  readonly emergencyCells: readonly string[];
  readonly frozen: Readonly<Record<IncidentFreezeTarget, boolean>>;
  readonly batchInfoMail: boolean;
  readonly reportCadenceMinutes: number;
  readonly openedAt: string;
  readonly lastReportAt: string;
  readonly nextReportDueAt: string;
  readonly reports: readonly IncidentReportEntry[];
}

export interface ClosedIncidentReceipt {
  readonly id: string;
  readonly status: 'closed';
  readonly openedAt: string;
  readonly closedAt: string;
  readonly closedBy: string;
  readonly commander: string;
  readonly rootCause: string;
  readonly rootCauseCell: string | null;
  readonly reportCount: number;
  readonly retroPath: string;
}

export interface IncidentMailSink {
  (input: {
    readonly from: string;
    readonly to: string;
    readonly kind: 'alert';
    readonly priority: number;
    readonly body: string;
    readonly announce: string;
    readonly crownDirective?: string;
  }): void;
}

export interface IncidentNotifySink {
  (line: string): void;
}

export function defaultIncidentModePolicyPath(repoRoot: string): string {
  return join(resolve(repoRoot), 'graphs', 'policies', 'incident-mode.yaml');
}

export function loadIncidentModePolicy(policyPath: string): IncidentModePolicy {
  const raw = parseYaml(readFileSync(policyPath, 'utf8')) as Record<string, unknown>;
  const asStrings = (key: string): string[] => {
    const val = raw[key];
    if (!Array.isArray(val) || !val.every((v) => typeof v === 'string')) {
      throw new Error(`incident-mode policy missing string list '${key}'`);
    }
    return val;
  };
  const cadence = Number(raw.report_cadence_minutes);
  if (!Number.isFinite(cadence) || cadence <= 0) {
    throw new Error('incident-mode policy report_cadence_minutes must be > 0');
  }
  return {
    version: Number(raw.version ?? 1),
    reportCadenceMinutes: cadence,
    allowedOpeners: asStrings('allowed_openers'),
    freezeTargets: asStrings('freeze_targets') as IncidentFreezeTarget[],
    batchInfoMail: raw.batch_info_mail !== false,
    unfoldedMailKinds: asStrings('unfolded_mail_kinds'),
  };
}

function activeStatePath(stateRoot: string): string {
  return join(resolve(stateRoot), 'incident-mode', 'active.json');
}

function ledgerPath(stateRoot: string): string {
  return join(resolve(stateRoot), 'incident-mode', 'ledger.jsonl');
}

function retroFilePath(stateRoot: string, incidentId: string): string {
  const safeId = incidentId.replace(/[^A-Za-z0-9._-]/g, '_');
  return join(resolve(stateRoot), 'incident-mode', 'retro', `${safeId}.md`);
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function recordIncidentFailure(
  stateRoot: string,
  event: 'incident.read-failed' | 'incident.write-failed',
  detail: Record<string, unknown>,
  now?: () => Date,
): void {
  try {
    appendLedger(stateRoot, {
      event,
      at: (now ? now() : new Date()).toISOString(),
      ...detail,
    });
  } catch { /* secondary ledger failure must never mask the primary I/O failure or mutate active state */ }
}

function cleanupTempFile(tmp: string): void {
  try {
    if (existsSync(tmp)) rmSync(tmp, { force: true });
  } catch { /* best-effort temp cleanup; active.json was never modified */ }
}

export interface IncidentFsOps {
  readonly renameSync?: typeof renameSync;
  readonly unlinkSync?: typeof unlinkSync;
  readonly appendLedgerLine?: (path: string, line: string) => void;
}

function restoreActiveFile(path: string, previousRaw: string | null, fsOps?: IncidentFsOps): { readonly ok: boolean; readonly error?: string } {
  let tmp: string | null = null;
  try {
    if (previousRaw === null) {
      if (fsOps?.unlinkSync) fsOps.unlinkSync(path);
      else if (existsSync(path)) unlinkSync(path);
      return { ok: true };
    }
    tmp = `${path}.${process.pid}.${Date.now()}.restore.tmp`;
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(tmp, previousRaw, 'utf8');
    (fsOps?.renameSync ?? renameSync)(tmp, path);
    return { ok: true };
  } catch (error) {
    return { ok: false, error: errorMessage(error) };
  } finally {
    if (tmp) cleanupTempFile(tmp);
  }
}

/**
 * Three-step commit (`stage tmp -> ledger commit-pending -> rename -> ledger committed`):
 * - `active.json` is only replaced after staging and pending-intent logging succeed.
 * - Committed ledger events (`incident.opened` / `cells-assigned` / `report`) are appended ONLY after `renameSync`
 *   succeeds. If the final commit append fails, `active.json` is rolled back (or a double-failure error is raised
 *   explicitly without hiding the divergence).
 */
function commitIncidentUpdate(input: {
  readonly stateRoot: string;
  readonly op: string;
  readonly incidentId: string;
  readonly nextState: ActiveIncidentState;
  readonly ledgerEvent: Record<string, unknown>;
  readonly now?: () => Date;
  readonly fsOps?: IncidentFsOps;
}): void {
  const path = activeStatePath(input.stateRoot);
  const previousRaw = existsSync(path) ? readFileSync(path, 'utf8') : null;
  const tmp = `${path}.${process.pid}.${Date.now()}.tmp`;
  const at = (input.now ? input.now() : new Date()).toISOString();
  try {
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(tmp, `${JSON.stringify(input.nextState, null, 2)}\n`, 'utf8');
  } catch (error) {
    cleanupTempFile(tmp);
    const msg = errorMessage(error);
    recordIncidentFailure(
      input.stateRoot,
      'incident.write-failed',
      { op: input.op, incidentId: input.incidentId, path, error: msg },
      input.now,
    );
    throw new Error(`incident state write failed (${input.op}): ${msg}`);
  }
  try {
    appendLedger(input.stateRoot, {
      event: 'incident.commit-pending',
      op: input.op,
      id: input.incidentId,
      at,
    }, input.fsOps);
  } catch (error) {
    cleanupTempFile(tmp);
    const msg = errorMessage(error);
    recordIncidentFailure(
      input.stateRoot,
      'incident.write-failed',
      { op: `${input.op}-pending`, incidentId: input.incidentId, path: ledgerPath(input.stateRoot), error: msg },
      input.now,
    );
    throw new Error(`incident ledger write failed (${input.op}): ${msg}`);
  }
  try {
    (input.fsOps?.renameSync ?? renameSync)(tmp, path);
  } catch (error) {
    cleanupTempFile(tmp);
    const msg = errorMessage(error);
    recordIncidentFailure(
      input.stateRoot,
      'incident.write-failed',
      { op: `${input.op}-rename`, incidentId: input.incidentId, path, error: msg },
      input.now,
    );
    throw new Error(`incident state rename failed (${input.op}): ${msg}`);
  }
  try {
    appendLedger(input.stateRoot, input.ledgerEvent, input.fsOps);
  } catch (error) {
    const msg = errorMessage(error);
    const rb = restoreActiveFile(path, previousRaw, input.fsOps);
    recordIncidentFailure(
      input.stateRoot,
      'incident.write-failed',
      {
        op: `${input.op}-commit-ledger`,
        incidentId: input.incidentId,
        path: ledgerPath(input.stateRoot),
        rolledBack: rb.ok,
        ...(rb.error ? { rollbackError: rb.error } : {}),
        error: msg,
      },
      input.now,
    );
    if (!rb.ok) {
      throw new Error(`incident ledger commit write failed (${input.op}): ${msg}; rollback also failed (${rb.error}) — disk active.json retains uncommitted ${input.op} state`);
    }
    throw new Error(`incident ledger commit write failed (${input.op}): ${msg} (rolled back active.json)`);
  }
}

function appendLedger(stateRoot: string, event: Record<string, unknown>, fsOps?: IncidentFsOps): void {
  const path = ledgerPath(stateRoot);
  mkdirSync(dirname(path), { recursive: true });
  const line = `${JSON.stringify(event)}\n`;
  if (fsOps?.appendLedgerLine) fsOps.appendLedgerLine(path, line);
  else appendFileSync(path, line, 'utf8');
}

function isNonEmptyString(value: unknown): value is string {
  return typeof value === 'string' && value.trim().length > 0;
}

function isIsoDateString(value: unknown): value is string {
  return typeof value === 'string' && Number.isFinite(Date.parse(value));
}

function isValidActiveIncidentState(parsed: unknown): parsed is ActiveIncidentState {
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return false;
  const s = parsed as Record<string, unknown>;
  if (s.schema !== 1 || s.status !== 'open') return false;
  if (!isNonEmptyString(s.id) || !isNonEmptyString(s.openedBy) || !isNonEmptyString(s.commander)) return false;
  if (s.severity !== 'P0' && s.severity !== 'P1') return false;
  if (typeof s.summary !== 'string') return false;
  if (!Array.isArray(s.emergencyCells) || !s.emergencyCells.every((c) => isNonEmptyString(c))) return false;
  const frozen = s.frozen as Record<string, unknown> | undefined;
  if (!frozen || typeof frozen !== 'object' || Array.isArray(frozen)) return false;
  if (typeof frozen.land !== 'boolean' || typeof frozen.rail !== 'boolean') return false;
  if (typeof s.batchInfoMail !== 'boolean') return false;
  if (typeof s.reportCadenceMinutes !== 'number' || !Number.isFinite(s.reportCadenceMinutes) || s.reportCadenceMinutes <= 0) return false;
  if (!isIsoDateString(s.openedAt) || !isIsoDateString(s.lastReportAt) || !isIsoDateString(s.nextReportDueAt)) return false;
  if (!Array.isArray(s.reports)) return false;
  return s.reports.every((r) => !!r && typeof r === 'object' && !Array.isArray(r) && typeof (r as Record<string, unknown>).seq === 'number' && typeof (r as Record<string, unknown>).line === 'string');
}

export type ActiveIncidentInspection =
  | { readonly ok: true; readonly state: ActiveIncidentState | null }
  | { readonly ok: false; readonly error: string; readonly path: string };

const PRE_MUTATION_FAIL_OPS = new Set([
  'open',
  'assign',
  'report',
  'open-pending',
  'assign-pending',
  'report-pending',
  'open-rename',
  'assign-rename',
  'report-rename',
  'close-retro',
  'close-pending',
  'close-clear-active',
]);

function hasUnresolvedPendingInLedger(stateRoot: string): { readonly unresolved: boolean; readonly error?: string } {
  const ledger = ledgerPath(stateRoot);
  if (!existsSync(ledger)) return { unresolved: false };
  try {
    const lines = readFileSync(ledger, 'utf8').trim().split('\n').filter(Boolean);
    let pendingOp: string | null = null;
    for (const line of lines) {
      const parsed = JSON.parse(line) as { event?: string; op?: string; rolledBack?: boolean };
      if (parsed.event === 'incident.commit-pending' && typeof parsed.op === 'string') {
        pendingOp = parsed.op;
      } else if (
        parsed.event === 'incident.opened'
        || parsed.event === 'incident.cells-assigned'
        || parsed.event === 'incident.report'
        || parsed.event === 'incident.closed'
      ) {
        pendingOp = null;
      } else if (parsed.event === 'incident.write-failed' && typeof parsed.op === 'string') {
        if (PRE_MUTATION_FAIL_OPS.has(parsed.op) || (parsed.op.endsWith('-commit-ledger') && parsed.rolledBack === true)) {
          pendingOp = null;
        }
      }
    }
    return pendingOp ? { unresolved: true, error: `unresolved incident commit-pending (${pendingOp}) in ${ledger}` } : { unresolved: false };
  } catch (error) {
    return { unresolved: true, error: `unreadable incident ledger at ${ledger}: ${errorMessage(error)}` };
  }
}

/** Read active.json distinguishing genuine ENOENT absence from broken symlinks, unresolved pending commits, EACCES, or corrupt/partial schema (all fail-closed). */
export function inspectActiveIncidentState(stateRoot: string, now?: () => Date): ActiveIncidentInspection {
  const path = activeStatePath(stateRoot);
  let stats;
  try {
    stats = lstatSync(path);
  } catch (error) {
    const code = (error as NodeJS.ErrnoException | null)?.code;
    if (code === 'ENOENT') {
      const check = hasUnresolvedPendingInLedger(stateRoot);
      if (check.unresolved) {
        const reason = check.error ?? 'unresolved incident commit';
        recordIncidentFailure(stateRoot, 'incident.read-failed', { path, error: reason }, now);
        return { ok: false, error: reason, path };
      }
      return { ok: true, state: null };
    }
    const reason = errorMessage(error);
    recordIncidentFailure(stateRoot, 'incident.read-failed', { path, error: reason }, now);
    return { ok: false, error: reason, path };
  }
  const ledgerCheck = hasUnresolvedPendingInLedger(stateRoot);
  if (ledgerCheck.unresolved) {
    const reason = ledgerCheck.error ?? 'unresolved incident commit';
    recordIncidentFailure(stateRoot, 'incident.read-failed', { path, error: reason }, now);
    return { ok: false, error: reason, path };
  }
  let raw: string;
  try {
    raw = readFileSync(path, 'utf8');
  } catch (error) {
    const reason = stats.isSymbolicLink()
      ? `unreadable or dangling incident symlink at ${path}: ${errorMessage(error)}`
      : errorMessage(error);
    recordIncidentFailure(stateRoot, 'incident.read-failed', { path, error: reason }, now);
    return { ok: false, error: reason, path };
  }
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!isValidActiveIncidentState(parsed)) {
      const reason = `invalid active incident schema at ${path}`;
      recordIncidentFailure(stateRoot, 'incident.read-failed', { path, error: reason }, now);
      return { ok: false, error: reason, path };
    }
    return { ok: true, state: parsed };
  } catch (error) {
    const reason = errorMessage(error);
    recordIncidentFailure(stateRoot, 'incident.read-failed', { path, error: reason }, now);
    return { ok: false, error: reason, path };
  }
}

function requireReadableIncidentState(stateRoot: string, now?: () => Date): ActiveIncidentState | null {
  const inspected = inspectActiveIncidentState(stateRoot, now);
  if (!inspected.ok) {
    throw new Error(`incident state read failed: ${inspected.error}`);
  }
  return inspected.state;
}

export function readActiveIncident(stateRoot: string): ActiveIncidentState | null {
  const inspected = inspectActiveIncidentState(stateRoot);
  return inspected.ok ? inspected.state : null;
}

export interface OpenIncidentInput {
  readonly stateRoot: string;
  readonly policy: IncidentModePolicy;
  readonly incidentId?: string;
  readonly openedBy: string;
  readonly commander?: string;
  readonly summary: string;
  readonly severity?: 'P0' | 'P1';
  readonly emergencyCells?: readonly string[];
  readonly crownDirective?: string;
  readonly seats?: readonly string[];
  readonly postMail?: IncidentMailSink;
  readonly notify?: IncidentNotifySink;
  readonly now?: () => Date;
  readonly fsOps?: IncidentFsOps;
}

export function openIncident(input: OpenIncidentInput): ActiveIncidentState {
  const existing = requireReadableIncidentState(input.stateRoot, input.now);
  if (existing) {
    throw new Error(`incident already active: ${existing.id} (commander=${existing.commander})`);
  }
  const opener = input.openedBy.trim().toUpperCase();
  const allowed = new Set(input.policy.allowedOpeners.map((s) => s.toUpperCase()));
  if (!allowed.has(opener)) {
    throw new Error(`seat '${input.openedBy}' is not authorized to open incident mode`);
  }
  const summary = input.summary.trim();
  if (!summary) throw new Error('incident summary is required');

  const now = input.now ? input.now() : new Date();
  const openedAt = now.toISOString();
  const hhmm = `${String(now.getUTCHours()).padStart(2, '0')}${String(now.getUTCMinutes()).padStart(2, '0')}`;
  const id = input.incidentId?.trim() || `incident-${hhmm}`;
  const commander = (input.commander?.trim() || opener).toUpperCase();
  const severity = input.severity ?? 'P0';
  const emergencyCells = [...new Set((input.emergencyCells ?? []).map((c) => c.trim()).filter(Boolean))];
  const msPerMin = 60_000; // 출처: standard minute duration in ms
  const nextReportDueAt = new Date(now.getTime() + input.policy.reportCadenceMinutes * msPerMin).toISOString();

  const frozen: Record<IncidentFreezeTarget, boolean> = {
    land: input.policy.freezeTargets.includes('land'),
    rail: input.policy.freezeTargets.includes('rail'),
  };

  const state: ActiveIncidentState = {
    schema: 1,
    id,
    status: 'open',
    severity,
    summary,
    openedBy: opener,
    commander,
    emergencyCells,
    frozen,
    batchInfoMail: input.policy.batchInfoMail,
    reportCadenceMinutes: input.policy.reportCadenceMinutes,
    openedAt,
    lastReportAt: openedAt,
    nextReportDueAt,
    reports: [],
  };

  commitIncidentUpdate({
    stateRoot: input.stateRoot,
    op: 'open',
    incidentId: id,
    nextState: state,
    ledgerEvent: { event: 'incident.opened', at: openedAt, id, severity, openedBy: opener, commander, emergencyCells, frozen },
    now: input.now,
    fsOps: input.fsOps,
  });

  const body = `[긴급 ${severity}] ${summary} · 지휘 ${commander} · 착지/레일 동결 · 하던 일 저장 후 지휘자 지시 대기`;
  if (input.postMail && input.seats) {
    for (const seat of input.seats) {
      input.postMail({
        from: opener,
        to: seat,
        kind: 'alert',
        priority: 2,
        body,
        announce: id,
        ...(input.crownDirective ? { crownDirective: input.crownDirective } : {}),
      });
    }
  }
  if (input.notify) {
    input.notify(`${body} (다음 보고 ${nextReportDueAt})`);
  }
  return state;
}

export function assignIncidentEmergencyCells(input: {
  readonly stateRoot: string;
  readonly actor: string;
  readonly cells: readonly string[];
  readonly now?: () => Date;
  readonly fsOps?: IncidentFsOps;
}): ActiveIncidentState {
  const active = requireReadableIncidentState(input.stateRoot, input.now);
  if (!active) throw new Error('no active incident');
  const actor = input.actor.trim().toUpperCase();
  if (actor !== active.commander && actor !== active.openedBy) {
    throw new Error(`only commander (${active.commander}) or opener (${active.openedBy}) may update emergency cells`);
  }
  const merged = [...new Set([...active.emergencyCells, ...input.cells.map((c) => c.trim()).filter(Boolean)])];
  const updated: ActiveIncidentState = { ...active, emergencyCells: merged };
  commitIncidentUpdate({
    stateRoot: input.stateRoot,
    op: 'assign',
    incidentId: active.id,
    nextState: updated,
    ledgerEvent: {
      event: 'incident.cells-assigned',
      at: (input.now ? input.now() : new Date()).toISOString(),
      id: active.id,
      actor,
      emergencyCells: merged,
    },
    now: input.now,
    fsOps: input.fsOps,
  });
  return updated;
}

export function postIncidentReport(input: {
  readonly stateRoot: string;
  readonly actor: string;
  readonly status: string;
  readonly nextAction: string;
  readonly eta: string;
  readonly notify?: IncidentNotifySink;
  readonly now?: () => Date;
  readonly fsOps?: IncidentFsOps;
}): { readonly state: ActiveIncidentState; readonly entry: IncidentReportEntry } {
  const active = requireReadableIncidentState(input.stateRoot, input.now);
  if (!active) throw new Error('no active incident');
  const actor = input.actor.trim().toUpperCase();
  if (actor !== active.commander && actor !== active.openedBy) {
    throw new Error(`only commander (${active.commander}) or opener (${active.openedBy}) may emit incident status reports`);
  }
  const now = input.now ? input.now() : new Date();
  const at = now.toISOString();
  const msPerMin = 60_000; // 출처: standard minute duration in ms
  const nextReportDueAt = new Date(now.getTime() + active.reportCadenceMinutes * msPerMin).toISOString();
  const seq = active.reports.length + 1;
  const line = `[긴급보고 #${seq} · ${active.id}] 상태: ${input.status.trim()} · 다음 조치: ${input.nextAction.trim()} · ETA: ${input.eta.trim()}`;
  const entry: IncidentReportEntry = {
    seq,
    at,
    actor,
    status: input.status.trim(),
    nextAction: input.nextAction.trim(),
    eta: input.eta.trim(),
    line,
  };
  const updated: ActiveIncidentState = {
    ...active,
    lastReportAt: at,
    nextReportDueAt,
    reports: [...active.reports, entry],
  };
  commitIncidentUpdate({
    stateRoot: input.stateRoot,
    op: 'report',
    incidentId: active.id,
    nextState: updated,
    ledgerEvent: { event: 'incident.report', at, id: active.id, seq, actor, line },
    now: input.now,
    fsOps: input.fsOps,
  });
  if (input.notify) input.notify(line);
  return { state: updated, entry };
}

export function checkIncidentReportDue(
  stateRoot: string,
  now: Date = new Date(),
): { readonly active: boolean; readonly overdue: boolean; readonly dueAt: string | null; readonly overdueMs: number; readonly readError?: string } {
  const inspected = inspectActiveIncidentState(stateRoot, () => now);
  if (!inspected.ok) {
    return { active: true, overdue: true, dueAt: null, overdueMs: 0, readError: inspected.error };
  }
  const active = inspected.state;
  if (!active) return { active: false, overdue: false, dueAt: null, overdueMs: 0 };
  const dueMs = Date.parse(active.nextReportDueAt);
  const diff = now.getTime() - dueMs;
  return {
    active: true,
    overdue: diff >= 0,
    dueAt: active.nextReportDueAt,
    overdueMs: Math.max(0, diff),
  };
}

export function checkIncidentFreeze(
  stateRoot: string,
  target: IncidentFreezeTarget,
  options: { readonly emergencyRepairCell?: string } = {},
): { readonly frozen: boolean; readonly incidentId?: string; readonly commander?: string; readonly emergencyOverride?: boolean; readonly readError?: string } {
  const inspected = inspectActiveIncidentState(stateRoot);
  if (!inspected.ok) {
    // Fail closed when incident state cannot be read: block unverified land/rail progression.
    return { frozen: true, incidentId: 'state-unreadable', commander: 'OP', readError: inspected.error };
  }
  const active = inspected.state;
  if (!active || !active.frozen[target]) return { frozen: false };
  const repairCell = options.emergencyRepairCell?.trim();
  if (repairCell && active.emergencyCells.includes(repairCell)) {
    return { frozen: false, incidentId: active.id, commander: active.commander, emergencyOverride: true };
  }
  return { frozen: true, incidentId: active.id, commander: active.commander };
}

export function shouldBatchInfoMailDuringIncident(
  stateRoot: string,
  policy: IncidentModePolicy,
  mail: { readonly kind?: string; readonly intent?: string; readonly priority?: number; readonly crownDirective?: string },
): boolean {
  const inspected = inspectActiveIncidentState(stateRoot);
  if (!inspected.ok) return false;
  const active = inspected.state;
  if (!active || !active.batchInfoMail) return false;
  if (mail.crownDirective?.trim()) return false;
  if ((mail.priority ?? 0) >= 1) return false;
  const unfolded = new Set(policy.unfoldedMailKinds.map((k) => k.toLowerCase()));
  if (unfolded.has((mail.kind ?? '').trim().toLowerCase())) return false;
  if (unfolded.has((mail.intent ?? '').trim().toLowerCase())) return false;
  return true;
}

export function closeIncident(input: {
  readonly stateRoot: string;
  readonly closedBy: string;
  readonly rootCause: string;
  readonly rootCauseCell?: string;
  readonly summary?: string;
  readonly seats?: readonly string[];
  readonly postMail?: IncidentMailSink;
  readonly notify?: IncidentNotifySink;
  readonly now?: () => Date;
  readonly fsOps?: IncidentFsOps;
}): ClosedIncidentReceipt {
  const active = requireReadableIncidentState(input.stateRoot, input.now);
  if (!active) throw new Error('no active incident to close');
  const closedBy = input.closedBy.trim().toUpperCase();
  if (closedBy !== active.commander && closedBy !== active.openedBy) {
    throw new Error(`only commander (${active.commander}) or opener (${active.openedBy}) may close incident`);
  }
  const rootCause = input.rootCause.trim();
  if (!rootCause) throw new Error('rootCause is required to close an incident');

  const closedAt = (input.now ? input.now() : new Date()).toISOString();
  const rootCauseCell = input.rootCauseCell?.trim() || null;
  const retroPath = retroFilePath(input.stateRoot, active.id);

  const retroLines = [
    `# Incident Retro — ${active.id}`,
    '',
    `- **Severity**: ${active.severity}`,
    `- **Summary**: ${active.summary}`,
    `- **Commander**: ${active.commander} (opened by ${active.openedBy}, closed by ${closedBy})`,
    `- **Window**: ${active.openedAt} -> ${closedAt}`,
    `- **Emergency Cells**: ${active.emergencyCells.length > 0 ? active.emergencyCells.join(', ') : '(none)'}`,
    `- **Root Cause**: ${rootCause}`,
    `- **Follow-up Cell**: ${rootCauseCell ?? '(none)'}`,
    ...(input.summary?.trim() ? [`- **Closure Note**: ${input.summary.trim()}`] : []),
    '',
    '## Status Reports',
    ...(active.reports.length > 0
      ? active.reports.map((r) => `- [${r.at}] ${r.line}`)
      : ['- (no intermediate reports recorded)']),
    '',
  ];
  try {
    mkdirSync(dirname(retroPath), { recursive: true });
    writeFileSync(retroPath, retroLines.join('\n'), 'utf8');
  } catch (error) {
    const msg = errorMessage(error);
    recordIncidentFailure(input.stateRoot, 'incident.write-failed', {
      op: 'close-retro',
      incidentId: active.id,
      path: retroPath,
      error: msg,
    }, input.now);
    throw new Error(`incident retro write failed: ${msg}`);
  }

  const activePath = activeStatePath(input.stateRoot);
  const closingPath = `${activePath}.closing`;
  const ledger = ledgerPath(input.stateRoot);
  try {
    appendLedger(input.stateRoot, {
      event: 'incident.commit-pending',
      op: 'close',
      id: active.id,
      at: closedAt,
    }, input.fsOps);
  } catch (error) {
    // Active state has not been removed yet, and incident.closed is never written until commit succeeds.
    const msg = errorMessage(error);
    recordIncidentFailure(input.stateRoot, 'incident.write-failed', {
      op: 'close-pending',
      incidentId: active.id,
      path: ledger,
      error: msg,
    }, input.now);
    throw new Error(`incident close ledger write failed: ${msg}`);
  }
  try {
    if (input.fsOps?.unlinkSync) {
      // Preserve original bytes in closingPath while letting injected unlink failure test fail-closed active removal.
      writeFileSync(closingPath, readFileSync(activePath, 'utf8'), 'utf8');
      input.fsOps.unlinkSync(activePath);
    } else {
      (input.fsOps?.renameSync ?? renameSync)(activePath, closingPath);
    }
  } catch (error) {
    cleanupTempFile(closingPath);
    const msg = errorMessage(error);
    recordIncidentFailure(input.stateRoot, 'incident.write-failed', {
      op: 'close-clear-active',
      incidentId: active.id,
      path: activePath,
      error: msg,
    }, input.now);
    throw new Error(`incident active state clear failed: ${msg}`);
  }
  try {
    appendLedger(input.stateRoot, {
      event: 'incident.closed',
      at: closedAt,
      id: active.id,
      closedBy,
      rootCause,
      rootCauseCell,
      retroPath,
    }, input.fsOps);
    cleanupTempFile(closingPath);
  } catch (error) {
    const msg = errorMessage(error);
    let rb: { readonly ok: boolean; readonly error?: string };
    try {
      (input.fsOps?.renameSync ?? renameSync)(closingPath, activePath);
      rb = { ok: true };
    } catch (rbErr) {
      rb = { ok: false, error: errorMessage(rbErr) };
    }
    recordIncidentFailure(input.stateRoot, 'incident.write-failed', {
      op: 'close-commit-ledger',
      incidentId: active.id,
      path: ledger,
      rolledBack: rb.ok,
      preservedClosingPath: rb.ok ? null : closingPath,
      ...(rb.error ? { rollbackError: rb.error } : {}),
      error: msg,
    }, input.now);
    if (!rb.ok) {
      throw new Error(`incident close ledger write failed: ${msg}; rollback also failed (${rb.error}) — original state preserved at ${closingPath} and freeze stays active`);
    }
    throw new Error(`incident close ledger write failed: ${msg} (rolled back active.json; freeze preserved)`);
  }

  const body = `[해제] ${active.id} 종료 (지휘 ${active.commander}) · 원인: ${rootCause} · 회고: ${retroPath}`;
  if (input.postMail && input.seats) {
    for (const seat of input.seats) {
      input.postMail({
        from: closedBy,
        to: seat,
        kind: 'alert',
        priority: 2,
        body,
        announce: `${active.id}-close`,
      });
    }
  }
  if (input.notify) input.notify(body);

  return {
    id: active.id,
    status: 'closed',
    openedAt: active.openedAt,
    closedAt,
    closedBy,
    commander: active.commander,
    rootCause,
    rootCauseCell,
    reportCount: active.reports.length,
    retroPath,
  };
}
