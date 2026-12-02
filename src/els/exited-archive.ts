/** Durable evidence and policy for a pane removed after its exit retention period (ELS-EXITED-PANE-REAP). */
import { createHash } from 'node:crypto';
import { chmodSync, existsSync, mkdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { parse as parseYaml } from 'yaml';
import type { Pane } from './space.js';

export interface ExitedPaneReapPolicy {
  readonly retentionMinutes: number;
  readonly retentionMs: number;
  readonly archiveDir: string;
  readonly operatorCloseExitedOnly: boolean;
}

const defaultReapPolicy: ExitedPaneReapPolicy = {
  retentionMinutes: 30,
  retentionMs: 1_800_000,
  archiveDir: 'els/reaped-panes',
  operatorCloseExitedOnly: true,
};

export const exitedPaneReapPolicyPath = (repoRoot = resolve(import.meta.dir, '../..')): string =>
  join(repoRoot, 'graphs', 'policies', 'els-exited-pane-reap.yaml');

/** Parse graphs/policies/els-exited-pane-reap.yaml; unreadable or invalid file falls back to the 30-min default. */
export function loadExitedPaneReapPolicy(path = exitedPaneReapPolicyPath()): ExitedPaneReapPolicy {
  try {
    if (!existsSync(path)) return defaultReapPolicy;
    const raw = parseYaml(readFileSync(path, 'utf8')) as {
      retention_minutes?: unknown;
      archive_dir?: unknown;
      operator_close_exited_only?: unknown;
    } | null;
    if (!raw || typeof raw !== 'object') return defaultReapPolicy;
    const mins = typeof raw.retention_minutes === 'number' && Number.isFinite(raw.retention_minutes) && Math.sign(raw.retention_minutes) !== -1
      ? raw.retention_minutes
      : defaultReapPolicy.retentionMinutes;
    const archiveDir = typeof raw.archive_dir === 'string' && raw.archive_dir.trim()
      ? raw.archive_dir.trim()
      : defaultReapPolicy.archiveDir;
    const operatorCloseExitedOnly = typeof raw.operator_close_exited_only === 'boolean'
      ? raw.operator_close_exited_only
      : defaultReapPolicy.operatorCloseExitedOnly;
    return { retentionMinutes: mins, retentionMs: Math.round(mins * 60_000), archiveDir, operatorCloseExitedOnly };
  } catch {
    return defaultReapPolicy;
  }
}

export function archiveExitedPane(stateRoot: string, pane: Pane): string {
  if (pane.state !== 'exited' || pane.exitedAt === undefined) throw new Error('pane is not a timed exit');
  const dir = join(stateRoot, loadExitedPaneReapPolicy().archiveDir);
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  chmodSync(dir, 0o700);
  // A journal id is validated for uniqueness, not for path syntax. Hash it before making a path.
  const key = createHash('sha256').update(`${pane.id}\0${pane.exitedAt}`).digest('hex');
  const target = join(dir, `${key}.json`);
  const temporary = join(dir, `${key}.${process.pid}.${Math.random().toString(16).slice(2)}.tmp`);
  const record = { pane: pane.id, tab: pane.tabId, exitedAt: pane.exitedAt,
    title: pane.title, cwd: pane.cwd, command: pane.command, screen: pane.scrollback };
  try {
    writeFileSync(temporary, `${JSON.stringify(record)}\n`, { mode: 0o600, flag: 'wx' });
    chmodSync(temporary, 0o600);
    renameSync(temporary, target);
  } catch (error) {
    try { unlinkSync(temporary); } catch { /* not written or already renamed */ }
    throw error;
  }
  return target;
}
