// kit/kpi-drop live ports — the throughput run feeds the KPI-drop incident; the bulletin and the pulse read the same rows.
// Fail-open everywhere: a broken policy / ledger read leaves the previous incident state and prints «?» (never invents a number).
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { refusalEvents, type RefusalEvent } from '../../land-graph/refusal-reader.js';
import { parse } from 'yaml';
import { dropDetail, KPI_DROP_KEY, kpiDropVerdict, kpiHeadLine, parseKpiDropPolicy, type CauseFacts, type KpiDropPolicy, type Targets, type TpRow } from './index.js';

const readJsonl = <T>(path: string): T[] => {
  try { return readFileSync(path, 'utf8').split('\n').flatMap((l) => { if (!l.trim()) return []; try { return [JSON.parse(l) as T]; } catch { return []; } }); } catch { return []; }
};

const targetsPath = (): string => (require('../stage-slots/live.js') as typeof import('../stage-slots/live.js')).throughputTargetsPath();
export function liveKpiDropPolicy(path: string = targetsPath()): KpiDropPolicy { return parseKpiDropPolicy(parse(readFileSync(path, 'utf8'))); }
/** The targets in force (the shipped file ⊕ an open OP phase) · null = unreadable. */
export function liveTargets(): Targets | null {
  try { const t = (require('../stage-slots/live.js') as typeof import('../stage-slots/live.js')).liveThroughputTargets(); return { landsPerH: t.landsPerHour, greensPerH: t.greensPerHour }; } catch { return null; }
}

/** The newest `n` rows of {stateRoot}/loops/throughput-controller.jsonl. */
export function readTpRows(stateRoot: string, n: number): TpRow[] {
  return readJsonl<TpRow>(join(stateRoot, 'loops', 'throughput-controller.jsonl')).filter((r) => typeof r.at === 'string').slice(-n);
}

/** The rows that describe the present hour (kit/op-phase/current-verdicts: the ledger while fresh, else git ⊕ the judge — a measurement
 *  carries no verdict, so the line says cause «?»). */
export function tpRowsNow(stateRoot: string, n: number, now = Date.now()): TpRow[] {
  try {
    const rows = (require('../op-phase/live.js') as typeof import('../op-phase/live.js')).verdictsNow(stateRoot, now);
    return rows.some(r => r.source) ? rows.slice(-n).map(({ verdict: _none, ...r }): TpRow => r) : rows.length ? readTpRows(stateRoot, n) : [];
  } catch { return []; }
}

/** Land-graph refusals in the window (cls) · null = ledger unreadable. */
export function readRefusals(stateRoot: string, nowMs: number, windowMin: number): { cls: string }[] | null {
  try {
    const parseRows = (text: string): RefusalEvent[] => text.split('\n').filter(l => l.trim()).map(l => {
      const row: unknown = JSON.parse(l);
      if (!row || typeof row !== 'object' || Array.isArray(row)) throw new Error('Invalid refusal ledger row');
      return row as RefusalEvent;
    });
    const ledger = parseRows(readFileSync(join(stateRoot, 'land-graph', 'ledger.jsonl'), 'utf8'));
    let train: RefusalEvent[];
    try { train = parseRows(readFileSync(join(stateRoot, 'land-graph', 'train.jsonl'), 'utf8')); }
    catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error; train = []; }
    return refusalEvents(ledger, train, nowMs - windowMin * 60_000, nowMs + 1)
      .map(r => ({ cls: r.cls ?? r.why ?? 'unknown' }));
  } catch { return null; }
}

type IncidentMailPort = (key: string, to: string, body: string, meta?: import('../incident/live.js').IncidentMailMeta) => unknown;
/** The live incident io whose every ladder mail carries ledger priority `priority` (drop.mail_priority) — so the owner's door and
 *  queue treat it as first-class `incident`. `mail` = the msg-store port (absent = the live store, from THROUGHPUT). */
export function kpiDropIncidentIo(stateRoot: string, priority: number, mail?: IncidentMailPort): import('../incident/index.js').IncidentIo | null {
  const live = require('../incident/live.js') as typeof import('../incident/live.js');
  const port: IncidentMailPort = mail ?? live.msgStoreMail('THROUGHPUT');
  return live.liveIncidentIo(stateRoot, (key, to, body, meta) => port(key, to, body, { ...(meta ?? {}), priority }), { intakeSender: 'THROUGHPUT', intake: mail === undefined });
}

/** Is the KPI-drop incident open now (and since when)? null = unreadable. */
export function kpiDropOpen(stateRoot: string): { open: boolean; since: string | null } | null {
  try {
    const k = require('../incident/index.js') as typeof import('../incident/index.js');
    const { policy } = k.loadIncidentPolicy();
    if (!policy) return null;
    const cur = k.readIncidents({ stateRoot, policy }).find((i) => i.key === KPI_DROP_KEY && i.state !== 'resolved');
    return { open: Boolean(cur), since: cur?.detectedAt ?? null };
  } catch { return null; }
}

const PIPELINE_STAGE_OWNERS: Readonly<Record<string, string>> = {
  land: 'TRAIN-MANAGER',
  착지: 'TRAIN-MANAGER',
  review: 'REVIEW-LOOP',
  리뷰: 'REVIEW-LOOP',
  supply: 'BRD',
  공급: 'BRD',
};

/** Resolve the active bottleneck action owner from pipeline-check/last.json. Returns null when undecided or OP. */
export function pipelineCheckBottleneckOwner(
  stateRoot: string,
  map: import('../liaison/index.js').LiaisonMap | null = null,
): string | null {
  try {
    let stateDir = 'pipeline-check';
    try {
      const pc = require('../pipeline-check/index.js') as typeof import('../pipeline-check/index.js');
      const loaded = pc.tryLoadPipelineCheckPolicy();
      if (loaded.ok && loaded.policy.run.stateDir) stateDir = loaded.policy.run.stateDir;
    } catch { /* default stateDir */ }
    const raw = JSON.parse(readFileSync(join(stateRoot, stateDir, 'last.json'), 'utf8')) as {
      row?: { bottleneck?: unknown; owner?: unknown };
      judgement?: { bottleneck?: unknown; owner?: unknown };
    };
    const stageRaw = typeof raw.row?.bottleneck === 'string' ? raw.row.bottleneck : typeof raw.judgement?.bottleneck === 'string' ? raw.judgement.bottleneck : '';
    const stage = stageRaw.trim().toLowerCase();
    if (!stage || stage === 'none' || stage === 'unknown' || stage === 'ok') return null;
    const ownerRaw = typeof raw.row?.owner === 'string' ? raw.row.owner : typeof raw.judgement?.owner === 'string' ? raw.judgement.owner : '';
    const declared = ownerRaw.trim().toUpperCase();
    if (declared && declared !== 'OP' && (!map || map.actors.has(declared))) return declared;
    const mapped = PIPELINE_STAGE_OWNERS[stage] ?? PIPELINE_STAGE_OWNERS[stageRaw.trim()] ?? null;
    return mapped && mapped !== 'OP' ? mapped : null;
  } catch {
    return null;
  }
}

/**
 * After a live throughput run (its row already appended): open / merge / resolve the KPI-drop incident.
 * `facts` = the run's own readings (slots · idle hands) — refusals are read here from the land ledger.
 */
export function syncKpiDrop(stateRoot: string, facts: { slots: number | null; idleHands: number | null }, now: Date,
  deps: { policy?: KpiDropPolicy; targets?: Targets | null; rows?: TpRow[]; refusals?: { cls: string }[] | null;
    /** Test seam: the incident io (absent = the live ledger ⊕ msg store mail stamped with drop.mail_priority). */
    io?: import('../incident/index.js').IncidentIo | null } = {}): 'opened' | 'merged' | 'resolved' | 'none' {
  try {
    const policy = deps.policy ?? liveKpiDropPolicy();
    const targets = deps.targets === undefined ? liveTargets() : deps.targets;
    if (!targets) return 'none';
    const rows = deps.rows ?? readTpRows(stateRoot, Math.max(policy.consecutive * 4, 8));
    const v = kpiDropVerdict(rows, targets, policy);
    const k = require('../incident/index.js') as typeof import('../incident/index.js');
    const io = deps.io === undefined ? kpiDropIncidentIo(stateRoot, policy.mailPriority) : deps.io;
    if (!io) return 'none';
    if (!v.open) {
      // Insufficient or missing measurements are not evidence of recovery. Require the latest
      // reading for both KPIs to be finite and above the line before closing a live incident.
      const last = rows.at(-1);
      if (!last || typeof last.lands !== 'number' || !Number.isFinite(last.lands) ||
        typeof last.greens !== 'number' || !Number.isFinite(last.greens) ||
        last.lands < targets.landsPerH * policy.belowRatio || last.greens < targets.greensPerH * policy.belowRatio) return 'none';
      return k.resolve(io, KPI_DROP_KEY, { by: 'THROUGHPUT', why: `KPI 회복 — 착지·초록 모두 목표 × ${policy.belowRatio} 이상` }, now) ? 'resolved' : 'none';
    }
    const cause: CauseFacts = { refusals: deps.refusals === undefined ? readRefusals(stateRoot, now.getTime(), policy.causeWindowMin) : deps.refusals,
      slots: facts.slots, idleHands: facts.idleHands, windowMin: policy.causeWindowMin };
    const { loadLiaisonMap, eventOf } = require('../liaison/index.js') as typeof import('../liaison/index.js');
    const map = loadLiaisonMap();
    const mapOwner = map ? eventOf(map, KPI_DROP_KEY)?.owner : null;
    const fallbackOwner = mapOwner && mapOwner !== 'OP' ? mapOwner : 'COS';
    const owner = pipelineCheckBottleneckOwner(stateRoot, map) ?? fallbackOwner;
    const r = k.raise(io, { key: KPI_DROP_KEY, owner, by: 'THROUGHPUT', severity: policy.severity, detail: dropDetail(v, policy, cause), refs: [`incident:${KPI_DROP_KEY}`] }, now);
    return r.outcome === 'opened' ? 'opened' : r.outcome === 'merged' ? 'merged' : 'none';
  } catch { return 'none'; }
}

/** The bulletin's first line from the live rows (fail-open: «?» numbers). */
export function liveKpiHeadLine(stateRoot: string, now = Date.now()): string {
  const open = kpiDropOpen(stateRoot);
  return kpiHeadLine(tpRowsNow(stateRoot, 2, now), liveTargets(), open?.open === true);
}

/**
 * OP-PULSE event-driven: the KPI-drop event the pulse fires on — the incident opened after the last pulse (one fire per
 * episode; a merge of the same episode does not fire again). null = no event / unreadable.
 */
export function kpiDropEventSince(stateRoot: string, lastPulseAt: string | null): { key: string; evidence: string } | null {
  const o = kpiDropOpen(stateRoot);
  if (!o?.open || !o.since) return null;
  if (lastPulseAt && Date.parse(o.since) <= Date.parse(lastPulseAt)) return null;
  return { key: `kpi-drop:${o.since}`, evidence: `KPI 하락 사건 열림 ${o.since}` };
}
