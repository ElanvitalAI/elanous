// kit/pipeline-check run — the graph handlers for graphs/pipeline/check.yaml and the one entry (`eln pipeline check` · the trigger).
// One run at a time per state root (a held lock = `locked`, nothing written). Outputs under {stateRoot}/<run.state_dir>/:
// last.json (facts ⊕ judgement ⊕ table) · ledger.jsonl (one row per run) · state.json (the OP branch list for the next delta).
import { appendFileSync, existsSync, mkdirSync, readFileSync, renameSync, statSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import type { InProcessHandler, InProcessHandlerResult } from '../../graph-runner/in-process-registry.js';
import { judge, kpiLine, renderTable, tryLoadPipelineCheckPolicy, PIPELINE_CHECK_GRAPH, type ActionRecord, type Judgement, type LedgerRow, type PipelineCheckPolicy, type PipelineFacts } from './index.js';
import { collectFacts, liveProbePorts, type ProbePorts, type ProbeRoots } from './probes.js';

export interface PipelineCheckResult {
  status: string;
  path: string[];
  facts: PipelineFacts | null;
  judgement: Judgement | null;
  row: LedgerRow | null;
  table: string;
  lockHeld?: { pid: number | null; ageSec: number };
}

export interface RunPipelineCheckOptions {
  readonly roots?: Partial<ProbeRoots>;
  readonly ports?: ProbePorts;
  readonly policy?: PipelineCheckPolicy;
  readonly graphPath?: string;
  readonly runGraph?: typeof import('../../graph-runner/runner.js').runGraph;
  /** graph-run root (tests) */
  readonly graphRoot?: string;
}

const ok = (outcome: string, result: Record<string, unknown> = {}): InProcessHandlerResult => ({ ok: true, outcome, result });

function writeJson(p: string, v: unknown): void { const t = `${p}.${process.pid}.tmp`; writeFileSync(t, `${JSON.stringify(v, null, 1)}\n`); renameSync(t, p); }

export function liveRoots(over: Partial<ProbeRoots> = {}): ProbeRoots {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const { effectiveInstanceRoot } = require('../../instance/resolve.js') as typeof import('../../instance/resolve.js');
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const { seatStateRoot } = require('../../seat/seat-identity.js') as typeof import('../../seat/seat-identity.js');
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const { fedGitDir } = require('../../fed-state/kpi.js') as typeof import('../../fed-state/kpi.js');
  return {
    stateRoot: over.stateRoot ?? effectiveInstanceRoot(),
    seatState: over.seatState ?? process.env.ELANOUS_SEAT_STATE ?? seatStateRoot(),
    elanousHome: over.elanousHome ?? process.env.ELANOUS_HOME ?? join(homedir(), '.local', 'share', 'elanous'),
    gitDir: over.gitDir ?? fedGitDir(),
    ...(over.home ? { home: over.home } : {}),
  };
}

export function pipelineCheckHandlers(p: PipelineCheckPolicy, roots: ProbeRoots, ports: ProbePorts, out: PipelineCheckResult, runId: () => string, started: number): Record<string, InProcessHandler> {
  const dir = join(roots.stateRoot, p.run.stateDir);
  let branches: readonly string[] | null = null;
  return {
    'pipeline-check-probe': async () => {
      const f = await collectFacts(p, roots, ports);
      branches = f.branches;
      const { branches: _b, ...facts } = f; void _b;
      out.facts = facts;
      return ok('ok', { unreadable: Object.keys(facts.unreadable).length });
    },
    'pipeline-check-verify': () => {
      const j = judge(out.facts!, p);
      out.judgement = j;
      return ok(j.bottleneck === 'unknown' ? 'unknown' : 'ok', { unknown_stages: j.unknownStages.length });
    },
    'pipeline-check-judge': () => {
      const j = out.judgement!;
      return ok('ok', { bottleneck: j.bottleneck, owner: j.owner ?? '', severity: j.severity, supply_dispatch: j.supplyDispatch ? 1 : 0 });
    },
    'pipeline-check-record': () => {
      const f = out.facts!; const j = out.judgement!;
      const actions: ActionRecord[] = [{ kind: 'record', owner: j.owner, detail: j.bottleneck === 'unknown' ? 'fail-closed — no action' : 'ledger row ⊕ KPI line', mailed: false }];
      const row: LedgerRow = {
        at: f.at, runId: runId(), bottleneck: j.bottleneck, owner: j.owner, severity: j.severity, measures: f.measures, refusalTop1: f.refusalsTop[0] ?? null,
        actions, decidedBy: j.bottleneck === 'unknown' ? 'fail-closed' : 'rule', why: j.why, unreadable: Object.keys(f.unreadable), ms: Date.now() - started,
      };
      out.row = row;
      out.table = renderTable(f, j, actions, p.landTargetPerHour);
      mkdirSync(dir, { recursive: true });
      appendFileSync(join(dir, 'ledger.jsonl'), `${JSON.stringify(row)}\n`);
      writeJson(join(dir, 'last.json'), { row, facts: f, judgement: j, table: out.table });
      if (branches) writeJson(join(dir, 'state.json'), { at: f.at, branches });
      trimLedger(join(dir, 'ledger.jsonl'), p.run.ledgerKeep);
      return ok('ok', { bottleneck: j.bottleneck });
    },
  };
}

function trimLedger(path: string, keep: number): void {
  try {
    const lines = readFileSync(path, 'utf8').split('\n').filter(Boolean);
    if (lines.length > keep * 1.1) writeFileSync(path, `${lines.slice(-keep).join('\n')}\n`);
  } catch { /* trimming is housekeeping */ }
}

/** Run graphs/pipeline/check.yaml once. An unreadable policy = `fail-closed` (nothing measured, nothing written). */
export async function runPipelineCheck(opts: RunPipelineCheckOptions = {}): Promise<PipelineCheckResult> {
  const out: PipelineCheckResult = { status: 'pending', path: [], facts: null, judgement: null, row: null, table: '' };
  let p = opts.policy;
  if (!p) { const l = tryLoadPipelineCheckPolicy(); if (!l.ok) { out.status = 'fail-closed'; out.table = `pipeline check: policy unreadable — ${l.why}`; return out; } p = l.policy; }
  const roots = { ...liveRoots(opts.roots), ...(opts.roots ?? {}) } as ProbeRoots;
  const dir = join(roots.stateRoot, p.run.stateDir);
  mkdirSync(dir, { recursive: true });
  const ports = opts.ports ?? liveProbePorts(join(dir, 'state.json'), null);
  const { acquireLockSync } = await import('../../storage/file-lock.js');
  const lockPath = join(dir, 'run.lock');
  let release: () => void;
  try { release = acquireLockSync(lockPath, { breakDeadHolder: true, staleMs: p.run.lockStaleSec * 1000, maxTries: 1 }); } catch {
    out.status = 'locked';
    try { const st = statSync(lockPath); const pid = Number.parseInt(readFileSync(lockPath, 'utf8').trim(), 10); out.lockHeld = { pid: Number.isFinite(pid) ? pid : null, ageSec: Math.round((Date.now() - st.mtimeMs) / 1000) }; } catch { /* released */ }
    out.table = `pipeline check: another run holds the lock${out.lockHeld ? ` (pid ${out.lockHeld.pid ?? '?'} · ${out.lockHeld.ageSec}s)` : ''} — skipped`;
    return out;
  }
  const started = Date.now();
  try {
    const runId = `pc-${new Date(started).toISOString().replace(/[-:.TZ]/g, '').slice(0, 14)}-${process.pid}`;
    const handlers = pipelineCheckHandlers(p, roots, ports, out, () => runId, started);
    const run = opts.runGraph ?? (await import('../../graph-runner/runner.js')).runGraph;
    const state = await run(opts.graphPath ?? PIPELINE_CHECK_GRAPH, { quiet: true, input: { ask: 'pipeline check' },
      deps: { ...(opts.graphRoot ? { root: opts.graphRoot } : {}), inProcessHandlers: handlers } } as Parameters<typeof run>[1]);
    out.status = state.status; out.path = state.path;
    return out;
  } finally { release(); }
}

/** `eln fed kpi` seam: the pipeline line from last.json · null = no run yet / unreadable. */
export function savedPipelineLine(stateRoot: string, nowMs = Date.now()): string | null {
  const l = tryLoadPipelineCheckPolicy(); if (!l.ok) return null;
  const path = join(stateRoot, l.policy.run.stateDir, 'last.json');
  if (!existsSync(path)) return null;
  try { const last = JSON.parse(readFileSync(path, 'utf8')) as { row?: LedgerRow }; return last.row ? kpiLine(last.row, nowMs, l.policy.kpiLine.staleMin) : null; } catch { return null; }
}

/** `eln pipeline check [--json] [--state-root <dir>]` — exit 0 when the run finished (any bottleneck), 1 when it failed. */
export async function runPipelineCheckCli(opts: { json?: boolean; stateRoot?: string }): Promise<number> {
  const r = await runPipelineCheck({ ...(opts.stateRoot ? { roots: { stateRoot: opts.stateRoot } } : {}) });
  const outcome = r.status === 'completed' || r.status === 'done' || r.status === 'locked' ? 'ok' : r.status === 'fail-closed' ? 'fail' : (r.row ? 'ok' : 'fail');
  if (opts.json) console.log(JSON.stringify({ outcome, status: r.status, path: r.path, bottleneck: r.row?.bottleneck ?? null, owner: r.row?.owner ?? null, severity: r.row?.severity ?? null,
    measures: r.row?.measures ?? null, refusalTop1: r.row?.refusalTop1 ?? null, actions: r.row?.actions ?? [], why: r.row?.why ?? r.table, ms: r.row?.ms ?? null }));
  else console.log(r.table || `pipeline check: ${r.status}`);
  return outcome === 'ok' ? 0 : 1;
}
