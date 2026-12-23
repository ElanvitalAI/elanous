import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { appendAuditLine } from '../audit-ledger/index.js';
import { opsNumber } from '../ops-values/reader.js';
import { liaisonOwner } from '../stage-capacity/live.js';

export interface JudgeStageInputs {
  waitingCells: number;
  evidenceBacklog: number;
  cacheHitRatio: number | null;
  availableBodies: number;
  busyBodies: number;
  costLastHour: number | null;
}
export interface JudgeStageKpis {
  signsPerHour: number;
  waitP50Min: number | null;
  factsCacheHitRatio: number | null;
  judgeBodyUtilisation: number | null;
  costPerSign: number | null;
}
export interface JudgeStageDecision {
  at: string; owner: string; inputs: JudgeStageInputs;
  k: number; bodyShare: number; bodyLimit: number; previousFixedRequest: number;
  conversion: { to: 'GUARDIAN'; desired: number; action: 'request' | 'release' };
}
const policy = (key: string) => opsNumber('judge-butler-shards.yaml#' + key);
const count = (n: number) => Number.isFinite(n) ? Math.max(0, Math.floor(n)) : 0;
export function decideJudgeStage(inputs: JudgeStageInputs, at: string, previousFixedRequest = 0): JudgeStageDecision {
  const owner = liaisonOwner('판정');
  if (!owner) throw Error('Judge stage owner missing from liaison-map');
  const i = { ...inputs, waitingCells: count(inputs.waitingCells), evidenceBacklog: count(inputs.evidenceBacklog),
    availableBodies: count(inputs.availableBodies), busyBodies: count(inputs.busyBodies),
    cacheHitRatio: inputs.cacheHitRatio === null || !Number.isFinite(inputs.cacheHitRatio) ? null : Math.min(1, Math.max(0, inputs.cacheHitRatio)) };
  const demand = i.waitingCells + i.evidenceBacklog;
  const k = Math.max(1, Math.min(policy('k_max'), Math.ceil(demand / policy('cells_per_shard'))));
  // A cached PR fact saves a fact read, not the scene run a waiting cell still needs: with every fact cached, waiting cells asked for
  // no body at all (12-23: 52 waiting, ratio 1, 0 bodies). Bodies follow the whole queue.
  const work = demand;
  const wanted = Math.min(policy('body_max'), Math.ceil(work / policy('work_per_body')));
  const capacity = i.availableBodies + i.busyBodies;
  const bodyLimit = Math.min(capacity, wanted);
  const desired = Math.min(policy('fixed_conversion_max'), wanted, Math.max(count(previousFixedRequest), wanted - capacity));
  return { at, owner, inputs: i, k, bodyLimit, previousFixedRequest, bodyShare: capacity ? bodyLimit / capacity : 0,
    conversion: { to: 'GUARDIAN', desired, action: desired ? 'request' : 'release' } };
}
export const stageSnapshotPath = (home: string) => join(home, 'stage-owner.json');
function snapshot(home: string, value: unknown) {
  mkdirSync(home, { recursive: true });
  const path = stageSnapshotPath(home), tmp = path + '.' + process.pid + '.tmp';
  writeFileSync(tmp, JSON.stringify(value)); renameSync(tmp, path);
}
export function recordJudgeStage(home: string, row: JudgeStageDecision) {
  mkdirSync(home, { recursive: true });
  appendAuditLine(join(home, 'stage-decisions.jsonl'), JSON.stringify(row));
  snapshot(home, { decision: row, kpis: null });
}
export function finishJudgeStage(home: string, decision: JudgeStageDecision, signs: readonly number[], waits: readonly number[]) {
  // All five readings describe the decision observation, not a later completion window.
  const now = Date.parse(decision.at), i = decision.inputs;
  const signsPerHour = signs.filter(t => t <= now && now - t < 3_600_000).length;
  const sorted = waits.filter(n => Number.isFinite(n) && n >= 0).sort((a, b) => a - b);
  const middle = Math.floor(sorted.length / 2);
  const waitP50Min = sorted.length ? (sorted[middle]! + sorted[Math.floor((sorted.length - 1) / 2)]!) / 2 : null;
  const kpis: JudgeStageKpis = { signsPerHour, waitP50Min, factsCacheHitRatio: i.cacheHitRatio,
    judgeBodyUtilisation: i.availableBodies + i.busyBodies ? i.busyBodies / (i.availableBodies + i.busyBodies) : null,
    costPerSign: signsPerHour && i.costLastHour !== null && Number.isFinite(i.costLastHour) && i.costLastHour >= 0 ? i.costLastHour / signsPerHour : null };
  // An older overlapping tick cannot overwrite a newer allocation.
  try {
    const latest = JSON.parse(readFileSync(stageSnapshotPath(home), 'utf8'));
    if (Date.parse(latest.decision.at) > Date.parse(decision.at)) return kpis;
  } catch { /* first completion */ }
  snapshot(home, { decision, kpis });
  return kpis;
}
export function readJudgeStage(home: string, now: number): { decision: JudgeStageDecision; kpis: JudgeStageKpis | null } | null {
  try {
    const row = JSON.parse(readFileSync(stageSnapshotPath(home), 'utf8'));
    const age = now - Date.parse(row.decision.at);
    return age >= 0 && age <= policy('stage_max_age_min') * 60_000 ? row : null;
  } catch { return null; }
}
export function judgeStageLine(row: ReturnType<typeof readJudgeStage>): string {
  const k = row?.kpis;
  return `Judge | signs/h ${k?.signsPerHour ?? '?'} | wait p50 min ${k?.waitP50Min ?? '?'} | facts cache hit ratio ${k?.factsCacheHitRatio ?? '?'} | judge-body utilisation ${k?.judgeBodyUtilisation ?? '?'} | cost/sign ${k?.costPerSign ?? '?'} (attributed LLM USD) | owner ${row?.decision.owner ?? '?'}`;
}

/** Attributed LLM USD in the same rolling hour; unknown billing is not free. */
export function judgeCostLastHour(root: string, now: number): number | null {
  const { LogStore } = require('../../mss/logging/log-store.js') as typeof import('../../mss/logging/log-store.js');
  let store: ReturnType<typeof LogStore.openReadOnly> | undefined;
  try {
    store = LogStore.openReadOnly(join(root, 'logs', 'logs.db'));
    let afterId = 0, total = 0, measured = false;
    for (;;) {
      const rows = store.query({ exactCategories: ['llm.usage'], sinceMs: now - 3_600_000, untilMs: now, afterId, limit: 1000 });
      if (!rows.length) return measured ? total : null;
      for (const row of rows) {
        const data = JSON.parse(row.data ?? '{}');
        if (data.stage !== 'judge') continue;
        if (data.measured === false) return null;
        const c = data.cost;
        if (c?.kind === 'included') { measured = true; continue; }
        if (!['known', 'actual'].includes(c?.kind) || typeof c.usd !== 'number' || !Number.isFinite(c.usd) || c.usd < 0) return null;
        measured = true; total += c.usd;
      }
      afterId = rows.at(-1)!.id;
    }
  } catch { return null; } finally { store?.close(); }
}
