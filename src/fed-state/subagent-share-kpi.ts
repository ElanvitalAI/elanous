import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { parse } from 'yaml';
import { policiesDir } from '../kit/ops-values/reader.js';
import type { IsolationLevel } from '../worker/capsule-isolation.js';

const LEVELS: readonly IsolationLevel[] = ['L0', 'L1', 'L2a', 'L2b', 'L3'];
const LEVEL_SET = new Set<string>(LEVELS);

export interface CapsuleKpiSample {
  readonly level?: unknown;
  readonly body?: unknown;
  readonly escalated?: unknown;
  readonly usedL3?: unknown;
}

export interface LevelPromotionKpi {
  readonly total: number;
  readonly measured: number;
  readonly unknown: number;
  readonly promoted: number;
  readonly rate: number | null;
  readonly pct: number | null;
}

export interface SubagentSharePromotionKpi {
  readonly totalJobs: number;
  readonly unknownBodyJobs: number;
  readonly subagentJobs: number;
  readonly subagentShare: number | null;
  readonly subagentSharePct: number | null;
  readonly subagentShareTargetPct: number | null;
  readonly subagentShareWarn: boolean;
  readonly levelJobs: number;
  readonly measuredPromotionJobs: number;
  readonly unknownPromotionJobs: number;
  readonly promotedJobs: number;
  readonly promotionRate: number | null;
  readonly promotionPct: number | null;
  readonly promotionByLevel: Record<IsolationLevel, LevelPromotionKpi>;
  readonly l3Jobs: number;
  readonly measuredL3Jobs: number;
  readonly overIsolatedJobs: number;
  readonly overIsolationRate: number | null;
  readonly overIsolationPct: number | null;
  readonly unavailable: string | null;
  readonly rows: readonly [string, string, string];
}

const pct = (rate: number): number => Math.round(rate * 1000) / 10;
const isLevel = (v: unknown): v is IsolationLevel => typeof v === 'string' && LEVEL_SET.has(v);
const isPlainObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);

export function loadSubagentShareTargetPct(policyFile = join(policiesDir(), 'subagent-kpi.yaml')): number {
  const doc = parse(readFileSync(policyFile, 'utf8')) as unknown;
  const n = isPlainObject(doc) ? doc.subagent_share_target_pct : undefined;
  if (typeof n !== 'number' || !Number.isFinite(n) || n < 0 || n > 100) {
    throw new Error('subagent-kpi policy: invalid subagent_share_target_pct');
  }
  return n;
}

/** Format the three fed-kpi rows: subagent share, per-level promotion rate, and L3 over-isolation rate. */
export function formatSubagentSharePromotionRows(
  kpi: Omit<SubagentSharePromotionKpi, 'rows'>,
): readonly [string, string, string] {
  const targetLabel = kpi.subagentShareTargetPct === null ? '?' : `${kpi.subagentShareTargetPct}%`;
  if (kpi.unavailable) {
    return [
      `subagent share: UNMEASURED (${kpi.unavailable} · target >=${targetLabel})`,
      `promotion rate: UNMEASURED (${kpi.unavailable})`,
      `over-isolation rate: UNMEASURED (${kpi.unavailable})`,
    ];
  }
  const shareRow = kpi.subagentSharePct === null
    ? kpi.unknownBodyJobs > 0
      ? `subagent share: UNMEASURED (0/${kpi.unknownBodyJobs} measured · ${kpi.unknownBodyJobs} unknown · target >=${targetLabel})`
      : `subagent share: UNMEASURED (0 jobs · target >=${targetLabel})`
    : `subagent share: ${kpi.subagentSharePct}% (${kpi.subagentJobs}/${kpi.totalJobs}${kpi.unknownBodyJobs > 0 ? ` · ${kpi.unknownBodyJobs} unknown` : ''} · target >=${targetLabel} · ${kpi.subagentShareWarn ? 'WARN below target' : 'OK'})`;
  const levelParts = LEVELS
    .filter(lvl => kpi.promotionByLevel[lvl].total > 0)
    .map(lvl => {
      const r = kpi.promotionByLevel[lvl];
      if (r.pct === null) return `${lvl} UNMEASURED (0/${r.total} measured)`;
      const unknownPart = r.unknown > 0 ? ` · ${r.unknown} unknown` : '';
      return `${lvl} ${r.pct}% (${r.promoted}/${r.measured}${unknownPart})`;
    });
  const promotionRow = kpi.levelJobs === 0
    ? 'promotion rate: UNMEASURED (0 jobs)'
    : kpi.promotionPct === null
      ? `promotion rate: UNMEASURED (0/${kpi.levelJobs} measured)${levelParts.length ? ` · ${levelParts.join(' · ')}` : ''}`
      : `promotion rate: ${kpi.promotionPct}% (${kpi.promotedJobs}/${kpi.measuredPromotionJobs}${kpi.unknownPromotionJobs > 0 ? ` · ${kpi.unknownPromotionJobs} unknown` : ''})${levelParts.length ? ` · ${levelParts.join(' · ')}` : ''}`;
  const overIsolationRow = kpi.l3Jobs === 0
    ? 'over-isolation rate: n/a (0 L3 jobs)'
    : kpi.overIsolationPct === null
      ? `over-isolation rate: UNMEASURED (0/${kpi.l3Jobs} L3 measured)`
      : `over-isolation rate: ${kpi.overIsolationPct}% (${kpi.overIsolatedJobs}/${kpi.measuredL3Jobs} L3)`;
  return [shareRow, promotionRow, overIsolationRow];
}

/** Pure aggregation over scheduler capsule samples. Missing/invalid fields never turn into zero rates. */
export function computeSubagentSharePromotionKpi(
  samples: readonly CapsuleKpiSample[],
  unavailable: string | null = null,
  targetPct: number | null = loadSubagentShareTargetPct(),
): SubagentSharePromotionKpi {
  const emptyLevels = () => Object.fromEntries(
    LEVELS.map(lvl => [lvl, { total: 0, measured: 0, unknown: 0, promoted: 0, rate: null, pct: null }]),
  ) as Record<IsolationLevel, LevelPromotionKpi>;

  if (unavailable || targetPct === null) {
    const reason = unavailable ?? 'subagent-kpi policy unavailable';
    const base = {
      totalJobs: 0, unknownBodyJobs: 0, subagentJobs: 0, subagentShare: null, subagentSharePct: null,
      subagentShareTargetPct: targetPct, subagentShareWarn: false,
      levelJobs: 0, measuredPromotionJobs: 0, unknownPromotionJobs: 0, promotedJobs: 0, promotionRate: null, promotionPct: null,
      promotionByLevel: emptyLevels(),
      l3Jobs: 0, measuredL3Jobs: 0, overIsolatedJobs: 0, overIsolationRate: null, overIsolationPct: null,
      unavailable: reason,
    };
    return { ...base, rows: formatSubagentSharePromotionRows(base) };
  }

  const bodySamples = samples.filter(s => typeof s.body === 'string' && s.body.trim().length > 0 && s.body.trim().toLowerCase() !== 'unknown');
  const totalJobs = bodySamples.length;
  const unknownBodyJobs = samples.length - totalJobs;
  const subagentJobs = bodySamples.filter(s => s.body === 'subagent').length;
  const subagentShare = totalJobs > 0 ? subagentJobs / totalJobs : null;
  const subagentSharePct = subagentShare === null ? null : pct(subagentShare);
  const subagentShareWarn = totalJobs > 0 && subagentJobs * 100 < totalJobs * targetPct;

  const levelSamples = samples.filter(s => isLevel(s.level));
  const levelJobs = levelSamples.length;
  const measuredPromotionSamples = levelSamples.filter(s => typeof s.escalated === 'boolean');
  const measuredPromotionJobs = measuredPromotionSamples.length;
  const unknownPromotionJobs = levelJobs - measuredPromotionJobs;
  const promotedJobs = measuredPromotionSamples.filter(s => s.escalated === true).length;
  const promotionRate = measuredPromotionJobs > 0 ? promotedJobs / measuredPromotionJobs : null;
  const promotionPct = promotionRate === null ? null : pct(promotionRate);

  const promotionByLevel = emptyLevels();
  for (const lvl of LEVELS) {
    const group = levelSamples.filter(s => s.level === lvl);
    const total = group.length;
    const measuredGroup = group.filter(s => typeof s.escalated === 'boolean');
    const measured = measuredGroup.length;
    const unknown = total - measured;
    const promoted = measuredGroup.filter(s => s.escalated === true).length;
    const rate = measured > 0 ? promoted / measured : null;
    promotionByLevel[lvl] = { total, measured, unknown, promoted, rate, pct: rate === null ? null : pct(rate) };
  }

  const l3Samples = levelSamples.filter(s => s.level === 'L3');
  const l3Jobs = l3Samples.length;
  const measuredL3 = l3Samples.filter(s => typeof s.usedL3 === 'boolean');
  const measuredL3Jobs = measuredL3.length;
  const overIsolatedJobs = measuredL3.filter(s => s.usedL3 === false).length;
  const overIsolationRate = measuredL3Jobs > 0 ? overIsolatedJobs / measuredL3Jobs : null;
  const overIsolationPct = overIsolationRate === null ? null : pct(overIsolationRate);

  const base = {
    totalJobs, unknownBodyJobs, subagentJobs, subagentShare, subagentSharePct,
    subagentShareTargetPct: targetPct, subagentShareWarn,
    levelJobs, measuredPromotionJobs, unknownPromotionJobs, promotedJobs, promotionRate, promotionPct, promotionByLevel,
    l3Jobs, measuredL3Jobs, overIsolatedJobs, overIsolationRate, overIsolationPct,
    unavailable: null,
  };
  return { ...base, rows: formatSubagentSharePromotionRows(base) };
}

/** Read scheduler-ledger.json (and any unsampled finished batches in ledger.json) for a state root. */
export function readSubagentSharePromotionKpi(root: string): SubagentSharePromotionKpi {
  let targetPct: number;
  try {
    targetPct = loadSubagentShareTargetPct();
  } catch {
    return computeSubagentSharePromotionKpi([], 'subagent-kpi policy unavailable', null);
  }
  const dir = join(root, 'loop-agents', 'fleet-conductor');
  const schedulerPath = join(dir, 'scheduler-ledger.json');
  const ledgerPath = join(dir, 'ledger.json');
  const merged = new Map<string, CapsuleKpiSample>();

  if (existsSync(schedulerPath)) {
    try {
      const parsed = JSON.parse(readFileSync(schedulerPath, 'utf8')) as unknown;
      if (!isPlainObject(parsed) || !isPlainObject(parsed.samples)) {
        return computeSubagentSharePromotionKpi([], 'scheduler ledger unreadable', targetPct);
      }
      for (const [key, value] of Object.entries(parsed.samples)) {
        if (isPlainObject(value)) merged.set(key, value as CapsuleKpiSample);
      }
    } catch {
      return computeSubagentSharePromotionKpi([], 'scheduler ledger unreadable', targetPct);
    }
  }

  if (existsSync(ledgerPath)) {
    try {
      const parsed = JSON.parse(readFileSync(ledgerPath, 'utf8')) as unknown;
      if (!isPlainObject(parsed)) {
        if (!existsSync(schedulerPath)) return computeSubagentSharePromotionKpi([], 'fleet ledger unreadable', targetPct);
      } else if (isPlainObject(parsed.batches)) {
        for (const [batchId, batch] of Object.entries(parsed.batches)) {
          if (!isPlainObject(batch) || !batch.finishedAt || !isPlainObject(batch.scheduler)) continue;
          const body = typeof batch.executionPath === 'string' && batch.executionPath.trim() ? batch.executionPath.trim() : undefined;
          for (const [goalId, receipt] of Object.entries(batch.scheduler)) {
            if (!isPlainObject(receipt)) continue;
            const key = `${batchId}/${goalId}`;
            const prev = merged.get(key);
            if (prev) {
              if ((receipt.escalated === true && prev.escalated !== true) || (typeof receipt.escalated === 'boolean' && typeof prev.escalated !== 'boolean')) {
                merged.set(key, { ...prev, escalated: receipt.escalated });
              }
            } else {
              merged.set(key, { level: receipt.level, escalated: receipt.escalated, body, usedL3: null });
            }
          }
        }
      }
    } catch {
      if (!existsSync(schedulerPath)) return computeSubagentSharePromotionKpi([], 'fleet ledger unreadable', targetPct);
    }
  }

  return computeSubagentSharePromotionKpi([...merged.values()], null, targetPct);
}
