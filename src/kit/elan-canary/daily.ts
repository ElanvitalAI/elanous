// Daily live mission sample. The first attempt owns its UTC day, including failures;
// retries cannot replace a red sample with a green one. Running rows stay unmeasured.
import { Database } from 'bun:sqlite';
import { existsSync, mkdirSync, readFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import { parseDocument } from 'yaml';
import { debug } from '../../debug/log.js';
import type { openTemplateElan } from '../../loop-agent/v5/elan-template-run.js';

export interface CanaryPolicy { template: string; owner: string; goal: string; doneWhen: string[] }
export function loadCanaryPolicy(): CanaryPolicy {
  const doc = parseDocument(readFileSync(new URL('../../../graphs/policies/elan-canary-mission.yaml', import.meta.url), 'utf8'));
  if (doc.errors.length) throw new Error('Invalid canary policy YAML');
  const p = doc.toJS();
  if (!p || !['template', 'owner', 'goal'].every(k => typeof p[k] === 'string' && p[k].trim()) ||
      !Array.isArray(p.done_when) || !p.done_when.length || !p.done_when.every((s: unknown) => typeof s === 'string' && s.trim())) {
    throw new Error('Canary policy needs template, owner, goal and done_when');
  }
  return { template: p.template, owner: p.owner, goal: p.goal, doneWhen: p.done_when };
}
export interface CanaryRow {
  day: string; startedAt: string; finishedAt: string | null; runId: string | null;
  status: 'running' | 'done' | 'failed'; mode: 'live' | null; hints: number | null;
  completionRate: number | null; hintFreeCompletionRate: number | null; reason: string;
}
export async function runDailyCanary(opts: {
  stateRoot: string; open?: typeof openTemplateElan; now?: () => Date; policy?: CanaryPolicy; repo?: () => string | null;
}): Promise<CanaryRow> {
  const policy = opts.policy ?? loadCanaryPolicy();
  const now = opts.now ?? (() => new Date());
  const startedAt = now().toISOString(), day = startedAt.slice(0, 10);
  const dir = join(opts.stateRoot, 'elan-canary');
  mkdirSync(dir, { recursive: true });
  const db = new Database(join(dir, 'daily.sqlite'));
  db.exec('PRAGMA busy_timeout=5000; CREATE TABLE IF NOT EXISTS days (day TEXT PRIMARY KEY, row TEXT NOT NULL)');
  const row: CanaryRow = { day, startedAt, finishedAt: null, runId: null, status: 'running', mode: null, hints: null,
    completionRate: null, hintFreeCompletionRate: null, reason: 'Mission has not finished' };
  try {
    const claimed = db.query('INSERT OR IGNORE INTO days VALUES (?, ?)').run(day, JSON.stringify(row)).changes;
    if (!claimed) return JSON.parse(db.query<{ row: string }, [string]>('SELECT row FROM days WHERE day = ?').get(day)!.row);
    debug.log('elan.canary', 'daily.started', { day });
    try {
      const open = opts.open ?? (await import('../../loop-agent/v5/elan-template-run.js')).openTemplateElan;
      // The installed package is not a checkout; use an isolated worktree of the HQ repository.
      const repo = opts.repo ? opts.repo() : (await import('../../land-graph/land-repo.js')).liveLandRepo().root;
      if (!repo || !(await import('../../loop-agent/v5/elan-template-run.js')).insideGitCheckout(repo)) {
        row.status = 'failed';
        row.reason = 'Headquarters repository unavailable; sample not measured';
        row.finishedAt = now().toISOString();
        db.query('UPDATE days SET row = ? WHERE day = ?').run(JSON.stringify(row), day);
        return row;
      }
      const { createWorktree, removeWorktree } = await import('../../git-fs/worktree.js');
      let worktree: string;
      try {
        worktree = createWorktree({ repoRoot: repo, worktreeRoot: join(dir, 'worktrees'), branch: `canary/${day}-${randomUUID()}` }).path;
      } catch (error) {
        row.status = 'failed';
        row.reason = `Headquarters repository unavailable; sample not measured: ${error instanceof Error ? error.message : String(error)}`;
        row.finishedAt = now().toISOString();
        db.query('UPDATE days SET row = ? WHERE day = ?').run(JSON.stringify(row), day);
        return row;
      }
      try {
        const opened = await open(policy.template, { goal: policy.goal, owner: policy.owner, doneWhen: policy.doneWhen }, { cwd: worktree, canaryWorktree: true });
        if ('refused' in opened) throw new Error(opened.refused);
        row.runId = opened.handle.id;
        db.query('UPDATE days SET row = ? WHERE day = ?').run(JSON.stringify(row), day);
        try {
          const result = await opened.handle.done;
          row.mode = result.mode ?? null;
          row.status = result.verdict;
          row.hints = Array.isArray(result.hints) ? result.hints.length : null;
          row.completionRate = result.verdict === 'done' ? 1 : 0;
          row.hintFreeCompletionRate = result.verdict === 'done' && row.hints === 0 ? 1 : 0;
          row.reason = result.reason;
        } finally { opened.close(); }
      } finally {
        try { removeWorktree(repo, worktree); }
        catch (error) { debug.log('elan.canary', 'worktree.cleanup.failed', { worktree, error: error instanceof Error ? error.message : String(error) }, { level: 'warn' }); }
      }
    } catch (error) {
      row.status = 'failed'; row.completionRate = 0; row.hintFreeCompletionRate = 0;
      row.reason = error instanceof Error ? error.message : String(error);
    }
    row.finishedAt = now().toISOString();
    db.query('UPDATE days SET row = ? WHERE day = ?').run(JSON.stringify(row), day);
    debug.log('elan.canary', 'daily.finished', { ...row });
    return row;
  } finally { db.close(); }
}

/** Read-only observation door; never launches a sample or creates a ledger. */
export function readDailyCanary(stateRoot: string): CanaryRow[] {
  const path = join(stateRoot, 'elan-canary/daily.sqlite');
  if (!existsSync(path)) return [];
  const db = new Database(path, { readonly: true });
  try { return db.query<{ row: string }, []>('SELECT row FROM days ORDER BY day').all().map(r => JSON.parse(r.row)); }
  finally { db.close(); }
}
