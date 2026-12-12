// kit/pipeline-check · owner contract — PRESCRIPTION-TO-OWNER-KPI ① (0.4.12 P0 · RCA seat-state/OP/COORDINATOR-ELAN-RCA-1211.md S2).
//
// S: graphs/policies/pipeline-check.yaml names an owner per stage and that stage's lines (supply → DSP: conductor_queue ≥ 15 ·
//    idle_hosts ≤ 0). The check measures them every 30 min (last.json). 12-11 03:20Z the supply stage stood at idle_hosts 4–13
//    for hours while DSP's brain took a «periodic: 위반 없이 추세를 본다» turn — the lines were not in DSP's KPIs.
// C: the contract lived in one file, the owner's KPIs in another (agent.yaml) — two sources, and only the check read the first.
// Q: how does the stage owner see its own stage lines as its KPIs, without copying the numbers into its agent.yaml?
// A: the owner's KPI rows are DERIVED here from the ONE policy (stages[].owner ⊕ checks) and the check's last reading
//    (last.json facts.measures · older than kpi_line.stale_min = unobservable, never a stale green). The resident Elan organs
//    (kit/elan-resident) put the rows into the elan contract and a breached row into the brain's causes as «계약 위반».
//
// 세 얼굴: 관측 = <stateRoot>/pipeline-check/last.json (the check's own reading) / 판단 근거 = pipeline-check.yaml stages[] (one
//   place · no literal anywhere else) / 수복과 인계 = an unreadable policy or reading = no rows ⊕ one «unobservable» reason (never
//   «no breach»).
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { freshReading, kpiBreached, readingLine, unobservable, type ContractKpi } from '../elan-resident/contract.js';
import { tryLoadPipelineCheckPolicy, type PipelineCheckPolicy } from './index.js';

/** The KPI name a stage line gets in its owner's contract — `contract:<stage>.<measure>` (never collides with agent.yaml names). */
export const stageContractKpiName = (stage: string, measure: string): string => `contract:${stage}.${measure}`;

export interface OwnerContractRow {
  readonly stage: string; readonly measure: string; readonly kpi: ContractKpi;
  /** true = the line is broken · false = met · null = not observable now */
  readonly breached: boolean | null;
}
export interface OwnerContract {
  readonly owner: string;
  /** The check's reading time (null = no reading). */
  readonly at: string | null;
  readonly rows: readonly OwnerContractRow[];
  /** One «contract-breach: 계약 위반 — …» cause per broken line (the brain input · the incident key takes the part before «:»). */
  readonly breaches: readonly string[];
  /** One fact line for the observation. */
  readonly line: string;
}

/** The last.json shape this reader needs (written by run.ts: `{ row: { at }, facts: { measures } }`). */
export interface PipelineReading { readonly at: string | null; readonly measures: Readonly<Record<string, number | null>> }

const up = (s: string): string => s.trim().toUpperCase();

/** Pure: the stage lines `owner` holds in the policy, read against the check's last reading. null = the owner holds no stage. */
export function ownerContract(policy: PipelineCheckPolicy, reading: PipelineReading | null, owner: string, nowMs: number, unreadable?: string): OwnerContract | null {
  const stages = policy.stages.filter(s => up(s.owner) === up(owner));
  if (!stages.length) return null;
  const atMs = reading?.at ? Date.parse(reading.at) : NaN;
  const rows: OwnerContractRow[] = [];
  for (const s of stages) for (const c of s.checks) {
    const dir = c.atLeast !== undefined ? 'at_least' as const : 'at_most' as const;
    const target = (c.atLeast ?? c.atMost)!;
    const src = `pipeline-check ${s.stage}.${c.measure}`;
    const r = !reading ? unobservable(unreadable ?? 'pipeline-check last.json: no reading yet')
      : freshReading(reading.measures[c.measure] ?? null, Number.isFinite(atMs) ? atMs : null, nowMs, policy.kpiLine.staleMin, src);
    const kpi: ContractKpi = { name: stageContractKpiName(s.stage, c.measure), dir, target, reading: r };
    rows.push({ stage: s.stage, measure: c.measure, kpi, breached: kpiBreached(kpi) });
  }
  const want = (k: ContractKpi): string => `${k.dir === 'at_least' ? '≥' : '≤'}${k.target}`;
  const breaches = rows.filter(r => r.breached === true).map(r =>
    `contract-breach: 계약 위반 — ${r.stage} 단계 ${r.measure} ${readingLine(r.kpi.reading)} (계약 ${want(r.kpi)} · 주인 ${up(owner)} · 정본 graphs/policies/pipeline-check.yaml · 측정 ${reading?.at ?? '?'})`);
  const line = `계약 KPI(pipeline-check · 주인 ${up(owner)}) — ${rows.map(r => `${r.stage}.${r.measure} ${readingLine(r.kpi.reading)}/${want(r.kpi)}${r.breached === true ? ' 위반' : r.breached === null ? ' 모름' : ''}`).join(' · ')}`;
  return { owner: up(owner), at: reading?.at ?? null, rows, breaches, line };
}

/** The check's last reading from `<stateRoot>/<run.state_dir>/last.json` · null ⊕ why when absent / unreadable. */
export function readPipelineReading(stateRoot: string, policy: PipelineCheckPolicy): { reading: PipelineReading | null; why?: string } {
  const p = join(stateRoot, policy.run.stateDir, 'last.json');
  if (!existsSync(p)) return { reading: null, why: `pipeline-check last.json absent (${policy.run.stateDir}/last.json)` };
  try {
    const j = JSON.parse(readFileSync(p, 'utf8')) as { row?: { at?: unknown }; facts?: { at?: unknown; measures?: unknown } };
    const at = typeof j.row?.at === 'string' ? j.row.at : typeof j.facts?.at === 'string' ? j.facts.at : null;
    const m = j.facts?.measures && typeof j.facts.measures === 'object' ? j.facts.measures as Record<string, unknown> : {};
    const measures: Record<string, number | null> = {};
    for (const [k, v] of Object.entries(m)) measures[k] = typeof v === 'number' && Number.isFinite(v) ? v : null;
    return { reading: { at, measures } };
  } catch (e) { return { reading: null, why: `pipeline-check last.json unreadable: ${e instanceof Error ? e.message.slice(0, 120) : String(e)}` }; }
}

/** Live: the owner's stage contract now (policy ⊕ last.json). null = the owner holds no stage · a broken policy = null too (the
 *  owner's own KPIs still run — this layer only adds). */
export function liveOwnerContract(stateRoot: string, owner: string, now: Date, policyPath?: string): OwnerContract | null {
  const l = tryLoadPipelineCheckPolicy(policyPath);
  if (!l.ok) return null;
  const r = readPipelineReading(stateRoot, l.policy);
  return ownerContract(l.policy, r.reading, owner, now.getTime(), r.why);
}
