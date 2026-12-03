// GUARDIAN-V4 ② a sub as its own child process.
//
// S: the subs' real work is synchronous (spawnSync probes in pulse.ts · hosts.ts) — run in the body's process, an async
//    runner still blocks the event loop, so runSubAgentsParallel would neither overlap them nor cut one at its budget.
// C: each sub is an independent child: the body only starts it, reads one result, and kills it when its budget ends.
// A: childProcessRunner — spawn(argv) without blocking, the child's LAST stdout line is its SubAgentResult JSON;
//    exit ≠ 0 · no result line · bad JSON = the sub threw; the budget signal kills the child's whole process group.
import { spawn } from 'node:child_process';
import type { SubAgentResult } from '../../guardian-agent/subagents.js';
import type { AsyncSubAgentRunner } from './sub-tick.js';

export interface ChildRunnerOptions {
  readonly cwd?: string;
  readonly env?: NodeJS.ProcessEnv;
  /** called with the child's pid once it started (tests · the spawn ledger's heartbeat) */
  readonly onSpawn?: (pid: number) => void;
}

function parseResult(stdout: string): SubAgentResult {
  const last = stdout.trim().split('\n').pop() ?? '';
  let v: unknown;
  try { v = JSON.parse(last); } catch { throw new Error(`no result line: ${last.slice(0, 60)}`); }
  const r = v as Partial<SubAgentResult>;
  if (!r || typeof r !== 'object' || !r.kpi || typeof r.kpi.value !== 'string' || !Array.isArray(r.actions)) throw new Error(`bad result: ${last.slice(0, 60)}`);
  return { kpi: { value: r.kpi.value, ok: r.kpi.ok === true ? true : r.kpi.ok === false ? false : null }, actions: r.actions.map(String) };
}

export function childProcessRunner(argv: readonly string[], opts: ChildRunnerOptions = {}): AsyncSubAgentRunner {
  return ({ signal }) => new Promise<SubAgentResult>((resolve, reject) => {
    if (signal.aborted) { reject(new Error('aborted before start')); return; }
    const child = spawn(argv[0]!, argv.slice(1), { cwd: opts.cwd, env: opts.env ?? process.env, stdio: ['ignore', 'pipe', 'pipe'], detached: true });
    let out = ''; let err = '';
    child.stdout.on('data', (b: Buffer) => { out += b.toString(); });
    child.stderr.on('data', (b: Buffer) => { err += b.toString(); if (err.length > 4096) err = err.slice(-4096); });
    const kill = () => { if (child.pid) { try { process.kill(-child.pid, 'SIGKILL'); } catch { try { child.kill('SIGKILL'); } catch { /* already gone */ } } } };
    signal.addEventListener('abort', kill, { once: true });
    if (child.pid) opts.onSpawn?.(child.pid);
    child.on('error', e => { signal.removeEventListener('abort', kill); reject(e); });
    child.on('close', (code, sig) => {
      signal.removeEventListener('abort', kill);
      if (signal.aborted) { reject(new Error('killed at budget')); return; }
      if (code !== 0) { reject(new Error(`exit ${code ?? sig} ${err.trim().split('\n').pop() ?? ''}`.trim())); return; }
      try { resolve(parseResult(out)); } catch (e) { reject(e); }
    });
  });
}
