import { readFileSync, readdirSync, existsSync } from 'node:fs';
import { basename, join } from 'node:path';
import { readMainLandings, type LandingLanes } from '../fed-state/main-landings.js';
import { buildAttributedLandFact, classifyAuthorBucket, type AuthorBucket } from './land-attribution/index.js';
import { _auditRootForTesting } from '../shell-primitive/audit-log.js';

const UNMEASURED = 'UNMEASURED';
const COMMAND_KINDS = new Set(['bun', 'claude', 'codex', 'git', 'node', 'eln', 'python', 'sh', 'bash', 'zsh']);

export interface CommandTelemetry {
  readonly byKind: Readonly<Record<string, number>>;
  readonly commands: number;
  readonly hours: number;
}

export interface LandingKpi {
  readonly total: number | null;
  readonly system: number | null;
  readonly commandFree: number | null;
  readonly requiredCommand: number | null;
  readonly commandsPerHour: CommandTelemetry | null;
}

function dayNames(start: Date, end: Date): string[] {
  const names: string[] = [];
  for (let cursor = new Date(Date.UTC(start.getUTCFullYear(), start.getUTCMonth(), start.getUTCDate())); cursor < end; cursor.setUTCDate(cursor.getUTCDate() + 1)) {
    names.push(`shell-${cursor.getUTCFullYear()}-${String(cursor.getUTCMonth() + 1).padStart(2, '0')}-${String(cursor.getUTCDate()).padStart(2, '0')}.ndjson`);
  }
  return names;
}

function commandKind(command: unknown): string | null {
  if (!Array.isArray(command) || typeof command[0] !== 'string' || !command[0]) return null;
  const name = basename(command[0]).toLowerCase();
  if (name === 'claude' || name.startsWith('claude-')) return 'claude';
  if (name === 'codex' || name.startsWith('codex-')) return 'codex';
  return COMMAND_KINDS.has(name) ? name : name || null;
}

/** Read the shell telemetry without turning an unreadable log into a zero. */
export function readCommandTelemetry(start: Date, end: Date, root = process.env.ELANOUS_AUDIT_ROOT ?? _auditRootForTesting()): CommandTelemetry | null {
  if (!existsSync(root)) return null;
  const rows: Array<{ ts: number; command: unknown }> = [];
  let readableFile = false;
  for (const name of dayNames(start, end)) {
    const path = join(root, name);
    if (!existsSync(path)) continue;
    readableFile = true;
    let text: string;
    try { text = readFileSync(path, 'utf8'); } catch { return null; }
    for (const line of text.split(/\r?\n/)) {
      if (!line.trim()) continue;
      let row: unknown;
      try { row = JSON.parse(line); } catch { return null; }
      if (!row || typeof row !== 'object') return null;
      const record = row as { type?: unknown; ts?: unknown; command?: unknown };
      if (record.type !== 'run') continue;
      const ts = typeof record.ts === 'string' ? Date.parse(record.ts) : NaN;
      if (!Number.isFinite(ts) || !Array.isArray(record.command)) return null;
      if (ts >= start.getTime() && ts < end.getTime()) rows.push({ ts, command: record.command });
    }
  }
  if (!readableFile) return null;
  const byKind: Record<string, number> = {};
  for (const row of rows) {
    const kind = commandKind(row.command);
    if (!kind) return null;
    byKind[kind] = (byKind[kind] ?? 0) + 1;
  }
  return { byKind, commands: rows.length, hours: Math.max((end.getTime() - start.getTime()) / 3_600_000, 1e-9) };
}

function systemLandingCount(lanes: LandingLanes, total: number): number | null {
  // train/fast/force are the system-owned landing lanes. An unknown lane means the split is incomplete.
  return lanes.unknown > 0 ? null : lanes.train + lanes.fast + lanes.force <= total ? lanes.train + lanes.fast + lanes.force : null;
}

function commandLandingCounts(commits: ReturnType<typeof readMainLandings> extends infer T ? T extends { commits: infer C } ? C : never : never): { free: number | null; required: number | null } {
  let required = 0;
  let unidentified = 0;
  for (const commit of commits as Array<{ ts: string; title: string; body: string; pr?: number }>) {
    const fact = buildAttributedLandFact({ ts: commit.ts, subject: commit.title, commitBody: commit.body, pr: commit.pr, source: 'git:main' });
    const bucket = typeof fact.authorBucket === 'string' ? fact.authorBucket as AuthorBucket : classifyAuthorBucket({ seat: fact.seat ?? null, runtime: fact.runtime ?? null, run: fact.run ?? null });
    if (bucket === 'hand' || bucket === 'claude-op') required++;
    else if (bucket === 'unidentified') unidentified++;
  }
  return unidentified > 0 ? { free: null, required: null } : { free: commits.length - required, required };
}

export function readLandingKpi(now = new Date(), repoRoot = process.cwd(), auditRoot = process.env.ELANOUS_AUDIT_ROOT ?? _auditRootForTesting()): LandingKpi {
  const dayStart = new Date(now);
  dayStart.setHours(0, 0, 0, 0);
  const reading = readMainLandings(repoRoot, dayStart, now, repoRoot);
  const commandStart = new Date(now.getTime() - 3_600_000);
  const telemetry = readCommandTelemetry(commandStart, now, auditRoot);
  if (!reading) return { total: null, system: null, commandFree: null, requiredCommand: null, commandsPerHour: telemetry };
  const counts = commandLandingCounts(reading.commits);
  return {
    total: reading.landed,
    system: systemLandingCount(reading.landedByLane, reading.landed),
    commandFree: counts.free,
    requiredCommand: counts.required,
    commandsPerHour: telemetry,
  };
}

function value(value: number | null): string { return value === null ? UNMEASURED : String(value); }
function commandsLine(telemetry: CommandTelemetry | null): string {
  if (!telemetry) return UNMEASURED;
  const rows = Object.entries(telemetry.byKind).sort(([a], [b]) => a.localeCompare(b));
  return rows.length === 0 ? '0' : rows.map(([kind, count]) => `${kind} ${(count / telemetry.hours).toFixed(1)}/h`).join(', ');
}

export function formatLandingKpi(kpi: LandingKpi): string {
  return `Landings today: ${value(kpi.total)} · system landings: ${value(kpi.system)} · command-free landings: ${value(kpi.commandFree)} · required-command landings: ${value(kpi.requiredCommand)} · commands per hour by kind: ${commandsLine(kpi.commandsPerHour)}`;
}
