import { readFileSync } from 'node:fs';
import { parse } from 'yaml';

/** A normalized active row from an operator's schedule time map. */
export interface ScheduleEvidenceRow {
  scope: string;
  source: 'launchd' | 'crontab' | 'trigger' | 'reservation';
  id: string;
  command?: string;
}

export interface ScheduleMapCapture {
  at: string;
  /** Successfully read scheduler scopes, including scopes with zero rows. */
  coverage: Array<Pick<ScheduleEvidenceRow, 'scope' | 'source'>>;
  rows: ScheduleEvidenceRow[];
}

export interface RetirementEvidence {
  approval?: { approvedBy: 'OP'; decisionRef: string; at: string };
  before: ScheduleMapCapture;
  after: ScheduleMapCapture;
  receipts: Array<Pick<ScheduleEvidenceRow, 'scope' | 'source' | 'id'> & {
    decisionRef: string;
    at: string;
    rc: number;
  }>;
}

export interface ApprovedRetirementCoverage {
  decisionRef: string;
  scopes: ScheduleMapCapture['coverage'];
}

export interface RetirementVerdict {
  ok: boolean;
  errors: string[];
  remaining: ScheduleEvidenceRow[];
}

interface RetirementTarget {
  source: ScheduleEvidenceRow['source'];
  id?: string;
  command?: string;
  count: number;
  migratedTriggerId?: string;
}

const policy = new URL('../../policies/leftover-schedule-retirement.yaml', import.meta.url);
export function loadRetirementTargets(): RetirementTarget[] {
  return parse(readFileSync(policy, 'utf8')) as RetirementTarget[];
}

const key = ({ scope, source, id }: ScheduleEvidenceRow) => JSON.stringify([scope, source, id]);
const scopeKey = ({ scope, source }: Pick<ScheduleEvidenceRow, 'scope' | 'source'>) => JSON.stringify([scope, source]);

function matches(row: ScheduleEvidenceRow, target: RetirementTarget): boolean {
  if (row.source === 'trigger' && row.id === target.migratedTriggerId) return true;
  if (row.source !== target.source) return false;
  if (target.id) return row.id === target.id || (row.source === 'launchd' && row.id.endsWith(`.${target.id}`));
  // Match a script basename beside shell operators or cron's unescaped input separator.
  return new RegExp(`(?:^|[\\s/'";&|()<>\x60])${target.command}(?=$|[\\s'";&|()<>%\x60])`).test(row.command ?? '');
}

export function verifyLeftoverScheduleRetirement(evidence: RetirementEvidence, approvedCoverage: ApprovedRetirementCoverage): RetirementVerdict {
  const targets = loadRetirementTargets();
  const { approval, before, after, receipts } = evidence;
  const errors: string[] = [];
  const beforeAt = Date.parse(before.at);
  const afterAt = Date.parse(after.at);
  const approvedAt = Date.parse(approval?.at ?? '');
  if (approval?.approvedBy !== 'OP' || !approval.decisionRef.trim() || !(approvedAt >= beforeAt && approvedAt < afterAt)) {
    errors.push('An OP decision after inventory and before remeasurement is required');
  }

  const sources = ['launchd', 'crontab', 'trigger', 'reservation'];
  const validScope = ({ scope, source }: ScheduleMapCapture['coverage'][number]) =>
    typeof scope === 'string' && scope.trim().length > 0 && sources.includes(source);
  const requestedScopes = approvedCoverage.scopes.filter(validScope);
  if (approvedCoverage.decisionRef !== approval?.decisionRef || requestedScopes.length !== approvedCoverage.scopes.length) {
    errors.push('Scheduler scope manifest must contain valid scopes and match the OP decision');
  }
  for (const source of sources) {
    if (!requestedScopes.some(scope => scope.source === source)) errors.push(`Missing approved scheduler coverage: ${source}`);
  }
  const beforeCoverage = new Set(before.coverage.map(scopeKey));
  const afterCoverage = new Set(after.coverage.map(scopeKey));
  for (const scope of requestedScopes.map(scopeKey)) {
    if (!beforeCoverage.has(scope)) errors.push(`Missing baseline coverage: ${scope}`);
  }
  for (const scope of new Set([...beforeCoverage, ...requestedScopes.map(scopeKey)])) {
    if (!afterCoverage.has(scope)) errors.push(`Missing remeasurement coverage: ${scope}`);
  }

  for (const capture of [before, after]) {
    if (!capture.coverage.every(validScope)) {
      errors.push('Invalid schedule time-map coverage');
    }
    const coverage = new Set(capture.coverage.map(scopeKey));
    for (const row of capture.rows) {
      if (!coverage.has(scopeKey(row)) || !row.id.trim() || !row.scope.trim()
        || (row.source === 'crontab' && !row.command?.trim())) {
        errors.push(`Invalid schedule time-map row: ${key(row)}`);
      }
    }
  }

  const required = new Set<string>();
  for (const target of targets) {
    const rows = before.rows.filter(row => matches(row, target));
    if (rows.length !== target.count) errors.push(`Expected ${target.count} baseline rows for ${target.id ?? target.command}, found ${rows.length}`);
    for (const row of rows) {
      const id = key(row);
      if (required.has(id)) {
        errors.push(`Duplicate baseline row: ${id}`);
      }
      required.add(id);
    }
  }

  const missing = new Set(required);
  for (const receipt of receipts) {
    const id = key(receipt);
    if (!required.has(id)) continue;
    const at = Date.parse(receipt.at);
    if (!(at < afterAt)) errors.push(`Remeasurement must follow removal attempt: ${id}`);
    if (receipt.rc === 0 && receipt.decisionRef === approval?.decisionRef && at >= approvedAt && at < afterAt) {
      missing.delete(id);
    }
  }
  for (const id of missing) errors.push(`Missing successful retirement receipt: ${id}`);

  const remaining = after.rows.filter(row => targets.some(target => matches(row, target)));
  if (remaining.length) errors.push(`Remeasurement found ${remaining.length} leftover schedules`);
  return { ok: errors.length === 0, errors, remaining };
}
