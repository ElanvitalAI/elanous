// kit/fleet-audit · KINGDOMS-LOOP-STABLE (0.4.2 P0 · 대표 11-28 17:4x «수호자·자원국·발행국·판정국 모두 루프 에이전트로 안정화»).
//
// S: AUD (supervisor-auditor-agent) audited individual loop agents per tick and wrote 4h SUP summaries, but there was no
//    continuous 24h audit ledger measuring the four kingdoms against the six stability gates (tabs 0 · continuous 24h KPI ok ·
//    watch-only 0 · tick-stalls 0 · human interventions 0/day · child cells landed).
// C: unmeasured / missing ledger history must never read as «stable» (fail-closed: unknown != green).
// A: pure 24h stability evaluator + JSONL ledger reader/writer driven by graphs/policies/kingdoms-stability.yaml, called by
//    the existing fleet-audit.observe body (AUD) on every report tick.
import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { parse as parseYaml } from 'yaml';
import type { FleetVerdict, KpiState } from './index.js';

export const kingdomsStabilityPolicyPath = (root = resolve(import.meta.dir, '../../..')): string =>
  join(root, 'graphs', 'policies', 'kingdoms-stability.yaml');

export interface KingdomSpec {
  readonly id: string;
  readonly label: string;
  readonly agents: readonly string[];
  readonly legacyTabs: readonly string[];
  readonly childCells: readonly string[];
}

export interface KingdomsStabilityPolicy {
  readonly version: number;
  readonly windowH: number;
  readonly maxGapMin: number;
  readonly minSamples: number;
  readonly maxWatchOnly: number;
  readonly maxTickStalls: number;
  readonly maxHumanInterventionsPerDay: number;
  readonly ledgerFile: string;
  readonly reportFile: string;
  readonly kingdoms: readonly KingdomSpec[];
}

const isRec = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);
const relPath = (v: unknown): string | null =>
  typeof v === 'string' && /^[A-Za-z0-9._-]+(?:\/[A-Za-z0-9._-]+)*$/u.test(v.trim()) && !v.includes('..') ? v.trim() : null;
const strArr = (v: unknown): string[] | null =>
  Array.isArray(v) && v.every((x) => typeof x === 'string' && x.trim().length > 0) ? (v as string[]).map((x) => x.trim()) : null;
const intRange = (v: unknown, lo: number, hi: number): number | null =>
  typeof v === 'number' && Number.isInteger(v) && v >= lo && v <= hi ? v : null;

export function parseKingdomsStabilityPolicy(raw: unknown): { ok: true; policy: KingdomsStabilityPolicy } | { ok: false; error: string } {
  if (!isRec(raw) || raw.version !== 1) return { ok: false, error: 'kingdoms-stability policy: version 1 map required' };
  const windowH = intRange(raw.window_h, 1, 168);
  const maxGapMin = intRange(raw.max_gap_min, 1, 1440);
  const minSamples = intRange(raw.min_samples, 1, 1000);
  const maxWatchOnly = intRange(raw.max_watch_only, 0, 100);
  const maxTickStalls = intRange(raw.max_tick_stalls, 0, 100);
  const maxHumanInterventionsPerDay = intRange(raw.max_human_interventions_per_day, 0, 100);
  const ledgerFile = relPath(raw.ledger_file);
  const reportFile = relPath(raw.report_file);
  if (
    windowH === null || maxGapMin === null || minSamples === null
    || maxWatchOnly === null || maxTickStalls === null || maxHumanInterventionsPerDay === null
    || !ledgerFile || !reportFile
  ) {
    return { ok: false, error: 'kingdoms-stability policy: missing or invalid numeric/path fields' };
  }
  if (!Array.isArray(raw.kingdoms) || raw.kingdoms.length === 0) {
    return { ok: false, error: 'kingdoms-stability policy: kingdoms list required' };
  }
  const kingdoms: KingdomSpec[] = [];
  for (const row of raw.kingdoms) {
    if (!isRec(row)) return { ok: false, error: 'kingdoms-stability policy: invalid kingdom entry' };
    const id = typeof row.id === 'string' ? row.id.trim() : '';
    const label = typeof row.label === 'string' ? row.label.trim() : '';
    const agents = strArr(row.agents);
    const legacyTabs = strArr(row.legacy_tabs);
    const childCells = strArr(row.child_cells);
    if (!id || !label || !agents?.length || legacyTabs === null || childCells === null || kingdoms.some((k) => k.id === id)) {
      return { ok: false, error: `kingdoms-stability policy: malformed kingdom ${id || '?'}` };
    }
    kingdoms.push({ id, label, agents, legacyTabs, childCells });
  }
  return {
    ok: true,
    policy: {
      version: 1,
      windowH,
      maxGapMin,
      minSamples,
      maxWatchOnly,
      maxTickStalls,
      maxHumanInterventionsPerDay,
      ledgerFile,
      reportFile,
      kingdoms,
    },
  };
}

/** Fail-closed policy loader: never fakes defaults when the policy file is missing or malformed. */
export function loadKingdomsStabilityPolicy(path = kingdomsStabilityPolicyPath()): { ok: true; policy: KingdomsStabilityPolicy } | { ok: false; error: string } {
  try {
    return parseKingdomsStabilityPolicy(parseYaml(readFileSync(path, 'utf8')));
  } catch (error) {
    return { ok: false, error: `${path}: ${error instanceof Error ? error.message : String(error)}` };
  }
}

export interface AgentSampleState {
  readonly id: string;
  readonly kpiState: KpiState;
  readonly watchOnly: boolean;
  readonly stalled: boolean;
}

export interface KingdomsAuditSample {
  readonly at: string;
  readonly agents: readonly AgentSampleState[];
  readonly activeTabs: readonly string[];
  /** Human intervention events observed during this tick interval (e.g. Claude OP proxy or manual hand repair) by kingdom id. */
  readonly humanInterventions: Readonly<Record<string, number>>;
}

export function buildKingdomsAuditSample(
  now: Date,
  verdicts: readonly Pick<FleetVerdict, 'id' | 'kpiState' | 'flags'>[],
  activeTabs: readonly string[] = [],
  humanInterventions: Readonly<Record<string, number>> = {},
): KingdomsAuditSample {
  return {
    at: now.toISOString(),
    agents: verdicts.map((v) => ({
      id: v.id,
      kpiState: v.kpiState,
      watchOnly: v.flags.includes('watch-only'),
      stalled: v.flags.includes('tick-stale'),
    })),
    activeTabs: [...new Set(activeTabs.map((t) => t.trim().toUpperCase()).filter(Boolean))],
    humanInterventions: { ...humanInterventions },
  };
}

export function appendKingdomsAuditSample(stateRoot: string, sample: KingdomsAuditSample, policy: KingdomsStabilityPolicy): { ok: true; path: string } | { ok: false; error: string } {
  const path = join(stateRoot, policy.ledgerFile);
  try {
    mkdirSync(dirname(path), { recursive: true });
    appendFileSync(path, `${JSON.stringify(sample)}\n`, 'utf8');
    return { ok: true, path };
  } catch (error) {
    return { ok: false, error: error instanceof Error ? error.message : String(error) };
  }
}

export function readKingdomsAuditSamples(stateRoot: string, policy: KingdomsStabilityPolicy): {
  readonly ok: boolean;
  readonly samples: readonly KingdomsAuditSample[];
  readonly corruptRows: number;
  readonly error?: string;
} {
  const path = join(stateRoot, policy.ledgerFile);
  if (!existsSync(path)) return { ok: true, samples: [], corruptRows: 0 };
  try {
    const raw = readFileSync(path, 'utf8');
    const samples: KingdomsAuditSample[] = [];
    let corruptRows = 0;
    for (const line of raw.split('\n').map((l) => l.trim()).filter(Boolean)) {
      try {
        const row = JSON.parse(line) as Partial<KingdomsAuditSample>;
        if (!row || typeof row.at !== 'string' || !Number.isFinite(Date.parse(row.at)) || !Array.isArray(row.agents)) {
          corruptRows += 1;
          continue;
        }
        samples.push({
          at: row.at,
          agents: row.agents,
          activeTabs: Array.isArray(row.activeTabs) ? row.activeTabs : [],
          humanInterventions: isRec(row.humanInterventions) ? (row.humanInterventions as Record<string, number>) : {},
        });
      } catch {
        corruptRows += 1;
      }
    }
    return { ok: true, samples, corruptRows };
  } catch (error) {
    return { ok: false, samples: [], corruptRows: 0, error: error instanceof Error ? error.message : String(error) };
  }
}

export interface KingdomStabilityRow {
  readonly id: string;
  readonly label: string;
  readonly stable: boolean;
  readonly sampleCount: number;
  readonly coverageH: number;
  readonly activeTabCount: number;
  readonly activeTabsSeen: readonly string[];
  readonly kpiContinuous24h: boolean;
  readonly watchOnlyCount: number;
  readonly tickStallCount: number;
  readonly humanInterventions24h: number;
  readonly childCellsLanded: boolean;
  readonly pendingChildCells: readonly string[];
  readonly reasons: readonly string[];
}

export interface KingdomsStabilityVerdict {
  readonly at: string;
  readonly windowH: number;
  readonly allFourStable: boolean;
  readonly corruptRows: number;
  readonly kingdoms: readonly KingdomStabilityRow[];
  readonly reasons: readonly string[];
}

const LANDED_STATUSES = new Set(['green', 'done']);

/** Pure 24h stability evaluation across all four kingdoms from the audit loop agent ledger. Fail-closed on gaps or unknowns. */
export function evaluateKingdomsStability(
  input: {
    readonly now: Date;
    readonly samples: readonly KingdomsAuditSample[];
    readonly corruptRows?: number;
    /** Checklist status per child cell id (e.g. 'green' | 'yellow' | 'done'). Missing = unmeasured (never green). */
    readonly childCellStatuses: Readonly<Record<string, string | undefined>>;
  },
  policy: KingdomsStabilityPolicy,
): KingdomsStabilityVerdict {
  const nowMs = input.now.getTime();
  const windowMs = policy.windowH * 3_600_000;
  const sinceMs = nowMs - windowMs;
  const maxGapMs = policy.maxGapMin * 60_000;
  const corruptRows = input.corruptRows ?? 0;

  const inWindow = input.samples
    .map((s) => ({ s, ms: Date.parse(s.at) }))
    .filter((x) => Number.isFinite(x.ms) && x.ms >= sinceMs && x.ms <= nowMs)
    .sort((a, b) => a.ms - b.ms);

  const kingdoms: KingdomStabilityRow[] = policy.kingdoms.map((k) => {
    const reasons: string[] = [];
    const legacyTabSet = new Set(k.legacyTabs.map((t) => t.toUpperCase()));
    const tabsSeen = new Set<string>();
    let watchOnlyCount = 0;
    let tickStallCount = 0;
    let humanInterventions24h = 0;
    let kpiAllOk = inWindow.length >= policy.minSamples;
    let prevMs: number | null = null;
    let hasGap = false;

    for (const { s, ms } of inWindow) {
      if (prevMs !== null && ms - prevMs > maxGapMs) hasGap = true;
      prevMs = ms;
      for (const tab of s.activeTabs) {
        if (legacyTabSet.has(tab.toUpperCase())) tabsSeen.add(tab.toUpperCase());
      }
      const hi = s.humanInterventions[k.id];
      if (typeof hi === 'number' && Number.isFinite(hi) && hi > 0) humanInterventions24h += hi;
      for (const agentId of k.agents) {
        const a = s.agents.find((x) => x.id === agentId);
        if (!a || a.kpiState !== 'ok') kpiAllOk = false;
        if (a?.watchOnly) watchOnlyCount += 1;
        if (a?.stalled) tickStallCount += 1;
      }
    }

    const firstMs = inWindow[0]?.ms ?? null;
    const lastMs = inWindow.at(-1)?.ms ?? null;
    const coverageMs = firstMs !== null && lastMs !== null ? lastMs - firstMs : 0;
    const coverageH = Math.round((coverageMs / 3_600_000) * 100) / 100;
    const tailGap = lastMs === null || nowMs - lastMs > maxGapMs;
    const headGap = firstMs === null || firstMs - sinceMs > maxGapMs;
    const kpiContinuous24h = inWindow.length >= policy.minSamples && kpiAllOk && !hasGap && !headGap && !tailGap;

    const pendingChildCells = k.childCells.filter((cellId) => !LANDED_STATUSES.has(String(input.childCellStatuses[cellId] ?? '').toLowerCase()));
    const childCellsLanded = pendingChildCells.length === 0;

    if (tabsSeen.size > 0) reasons.push(`legacy tabs active: ${[...tabsSeen].join(',')}`);
    if (!kpiContinuous24h) {
      if (inWindow.length < policy.minSamples) reasons.push(`insufficient 24h audit samples (${inWindow.length}/${policy.minSamples})`);
      else if (headGap || tailGap || hasGap) reasons.push(`24h audit continuity gap (coverage ${coverageH}h/${policy.windowH}h)`);
      else reasons.push('KPI not continuously ok over 24h');
    }
    if (watchOnlyCount > policy.maxWatchOnly) reasons.push(`watch-only ${watchOnlyCount} > ${policy.maxWatchOnly}`);
    if (tickStallCount > policy.maxTickStalls) reasons.push(`tick-stalls ${tickStallCount} > ${policy.maxTickStalls}`);
    if (humanInterventions24h > policy.maxHumanInterventionsPerDay) reasons.push(`human interventions ${humanInterventions24h}/24h > ${policy.maxHumanInterventionsPerDay}`);
    if (!childCellsLanded) reasons.push(`child cells pending: ${pendingChildCells.join(',')}`);

    const stable = tabsSeen.size === 0
      && kpiContinuous24h
      && watchOnlyCount <= policy.maxWatchOnly
      && tickStallCount <= policy.maxTickStalls
      && humanInterventions24h <= policy.maxHumanInterventionsPerDay
      && childCellsLanded;

    return {
      id: k.id,
      label: k.label,
      stable,
      sampleCount: inWindow.length,
      coverageH,
      activeTabCount: tabsSeen.size,
      activeTabsSeen: [...tabsSeen],
      kpiContinuous24h,
      watchOnlyCount,
      tickStallCount,
      humanInterventions24h,
      childCellsLanded,
      pendingChildCells,
      reasons,
    };
  });

  const topReasons: string[] = [];
  if (corruptRows > 0) topReasons.push(`corrupt audit ledger rows: ${corruptRows}`);
  for (const k of kingdoms) {
    if (!k.stable) topReasons.push(`${k.label}(${k.id}): ${k.reasons.join(' · ')}`);
  }
  const allFourStable = corruptRows === 0 && kingdoms.length === 4 && kingdoms.every((k) => k.stable);
  return {
    at: input.now.toISOString(),
    windowH: policy.windowH,
    allFourStable,
    corruptRows,
    kingdoms,
    reasons: topReasons,
  };
}

export function renderKingdomsStabilityMarkdown(v: KingdomsStabilityVerdict): string {
  const rows = v.kingdoms.map((k) =>
    `| ${k.label} (${k.id}) | ${k.stable ? '🟢' : '🟡'} | ${k.activeTabCount} | ${k.kpiContinuous24h ? `OK (${k.coverageH}h)` : `FAIL (${k.coverageH}h)`} | ${k.watchOnlyCount} | ${k.tickStallCount} | ${k.humanInterventions24h} | ${k.childCellsLanded ? '착지' : k.pendingChildCells.join(',')} |`,
  );
  return [
    `# 4개 왕국 ${v.windowH}h 안정화 감사 원장 (${v.at})`,
    `- 종합 판정: ${v.allFourStable ? 'PASS (4/4 안정)' : 'PENDING/FAIL'} · 손상 행 ${v.corruptRows}`,
    '',
    '| 왕국 | 상태 | 탭 | KPI 연속 24h | 보기만 함 | 틱 정지 | 사람 개입/24h | 하위 칸 |',
    '|---|---|---:|---|---:|---:|---:|---|',
    ...rows,
    ...(v.reasons.length ? ['', '## 미충족 사유', ...v.reasons.map((r) => `- ${r}`)] : []),
    '',
  ].join('\n');
}

/** Convenience entry point called by AUD (`fleet-audit-kind.ts`) on every report tick (fail-soft). */
export function recordKingdomsAuditTick(
  stateRoot: string,
  now: Date,
  verdicts: readonly Pick<FleetVerdict, 'id' | 'kpiState' | 'flags'>[],
  opts: {
    readonly policy?: KingdomsStabilityPolicy;
    readonly activeTabs?: readonly string[];
    readonly humanInterventions?: Readonly<Record<string, number>>;
    readonly childCellStatuses?: Readonly<Record<string, string | undefined>>;
  } = {},
): KingdomsStabilityVerdict | null {
  const policy = opts.policy ?? (() => {
    const loaded = loadKingdomsStabilityPolicy();
    return loaded.ok ? loaded.policy : null;
  })();
  if (!policy) return null;
  const sample = buildKingdomsAuditSample(now, verdicts, opts.activeTabs ?? [], opts.humanInterventions ?? {});
  appendKingdomsAuditSample(stateRoot, sample, policy);
  const read = readKingdomsAuditSamples(stateRoot, policy);
  const verdict = evaluateKingdomsStability({
    now,
    samples: read.samples,
    corruptRows: read.corruptRows,
    childCellStatuses: opts.childCellStatuses ?? {},
  }, policy);
  try {
    const reportPath = join(stateRoot, policy.reportFile);
    mkdirSync(dirname(reportPath), { recursive: true });
    writeFileSync(reportPath, renderKingdomsStabilityMarkdown(verdict), 'utf8');
  } catch { /* fail-soft on markdown report write */ }
  return verdict;
}
