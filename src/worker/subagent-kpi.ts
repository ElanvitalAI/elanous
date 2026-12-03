// SUBAGENT-SCALE-OUT KPI — concurrent work per session ⊕ outputs/hour, readable from another process (`eln elan status` ·
// `eln ops subagents`). The session process appends one row when a background subagent starts and one when it ends (local or on a
// worker host) to `<instance root>/subagents/kpi.jsonl`; the reader folds the rows. Bounded: the file keeps its newest
// `kpi.ledger_max_lines` rows (subagent-scale-out.yaml).
import { appendFileSync, existsSync, mkdirSync, readFileSync, renameSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';

export interface SubagentKpiRow {
  readonly at: number;
  readonly ev: 'start' | 'end';
  readonly session: string;
  readonly taskId: string;
  /** 'local' or the worker host name. */
  readonly where: string;
  readonly ok?: boolean;
}

export interface SessionKpi {
  readonly session: string;
  readonly concurrent: number;
  readonly local: number;
  readonly remote: number;
  readonly peakConcurrent: number;
  readonly outputsInWindow: number;
  readonly outputsPerHour: number;
  readonly failedInWindow: number;
}

/** Pure: fold ledger rows into per-session KPIs at `now` over a `windowMin` window. A start with no end older than
 *  `staleMin` is not counted as running (its process died without writing the end). */
export function foldSubagentKpi(rows: readonly SubagentKpiRow[], now: number, windowMin: number, staleMin: number): SessionKpi[] {
  const bySession = new Map<string, SubagentKpiRow[]>();
  for (const r of rows) { const l = bySession.get(r.session) ?? []; l.push(r); bySession.set(r.session, l); }
  const out: SessionKpi[] = [];
  for (const [session, list] of bySession) {
    list.sort((a, b) => a.at - b.at || (a.ev === 'end' ? -1 : 1));
    const open = new Map<string, SubagentKpiRow>();
    let live = 0;
    let peak = 0;
    let outputs = 0;
    let failed = 0;
    for (const r of list) {
      if (r.ev === 'start') { if (!open.has(r.taskId)) { open.set(r.taskId, r); live++; peak = Math.max(peak, live); } continue; }
      if (open.delete(r.taskId)) live--;
      if (now - r.at <= windowMin * 60_000) { if (r.ok === false) failed++; else outputs++; }
    }
    const running = [...open.values()].filter((r) => now - r.at <= staleMin * 60_000);
    if (running.length === 0 && outputs === 0 && failed === 0) continue;
    const local = running.filter((r) => r.where === 'local').length;
    out.push({
      session, concurrent: running.length, local, remote: running.length - local, peakConcurrent: peak,
      outputsInWindow: outputs, outputsPerHour: Math.round((outputs * 60) / windowMin), failedInWindow: failed,
    });
  }
  return out.sort((a, b) => b.concurrent - a.concurrent || b.outputsPerHour - a.outputsPerHour || a.session.localeCompare(b.session));
}

export function formatSessionKpiLine(k: SessionKpi): string {
  return `subagents ${k.session}: ${k.concurrent} running (local ${k.local} · remote ${k.remote}) · peak ${k.peakConcurrent} · outputs/h ${k.outputsPerHour} · failed ${k.failedInWindow}`;
}

export function subagentKpiPath(root: string): string { return join(root, 'subagents', 'kpi.jsonl'); }

export function appendSubagentKpi(path: string, row: SubagentKpiRow, maxLines: number): void {
  try {
    mkdirSync(dirname(path), { recursive: true });
    appendFileSync(path, `${JSON.stringify(row)}\n`);
    // bound the file: past ~2× the cap (cheap size check: 200 bytes a row), keep the newest maxLines rows
    if (statSync(path).size > maxLines * 400) {
      const keep = readFileSync(path, 'utf8').trim().split('\n').slice(-maxLines).join('\n') + '\n';
      writeFileSync(`${path}.tmp`, keep);
      renameSync(`${path}.tmp`, path);
    }
  } catch { /* a KPI write miss never breaks a subagent */ }
}

export function readSubagentKpi(path: string): SubagentKpiRow[] {
  if (!existsSync(path)) return [];
  const rows: SubagentKpiRow[] = [];
  for (const line of readFileSync(path, 'utf8').split('\n')) {
    if (!line.trim()) continue;
    try {
      const r = JSON.parse(line) as SubagentKpiRow;
      if (typeof r.at === 'number' && (r.ev === 'start' || r.ev === 'end') && typeof r.session === 'string' && typeof r.taskId === 'string') rows.push(r);
    } catch { /* a torn last line */ }
  }
  return rows;
}
