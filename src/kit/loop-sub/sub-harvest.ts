// GUARDIAN-V4 ③ launch now · harvest next tick — the subs leave the body's tick without making the tick async.
//
// S: runResidentPulse is synchronous and has 61 callers (17 files · other kits); the subs' work is synchronous spawnSync.
//    runSubAgentsParallel (sub-tick.ts) needs an awaiting caller, so it cannot sit at pulse.ts runSubAgents as-is.
// C: the body's tick only judges: it STARTS the due subs as detached children and READS what earlier children left —
//    no wait on any sub · a sub past its budget is killed (its process group) and closed as a failure alone ·
//    a child that crashed or printed no result fails alone · the retries/incident rule of sub-tick.ts holds.
// A: launchSubs (spawn detached · stdout → <dir>/<line>.out · a <line>.json lease {pid · deadline · attempt}) and
//    harvestSubs (finished → result row · overdue → kill + failure · dead without result → failure), both synchronous.
import { spawn } from 'node:child_process';
import { closeSync, existsSync, mkdirSync, openSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { SubAgentId, SubAgentResult } from '../../guardian-agent/subagents.js';

export interface SubLease {
  readonly line: string;
  readonly agent: SubAgentId;
  readonly pid: number;
  readonly startedMs: number;
  readonly deadlineMs: number;
  readonly attempt: number;
  readonly argv: readonly string[];
}
export interface HarvestRow {
  readonly line: string;
  readonly agent: SubAgentId;
  readonly ok: boolean;
  readonly end: 'ok' | 'threw' | 'budget';
  readonly attempt: number;
  readonly ms: number;
  readonly result: SubAgentResult;
}

const alive = (pid: number) => { try { process.kill(pid, 0); return true; } catch { return false; } };
const leasePath = (dir: string, line: string) => join(dir, `${line}.json`);
const outPath = (dir: string, line: string) => join(dir, `${line}.out`);
const rcPath = (dir: string, line: string) => join(dir, `${line}.rc`);

export function readLeases(dir: string): SubLease[] {
  if (!existsSync(dir)) return [];
  const out: SubLease[] = [];
  for (const f of readdirSync(dir)) if (f.endsWith('.json')) { try { out.push(JSON.parse(readFileSync(join(dir, f), 'utf8')) as SubLease); } catch { /* torn write: harvestSubs clears it */ } }
  return out;
}

/** Start one sub as a detached child; returns at once. The child's exit code lands in <line>.rc via a sh wrapper so a
 *  later tick (a different body process) can tell «exited 0» from «died». */
export function launchSub(dir: string, input: { line: string; agent: SubAgentId; argv: readonly string[]; budgetMs: number; attempt?: number; nowMs: number; env?: NodeJS.ProcessEnv }): SubLease {
  mkdirSync(dir, { recursive: true });
  for (const p of [outPath(dir, input.line), rcPath(dir, input.line)]) rmSync(p, { force: true });
  const fd = openSync(outPath(dir, input.line), 'w');
  const quoted = input.argv.map(a => `'${a.replace(/'/g, `'\\''`)}'`).join(' ');
  const child = spawn('/bin/sh', ['-c', `${quoted}; echo $? > '${rcPath(dir, input.line).replace(/'/g, `'\\''`)}'`], { stdio: ['ignore', fd, 'ignore'], detached: true, env: input.env ?? process.env });
  closeSync(fd);
  child.unref();
  const lease: SubLease = { line: input.line, agent: input.agent, pid: child.pid ?? -1, startedMs: input.nowMs, deadlineMs: input.nowMs + input.budgetMs, attempt: input.attempt ?? 1, argv: input.argv };
  writeFileSync(leasePath(dir, input.line), JSON.stringify(lease));
  return lease;
}

function parseResult(stdout: string): SubAgentResult {
  const last = stdout.trim().split('\n').pop() ?? '';
  const r = JSON.parse(last) as Partial<SubAgentResult>;
  if (!r || typeof r !== 'object' || !r.kpi || typeof r.kpi.value !== 'string' || !Array.isArray(r.actions)) throw new Error(`bad result: ${last.slice(0, 60)}`);
  return { kpi: { value: r.kpi.value, ok: r.kpi.ok === true ? true : r.kpi.ok === false ? false : null }, actions: r.actions.map(String) };
}

/** Read every lease once: finished → its row · past deadline → kill the group, failure · gone without rc → failure.
 *  Still running inside its budget → left alone (no row). Harvested leases are removed. */
export function harvestSubs(dir: string, nowMs: number): HarvestRow[] {
  const rows: HarvestRow[] = [];
  if (existsSync(dir)) for (const f of readdirSync(dir)) {
    if (!f.endsWith('.json')) continue;
    try { JSON.parse(readFileSync(join(dir, f), 'utf8')); } catch {
      const line = f.slice(0, -'.json'.length);
      for (const p of [leasePath(dir, line), outPath(dir, line), rcPath(dir, line)]) rmSync(p, { force: true });
    }
  }
  for (const l of readLeases(dir)) {
    const rcFile = rcPath(dir, l.line);
    const fail = (end: 'threw' | 'budget', why: string): HarvestRow => ({ line: l.line, agent: l.agent, ok: false, end, attempt: l.attempt, ms: nowMs - l.startedMs, result: { kpi: { value: `${end === 'budget' ? 'budget' : 'error'} ${why}`.slice(0, 100), ok: false }, actions: [] } });
    let row: HarvestRow | null = null;
    if (existsSync(rcFile)) {
      const rc = Number(readFileSync(rcFile, 'utf8').trim());
      const out = existsSync(outPath(dir, l.line)) ? readFileSync(outPath(dir, l.line), 'utf8') : '';
      if (rc !== 0) row = fail('threw', `exit ${rc}`);
      else { try { row = { line: l.line, agent: l.agent, ok: true, end: 'ok', attempt: l.attempt, ms: nowMs - l.startedMs, result: parseResult(out) }; } catch (e) { row = fail('threw', `no result line ${(e instanceof Error ? e.message : '').slice(0, 40)}`); } }
    } else if (nowMs >= l.deadlineMs) {
      if (l.pid > 0) { try { process.kill(-l.pid, 'SIGKILL'); } catch { /* already gone */ } }
      row = fail('budget', `${l.deadlineMs - l.startedMs}ms exceeded`);
    } else if (l.pid <= 0 || !alive(l.pid)) {
      row = fail('threw', 'child died without exit code');
    }
    if (!row) continue;
    rows.push(row);
    for (const p of [leasePath(dir, l.line), outPath(dir, l.line), rcFile]) rmSync(p, { force: true });
  }
  return rows;
}

/** One body tick: harvest what earlier children left, relaunch a failed sub while attempts remain, then launch the due
 *  subs that are not already running. Synchronous; never waits on a sub. */
export function subTick(dir: string, input: {
  due: ReadonlyArray<{ agent: SubAgentId; line: string }>;
  argvFor: (agent: SubAgentId) => readonly string[] | null;
  budgetMs: number;
  retryMax: number;
  nowMs: number;
  env?: NodeJS.ProcessEnv;
}): { harvested: HarvestRow[]; incidents: SubAgentId[]; launched: SubLease[] } {
  const harvested = harvestSubs(dir, input.nowMs);
  const launched: SubLease[] = [];
  const incidents: SubAgentId[] = [];
  for (const h of harvested) {
    if (h.ok) continue;
    const argv = input.argvFor(h.agent);
    if (argv && h.attempt <= input.retryMax) launched.push(launchSub(dir, { line: h.line, agent: h.agent, argv, budgetMs: input.budgetMs, attempt: h.attempt + 1, nowMs: input.nowMs, ...(input.env ? { env: input.env } : {}) }));
    else incidents.push(h.agent);
  }
  const running = new Set(readLeases(dir).map(l => l.agent));
  for (const d of input.due) {
    if (running.has(d.agent)) continue;
    const argv = input.argvFor(d.agent);
    if (!argv) continue;
    launched.push(launchSub(dir, { line: d.line, agent: d.agent, argv, budgetMs: input.budgetMs, nowMs: input.nowMs, ...(input.env ? { env: input.env } : {}) }));
    running.add(d.agent);
  }
  return { harvested, incidents, launched };
}
