// INCIDENT-MODE (0.4.6 P1 · OP):
// Codified emergency incident mode: open/close, single commander designation, steward priority cell routing,
// info-mail batching (while keeping alert/P0/crown-directive unfolded), land/rail freeze with emergency-repair
// override, 10-minute status report cadence (status / next action / ETA), and mandatory closure retrospective.
import { appendFileSync, existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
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

function atomicWriteJson(path: string, data: unknown): void {
  mkdirSync(dirname(path), { recursive: true });
  const tmp = `${path}.${process.pid}.${Date.now()}.tmp`;
  writeFileSync(tmp, `${JSON.stringify(data, null, 2)}\n`, 'utf8');
  renameSync(tmp, path);
}

function appendLedger(stateRoot: string, event: Record<string, unknown>): void {
  const path = ledgerPath(stateRoot);
  mkdirSync(dirname(path), { recursive: true });
  appendFileSync(path, `${JSON.stringify(event)}\n`, 'utf8');
}

export function readActiveIncident(stateRoot: string): ActiveIncidentState | null {
  const path = activeStatePath(stateRoot);
  if (!existsSync(path)) return null;
  try {
    const parsed = JSON.parse(readFileSync(path, 'utf8')) as Partial<ActiveIncidentState>;
    if (parsed.schema !== 1 || parsed.status !== 'open' || typeof parsed.id !== 'string') return null;
    return parsed as ActiveIncidentState;
  } catch {
    return null;
  }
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
}

export function openIncident(input: OpenIncidentInput): ActiveIncidentState {
  const existing = readActiveIncident(input.stateRoot);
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

  atomicWriteJson(activeStatePath(input.stateRoot), state);
  appendLedger(input.stateRoot, { event: 'incident.opened', at: openedAt, id, severity, openedBy: opener, commander, emergencyCells, frozen });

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
}): ActiveIncidentState {
  const active = readActiveIncident(input.stateRoot);
  if (!active) throw new Error('no active incident');
  const actor = input.actor.trim().toUpperCase();
  if (actor !== active.commander && actor !== active.openedBy) {
    throw new Error(`only commander (${active.commander}) or opener (${active.openedBy}) may update emergency cells`);
  }
  const merged = [...new Set([...active.emergencyCells, ...input.cells.map((c) => c.trim()).filter(Boolean)])];
  const updated: ActiveIncidentState = { ...active, emergencyCells: merged };
  atomicWriteJson(activeStatePath(input.stateRoot), updated);
  appendLedger(input.stateRoot, {
    event: 'incident.cells-assigned',
    at: (input.now ? input.now() : new Date()).toISOString(),
    id: active.id,
    actor,
    emergencyCells: merged,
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
}): { readonly state: ActiveIncidentState; readonly entry: IncidentReportEntry } {
  const active = readActiveIncident(input.stateRoot);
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
  atomicWriteJson(activeStatePath(input.stateRoot), updated);
  appendLedger(input.stateRoot, { event: 'incident.report', at, id: active.id, seq, actor, line });
  if (input.notify) input.notify(line);
  return { state: updated, entry };
}

export function checkIncidentReportDue(
  stateRoot: string,
  now: Date = new Date(),
): { readonly active: boolean; readonly overdue: boolean; readonly dueAt: string | null; readonly overdueMs: number } {
  const active = readActiveIncident(stateRoot);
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
): { readonly frozen: boolean; readonly incidentId?: string; readonly commander?: string; readonly emergencyOverride?: boolean } {
  const active = readActiveIncident(stateRoot);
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
  const active = readActiveIncident(stateRoot);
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
}): ClosedIncidentReceipt {
  const active = readActiveIncident(input.stateRoot);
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
  mkdirSync(dirname(retroPath), { recursive: true });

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
  writeFileSync(retroPath, retroLines.join('\n'), 'utf8');

  rmSync(activeStatePath(input.stateRoot), { force: true });
  appendLedger(input.stateRoot, {
    event: 'incident.closed',
    at: closedAt,
    id: active.id,
    closedBy,
    rootCause,
    rootCauseCell,
    retroPath,
  });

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
