// kit/pipeline-check — PIPELINE-CHECK (대표 12-06 15:0x «구현·리뷰·랜딩 파이프라인 점검을 eln OP 도 스스로 · 랜딩 시간당 30»).
// Pure part: the policy (graphs/policies/pipeline-check.yaml), the judge (stage checks → severities → bottleneck), the refusal fold
// and the human table. Probes live in probes.ts, the graph handlers in run.ts. No number is written here — every line is the policy's.
import { readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parse as parseYaml } from 'yaml';
import { resolveBoardTokensLive } from '../../release-loop/release-line.js';

const HERE = dirname(fileURLToPath(import.meta.url));
export const REPO_ROOT = resolve(HERE, '..', '..', '..');
export const PIPELINE_CHECK_POLICY = join(REPO_ROOT, 'graphs', 'policies', 'pipeline-check.yaml');
export const PIPELINE_CHECK_GRAPH = join(REPO_ROOT, 'graphs', 'pipeline', 'check.yaml');

export const STAGES = ['supply', 'implement', 'gate', 'review', 'land', 'rail', 'health'] as const;
export type Stage = typeof STAGES[number];

export interface StageCheck { readonly measure: string; readonly atLeast?: number; readonly atMost?: number }
export interface StageDecl { readonly stage: Stage; readonly owner: string; readonly failClosed: boolean; readonly checks: readonly StageCheck[] }

export interface PipelineCheckPolicy {
  readonly run: { everyMin: number; cronMinutes: readonly number[]; budgetSec: number; probeBudgetSec: number; lockStaleSec: number; stateDir: string; readTailBytes: number; ledgerKeep: number };
  readonly sources: { readonly paths: Readonly<Record<string, string>>; readonly gitTimeoutSec: number };
  readonly hosts: { purpose: string; sshArgv: readonly string[]; sshTimeoutSec: number; loadPerCpuMax: number; batchPattern: string; capsulePattern: string };
  readonly health: { agents: readonly string[]; windowMin: number; timeoutMarker: string };
  readonly rail: { okMarker: string; failMarker: string; landedSinceInstallMin: number };
  readonly refusals: { windowMin: number; top: number; events: readonly string[]; reasonChars: number; noVerdictMarker: string };
  readonly landTargetPerHour: number;
  readonly stages: readonly StageDecl[];
  readonly act: { minSeverity: number; mailFrom: string; cooldownMin: number; maxMailsPerRun: number; supply: { goalsPerDispatch: number; version: string } };
  readonly brain: { timeoutSec: number };
  readonly kpiLine: { staleMin: number };
}

type Rec = Record<string, unknown>;
const rec = (v: unknown, where: string): Rec => { if (!v || typeof v !== 'object' || Array.isArray(v)) throw new Error(`pipeline-check policy: ${where} must be a mapping`); return v as Rec; };
const num = (r: Rec, k: string, where: string): number => { const v = r[k]; if (typeof v !== 'number' || !Number.isFinite(v)) throw new Error(`pipeline-check policy: ${where}.${k} must be a number`); return v; };
const str = (r: Rec, k: string, where: string): string => { const v = r[k]; if (typeof v !== 'string' || !v) throw new Error(`pipeline-check policy: ${where}.${k} must be a string`); return v; };
const strs = (r: Rec, k: string, where: string): string[] => { const v = r[k]; if (!Array.isArray(v) || !v.every(x => typeof x === 'string')) throw new Error(`pipeline-check policy: ${where}.${k} must be a string list`); return v as string[]; };

export function parsePipelineCheckPolicy(doc: unknown): PipelineCheckPolicy {
  const d = rec(doc, 'root');
  const run = rec(d.run, 'run'); const src = rec(d.sources, 'sources'); const h = rec(d.hosts, 'hosts'); const he = rec(d.health, 'health');
  const ra = rec(d.rail, 'rail'); const rf = rec(d.refusals, 'refusals'); const act = rec(d.act, 'act'); const sup = rec(act.supply, 'act.supply');
  const landTarget = num(d, 'land_target_per_hour', 'root');
  const value = (v: unknown, where: string): number | undefined => {
    if (v === undefined) return undefined;
    if (v === '$land_target') return landTarget;
    if (typeof v !== 'number' || !Number.isFinite(v)) throw new Error(`pipeline-check policy: ${where} must be a number or $land_target`);
    return v;
  };
  if (!Array.isArray(d.stages)) throw new Error('pipeline-check policy: stages must be a list');
  const stages = d.stages.map((s, i): StageDecl => {
    const r = rec(s, `stages[${i}]`);
    const stage = str(r, 'stage', `stages[${i}]`) as Stage;
    if (!STAGES.includes(stage)) throw new Error(`pipeline-check policy: stages[${i}].stage ${stage} is not one of ${STAGES.join(' · ')}`);
    if (!Array.isArray(r.checks) || !r.checks.length) throw new Error(`pipeline-check policy: stages[${i}].checks must be a non-empty list`);
    const checks = r.checks.map((c, j): StageCheck => {
      const cr = rec(c, `stages[${i}].checks[${j}]`);
      const atLeast = value(cr.at_least, `stages[${i}].checks[${j}].at_least`); const atMost = value(cr.at_most, `stages[${i}].checks[${j}].at_most`);
      if ((atLeast === undefined) === (atMost === undefined)) throw new Error(`pipeline-check policy: stages[${i}].checks[${j}] needs exactly one of at_least · at_most`);
      return { measure: str(cr, 'measure', `stages[${i}].checks[${j}]`), ...(atLeast !== undefined ? { atLeast } : {}), ...(atMost !== undefined ? { atMost } : {}) };
    });
    return { stage, owner: str(r, 'owner', `stages[${i}]`), failClosed: r.fail_closed === true, checks };
  });
  const sources: Record<string, string> = {};
  for (const [k, v] of Object.entries(src)) if (typeof v === 'string') sources[k] = v;
  const cron = run.cron_minutes;
  if (!Array.isArray(cron) || !cron.every(x => typeof x === 'number')) throw new Error('pipeline-check policy: run.cron_minutes must be a number list');
  return {
    run: { everyMin: num(run, 'every_min', 'run'), cronMinutes: cron as number[], budgetSec: num(run, 'budget_sec', 'run'), probeBudgetSec: num(run, 'probe_budget_sec', 'run'),
      lockStaleSec: num(run, 'lock_stale_sec', 'run'), stateDir: str(run, 'state_dir', 'run'), readTailBytes: num(run, 'read_tail_bytes', 'run'), ledgerKeep: num(run, 'ledger_keep', 'run') },
    sources: { paths: sources, gitTimeoutSec: num(src, 'git_timeout_sec', 'sources') },
    hosts: { purpose: str(h, 'purpose', 'hosts'), sshArgv: strs(h, 'ssh_argv', 'hosts'), sshTimeoutSec: num(h, 'ssh_timeout_sec', 'hosts'), loadPerCpuMax: num(h, 'load_per_cpu_max', 'hosts'),
      batchPattern: str(h, 'batch_pattern', 'hosts'), capsulePattern: str(h, 'capsule_pattern', 'hosts') },
    health: { agents: strs(he, 'agents', 'health'), windowMin: num(he, 'window_min', 'health'), timeoutMarker: str(he, 'timeout_marker', 'health') },
    rail: { okMarker: str(ra, 'ok_marker', 'rail'), failMarker: str(ra, 'fail_marker', 'rail'), landedSinceInstallMin: num(ra, 'landed_since_install_min', 'rail') },
    refusals: { windowMin: num(rf, 'window_min', 'refusals'), top: num(rf, 'top', 'refusals'), events: strs(rf, 'events', 'refusals'), reasonChars: num(rf, 'reason_chars', 'refusals'),
      noVerdictMarker: str(rf, 'no_verdict_marker', 'refusals') },
    landTargetPerHour: landTarget,
    stages,
    act: { minSeverity: num(act, 'min_severity', 'act'), mailFrom: str(act, 'mail_from', 'act'), cooldownMin: num(act, 'cooldown_min', 'act'), maxMailsPerRun: num(act, 'max_mails_per_run', 'act'),
      supply: { goalsPerDispatch: num(sup, 'goals_per_dispatch', 'act.supply'), version: String(sup.version ?? '') } },
    brain: { timeoutSec: num(rec(d.brain, 'brain'), 'timeout_sec', 'brain') },
    kpiLine: { staleMin: num(rec(d.kpi_line, 'kpi_line'), 'stale_min', 'kpi_line') },
  };
}

/** Board tokens ({board.working} …) resolve at load — the board number lives in one place (`eln release line`), never in this policy. */
export function loadPipelineCheckPolicy(path = PIPELINE_CHECK_POLICY, resolveBoard: (doc: unknown) => unknown = resolveBoardTokensLive): PipelineCheckPolicy {
  return parsePipelineCheckPolicy(resolveBoard(parseYaml(readFileSync(path, 'utf8'))));
}
export function tryLoadPipelineCheckPolicy(path = PIPELINE_CHECK_POLICY): { ok: true; policy: PipelineCheckPolicy } | { ok: false; why: string } {
  try { return { ok: true, policy: loadPipelineCheckPolicy(path) }; } catch (e) { return { ok: false, why: e instanceof Error ? e.message : String(e) }; }
}

/** The cron the trigger must carry for this policy (contract: graphs/triggers/pipeline-check.yaml). */
export function cronOf(p: PipelineCheckPolicy): string { return `${p.run.cronMinutes.join(',')} * * * *`; }

// ── facts ───────────────────────────────────────────────────────────────────────────────────────────────────────────
/** One host as the probes saw it. reachable false = skipped (guardian says down) or the ssh probe failed / timed out. */
export interface HostRow { readonly host: string; readonly reachable: boolean; readonly why?: string; readonly loadPerCpu: number | null; readonly batches: number | null; readonly capsules: number | null; readonly placed: boolean; readonly held: boolean }
export interface RefusalRow { readonly reason: string; readonly n: number }
export interface AgentHealthRow { readonly agent: string; readonly runs: number; readonly failed: number; readonly timeouts: number }

/** Every number the run measured. null = unknown (the source could not be read) — never shown or judged as 0. */
export interface PipelineFacts {
  readonly at: string;
  readonly measures: Readonly<Record<string, number | null>>;
  readonly hosts: readonly HostRow[];
  readonly idleHosts: readonly string[];
  readonly refusalsTop: readonly RefusalRow[];
  readonly agents: readonly AgentHealthRow[];
  readonly goalFileNext: { file: string; goals: number } | null;
  readonly rail: { installed: string | null; lastLine: string | null; lastOk: boolean | null };
  /** source → why it could not be read (shown in the table and the ledger row) */
  readonly unreadable: Readonly<Record<string, string>>;
}

// ── judge ───────────────────────────────────────────────────────────────────────────────────────────────────────────
export interface CheckVerdict { readonly measure: string; readonly value: number | null; readonly want: string; readonly severity: number | null }
export interface StageVerdict { readonly stage: Stage; readonly owner: string; readonly severity: number | null; readonly checks: readonly CheckVerdict[]; readonly unknown: boolean }
export interface Judgement {
  /** `unknown` = a fail-closed stage could not be measured — the run acts nothing. `none` = no stage below its line. */
  readonly bottleneck: Stage | 'none' | 'unknown';
  readonly owner: string | null;
  readonly severity: number;
  readonly stages: readonly StageVerdict[];
  readonly unknownStages: readonly Stage[];
  /** supply empty ⊕ an idle host ⊕ a goal file left → dispatch the next goal file through the fleet conductor's queue */
  readonly supplyDispatch: boolean;
  readonly why: string;
}

export function checkSeverity(c: StageCheck, value: number | null): number | null {
  if (value === null || !Number.isFinite(value)) return null;
  if (c.atLeast !== undefined) return c.atLeast <= 0 ? 0 : Math.max(0, Math.min(1, 1 - value / c.atLeast));
  const max = c.atMost!;
  if (value <= max) return 0;
  return max <= 0 ? 1 : Math.min(1, (value - max) / max);
}

const round = (x: number): number => Math.round(x * 100) / 100;

export function judge(f: PipelineFacts, p: PipelineCheckPolicy): Judgement {
  const stages = p.stages.map((s): StageVerdict => {
    const checks = s.checks.map((c): CheckVerdict => {
      const value = f.measures[c.measure] ?? null;
      const sev = checkSeverity(c, value);
      return { measure: c.measure, value, want: c.atLeast !== undefined ? `≥${c.atLeast}` : `≤${c.atMost}`, severity: sev === null ? null : round(sev) };
    });
    const known = checks.filter(c => c.severity !== null).map(c => c.severity!);
    // fail-closed stages: the FIRST check is the primary measure — unreadable = the stage is unknown
    const unknown = checks[0]!.value === null;
    return { stage: s.stage, owner: s.owner, severity: known.length ? Math.max(...known) : null, checks, unknown };
  });
  const unknownStages = stages.filter((s, i) => s.unknown && p.stages[i]!.failClosed).map(s => s.stage);
  if (unknownStages.length) {
    return { bottleneck: 'unknown', owner: null, severity: 0, stages, unknownStages, supplyDispatch: false,
      why: `fail-closed: ${unknownStages.join(' · ')} unreadable (${Object.entries(f.unreadable).map(([k, v]) => `${k}: ${v}`).join(' · ').slice(0, 300) || 'no reading'}) — no action` };
  }
  let best: StageVerdict | null = null;
  for (const s of stages) if (s.severity !== null && s.severity > 0 && (!best || s.severity > best.severity!)) best = s;
  const queue = f.measures.conductor_feature_queue ?? null;
  const supplyDispatch = queue === 0 && f.idleHosts.length > 0 && !!f.goalFileNext && f.goalFileNext.goals > 0;
  // a stage that could not be read is never called healthy: no stage below its line ⊕ some unread = «unknown» (no action)
  const unread = stages.filter(s => s.severity === null || s.checks.some(c => c.value === null)).map(s => s.stage);
  if (!best) return unread.length
    ? { bottleneck: 'unknown', owner: null, severity: 0, stages, unknownStages: unread, supplyDispatch: false, why: `no measured stage below its line, but ${unread.join(' · ')} not fully read — not called healthy · no action` }
    : { bottleneck: 'none', owner: null, severity: 0, stages, unknownStages, supplyDispatch, why: 'every stage at or above its line' };
  const worst = best.checks.filter(c => c.severity === best!.severity).map(c => `${c.measure} ${c.value ?? '?'} (want ${c.want})`).join(' · ');
  return { bottleneck: best.stage, owner: best.owner, severity: best.severity!, stages, unknownStages: unread, supplyDispatch, why: `${best.stage} furthest below its line: ${worst}${unread.length ? ` (not fully read: ${unread.join(' · ')})` : ''}` };
}

// ── refusals ────────────────────────────────────────────────────────────────────────────────────────────────────────
/** A reason's class: its `cls` when the writer gave one, else the first words of `why` with numbers / PR refs / shas folded. */
export function reasonKey(row: { cls?: unknown; why?: unknown }, chars: number): string {
  if (typeof row.cls === 'string' && row.cls) return row.cls;
  const why = typeof row.why === 'string' ? row.why : '';
  return why.replace(/#\d+/g, '#N').replace(/\b[0-9a-f]{7,40}\b/g, 'SHA').replace(/\d+/g, 'N').replace(/\s+/g, ' ').trim().slice(0, chars) || '(no reason)';
}

/** Fold jsonl rows (train.jsonl ⊕ ledger.jsonl) in [sinceMs, nowMs] into the top refusal reasons and the no-verdict count. */
export function foldRefusals(rows: readonly Rec[], sinceMs: number, p: PipelineCheckPolicy['refusals']): { top: RefusalRow[]; noVerdict: number } {
  const counts = new Map<string, number>(); let noVerdict = 0;
  const add = (r: { cls?: unknown; why?: unknown }): void => {
    const k = reasonKey(r, p.reasonChars); counts.set(k, (counts.get(k) ?? 0) + 1);
    if (typeof r.why === 'string' && r.why.includes(p.noVerdictMarker)) noVerdict += 1;
  };
  for (const r of rows) {
    const at = typeof r.at === 'string' ? Date.parse(r.at) : NaN;
    if (!Number.isFinite(at) || at < sinceMs || typeof r.event !== 'string' || !p.events.includes(r.event)) continue;
    if (r.event === 'train.intake-skip' && Array.isArray(r.skipped)) {
      for (const s of r.skipped) {
        if (s && typeof s === 'object' && (s as Rec).kind !== 'defer') add(s as Rec);
      }
      continue;
    }
    add(r);
  }
  const top = [...counts.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).slice(0, p.top).map(([reason, n]) => ({ reason, n }));
  return { top, noVerdict };
}

// ── output ──────────────────────────────────────────────────────────────────────────────────────────────────────────
export interface ActionRecord { readonly kind: 'dispatch' | 'prescribe' | 'record'; readonly owner: string | null; readonly detail: string; readonly mailed: boolean }

export interface LedgerRow {
  readonly at: string; readonly runId: string; readonly bottleneck: Judgement['bottleneck']; readonly owner: string | null; readonly severity: number;
  readonly measures: Readonly<Record<string, number | null>>; readonly refusalTop1: RefusalRow | null; readonly actions: readonly ActionRecord[];
  readonly decidedBy: 'rule' | 'brain' | 'heuristic' | 'fail-closed'; readonly why: string; readonly unreadable: readonly string[]; readonly ms: number;
}

const fmt = (v: number | null): string => (v === null ? '?' : Number.isInteger(v) ? String(v) : v.toFixed(2));

/** The short table eln OP reads (CLI ⊕ last.json). One line per stage, then bottleneck · action · refusals top. */
export function renderTable(f: PipelineFacts, j: Judgement, actions: readonly ActionRecord[], landTarget: number): string {
  const lines: string[] = [`pipeline check ${f.at} · target ${landTarget} lands/h — bottleneck: ${j.bottleneck}${j.owner ? ` → ${j.owner}` : ''}${j.severity ? ` (severity ${j.severity})` : ''}`];
  lines.push('stage      owner           sev   checks');
  for (const s of j.stages) {
    const checks = s.checks.map(c => `${c.measure}=${fmt(c.value)}${c.severity ? `✗(${c.want})` : ''}`).join(' · ');
    lines.push(`${s.stage.padEnd(10)} ${s.owner.padEnd(15)} ${(s.severity === null ? '?' : s.severity.toFixed(2)).padEnd(5)} ${checks}`);
  }
  const reach = f.hosts.map(h => `${h.host}${h.reachable ? `(${fmt(h.loadPerCpu)}/cpu b${fmt(h.batches)} c${fmt(h.capsules)}${h.placed ? ' placed' : ''}${h.held ? ' held' : ''})` : '(skip)'}`).join(' ');
  if (reach) lines.push(`hosts: ${reach}`);
  lines.push(`idle hosts: ${f.idleHosts.join(' ') || '0'} · goal file next: ${f.goalFileNext ? `${f.goalFileNext.file} (${f.goalFileNext.goals})` : 'none'}`);
  if (f.refusalsTop.length) lines.push(`refusals 1h: ${f.refusalsTop.map(r => `${r.n}× ${r.reason}`).join(' | ')}`);
  if (f.agents.length) lines.push(`agents 1h: ${f.agents.map(a => `${a.agent} ${a.runs}r/${a.failed}f/${a.timeouts}t`).join(' · ')}`);
  lines.push(`rail: installed ${f.rail.installed?.slice(0, 12) ?? '?'} · last ${f.rail.lastOk === null ? '?' : f.rail.lastOk ? 'ok' : 'failed'} · landed since install ${fmt(f.measures.landed_since_install ?? null)}`);
  const unread = Object.keys(f.unreadable);
  if (unread.length) lines.push(`unknown: ${unread.join(' · ')}`);
  lines.push(`why: ${j.why}`);
  lines.push(`action: ${actions.length ? actions.map(a => `${a.kind}${a.owner ? `→${a.owner}` : ''}${a.mailed ? ' (mailed)' : ''}: ${a.detail}`).join(' | ') : 'none'}`);
  return lines.join('\n');
}

/** The one line `eln fed kpi` prints (from last.json) — stale rows say so. */
export function kpiLine(row: Pick<LedgerRow, 'at' | 'bottleneck' | 'owner' | 'severity' | 'actions' | 'measures'>, nowMs: number, staleMin: number): string {
  const age = Math.round((nowMs - Date.parse(row.at)) / 60_000);
  const act = row.actions.map(a => `${a.kind}${a.owner ? `→${a.owner}` : ''}`).join(' · ') || 'none';
  const lands = row.measures.lands_60m ?? null;
  return `🛤 Pipeline: bottleneck ${row.bottleneck}${row.owner ? ` → ${row.owner}` : ''}${row.severity ? ` (sev ${row.severity})` : ''} · lands 60m ${fmt(lands)} · action ${act} · ${age}m ago${age > staleMin ? ' ⚠ stale (eln pipeline check)' : ''}`;
}

/** The prescription body — one bundled message to the bottleneck owner. */
export function prescriptionBody(f: PipelineFacts, j: Judgement, p: PipelineCheckPolicy, brainWhy: string | null): string {
  const stage = j.stages.find(s => s.stage === j.bottleneck);
  const nums = stage ? stage.checks.map(c => `${c.measure} ${fmt(c.value)} (want ${c.want})`).join(' · ') : '';
  const top = f.refusalsTop[0];
  return [
    `[pipeline-check · ${j.bottleneck} → ${j.owner}] ${j.why}`,
    `Stage numbers: ${nums}. Lands 60m ${fmt(f.measures.lands_60m ?? null)} / target ${p.landTargetPerHour}.`,
    ...(top ? [`Refusal top-1 (1h): ${top.n}× ${top.reason}`] : []),
    ...(brainWhy ? [`Why now: ${brainWhy}`] : []),
    `Ask: name the cause, your action and a deadline in your own ledger/mail reply; the next check (${p.run.everyMin} min) re-measures. No merge, no waiver from this check.`,
  ].join('\n');
}
