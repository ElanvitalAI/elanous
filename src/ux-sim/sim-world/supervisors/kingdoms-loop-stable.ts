// SIM-WORLD supervisors · KINGDOMS-LOOP-STABLE (0.4.2 P0 · 대표 11-28 17:4x «수호자·자원국·발행국·판정국 모두 루프 에이전트로 안정화»).
// Drives the real AUD 4-kingdoms stability kit (src/kit/fleet-audit/kingdoms-stability.ts · graphs/policies/kingdoms-stability.yaml)
// across a virtual 24h clock (97 ticks every 15m) and fault injections (LLM 0 · network 0).
import { appendFileSync, existsSync, mkdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { FleetVerdict } from '../../../kit/fleet-audit/index.js';
import {
  appendKingdomsAuditSample, buildKingdomsAuditSample, evaluateKingdomsStability,
  loadKingdomsStabilityPolicy, readKingdomsAuditSamples, recordKingdomsAuditTick,
} from '../../../kit/fleet-audit/kingdoms-stability.js';
import type { SimWorldScenario, SimWorldScenarioContext, SimWorldScenarioOutcome } from '../types.js';

const fail = (reason: string, diff: string): SimWorldScenarioOutcome => ({ ok: false, reason, diff });

function okVerdicts(): Array<Pick<FleetVerdict, 'id' | 'kpiState' | 'flags'>> {
  return ['guardian', 'res-patrol', 'release-rocket', 'judge-butler'].map((id) => ({
    id,
    kpiState: 'ok',
    flags: [],
  }));
}

const ALL_GREEN_CHILDREN: Readonly<Record<string, string>> = {
  'VM-ACTUATOR-ONE': 'green',
  'RES-LOOP-STABLE': 'green',
  'REL-LOOP-STABLE': 'green',
  'JUD-LOOP-KINGDOM': 'green',
};

async function runStable24h(ctx: SimWorldScenarioContext): Promise<SimWorldScenarioOutcome> {
  const loaded = loadKingdomsStabilityPolicy();
  if (!loaded.ok) return fail('policy-unreadable', loaded.error);
  const policy = loaded.policy;

  const stateRoot = join(ctx.universeRoot, `k24-s${ctx.seed}-${ctx.engine}`);
  mkdirSync(stateRoot, { recursive: true });
  const t0 = Date.parse('2026-12-01T00:00:00.000Z') + ctx.seed * 60_000;
  const ticks = 97; // 24h / 15m + 1 boundary tick
  let lastNow = new Date(t0);

  for (let i = 0; i < ticks; i += 1) {
    lastNow = new Date(t0 + i * 15 * 60_000);
    const sample = buildKingdomsAuditSample(lastNow, okVerdicts(), [], {});
    const appended = appendKingdomsAuditSample(stateRoot, sample, policy);
    if (!appended.ok) return fail('append-failed', appended.error);
  }

  // Record final tick + markdown report through AUD's own entry point
  const recorded = recordKingdomsAuditTick(stateRoot, lastNow, okVerdicts(), {
    policy,
    activeTabs: [],
    humanInterventions: {},
    childCellStatuses: ALL_GREEN_CHILDREN,
  });
  if (!recorded || !recorded.allFourStable) {
    return fail('not-stable-24h', JSON.stringify(recorded?.reasons ?? 'null'));
  }

  // Simulate restart: reload JSONL ledger from disk and re-evaluate
  const reloaded = readKingdomsAuditSamples(stateRoot, policy);
  if (!reloaded.ok || reloaded.corruptRows !== 0 || reloaded.samples.length < ticks) {
    return fail('reload-failed', `samples=${reloaded.samples.length} corrupt=${reloaded.corruptRows}`);
  }
  const verdict = evaluateKingdomsStability({
    now: lastNow,
    samples: reloaded.samples,
    corruptRows: reloaded.corruptRows,
    childCellStatuses: ALL_GREEN_CHILDREN,
  }, policy);
  if (!verdict.allFourStable || verdict.kingdoms.length !== 4) {
    return fail('reloaded-not-stable', JSON.stringify(verdict.reasons));
  }
  const reportPath = join(stateRoot, policy.reportFile);
  if (!existsSync(reportPath) || !readFileSync(reportPath, 'utf8').includes('PASS (4/4 안정)')) {
    return fail('report-missing', reportPath);
  }

  ctx.recorder.event('kingdoms-loop-stable.24h', {
    seed: ctx.seed,
    engine: ctx.engine,
    samples: reloaded.samples.length,
    allFourStable: verdict.allFourStable,
  });
  return { ok: true };
}

async function runFaults(ctx: SimWorldScenarioContext): Promise<SimWorldScenarioOutcome> {
  const loaded = loadKingdomsStabilityPolicy();
  if (!loaded.ok) return fail('policy-unreadable', loaded.error);
  const policy = loaded.policy;

  const t0 = Date.parse('2026-12-01T00:00:00.000Z') + ctx.seed * 60_000;
  const ticks = 97;
  const endNow = new Date(t0 + (ticks - 1) * 15 * 60_000);
  const healthySamples = Array.from({ length: ticks }, (_, i) =>
    buildKingdomsAuditSample(new Date(t0 + i * 15 * 60_000), okVerdicts(), [], {}),
  );

  // Fault 1: Legacy tab open (JUD-B active on one tick) → jud fails tabsZero
  const withTab = healthySamples.map((s, i) => (i === 40 ? { ...s, activeTabs: ['JUD-B'] } : s));
  const vTab = evaluateKingdomsStability({ now: endNow, samples: withTab, childCellStatuses: ALL_GREEN_CHILDREN }, policy);
  if (vTab.allFourStable || vTab.kingdoms.find((k) => k.id === 'jud')?.activeTabCount !== 1) {
    return fail('fault1-legacy-tab', JSON.stringify(vTab));
  }

  // Fault 2: Watch-only + tick-stall + KPI breach mid-24h → breaks continuous 24h
  const withWatch = healthySamples.map((s, i) => (i === 50 ? {
    ...s,
    agents: s.agents.map((a) => (a.id === 'release-rocket' ? { ...a, kpiState: 'breach' as const, watchOnly: true, stalled: true } : a)),
  } : s));
  const vWatch = evaluateKingdomsStability({ now: endNow, samples: withWatch, childCellStatuses: ALL_GREEN_CHILDREN }, policy);
  const relRow = vWatch.kingdoms.find((k) => k.id === 'rel');
  if (vWatch.allFourStable || !relRow || relRow.kpiContinuous24h || relRow.watchOnlyCount !== 1 || relRow.tickStallCount !== 1) {
    return fail('fault2-watch-stall-kpi', JSON.stringify(relRow));
  }

  // Fault 3: Human intervention (Claude OP proxy / manual hand fix) → fails humanInterventionZero
  const withHuman = healthySamples.map((s, i) => (i === 60 ? { ...s, humanInterventions: { res: 1 } } : s));
  const vHuman = evaluateKingdomsStability({ now: endNow, samples: withHuman, childCellStatuses: ALL_GREEN_CHILDREN }, policy);
  if (vHuman.allFourStable || vHuman.kingdoms.find((k) => k.id === 'res')?.humanInterventions24h !== 1) {
    return fail('fault3-human-intervention', JSON.stringify(vHuman));
  }

  // Fault 4: Pending yellow child cell → fails childCellsLanded (honest, never false green)
  const vPending = evaluateKingdomsStability({
    now: endNow,
    samples: healthySamples,
    childCellStatuses: { ...ALL_GREEN_CHILDREN, 'REL-LOOP-STABLE': 'yellow' },
  }, policy);
  if (vPending.allFourStable || vPending.kingdoms.find((k) => k.id === 'rel')?.childCellsLanded !== false) {
    return fail('fault4-child-pending', JSON.stringify(vPending));
  }

  // Fault 5: Empty ledger + insufficient span (< 24h) + corrupt JSONL row + unreadable policy → fail-closed
  const vEmpty = evaluateKingdomsStability({ now: endNow, samples: [], childCellStatuses: ALL_GREEN_CHILDREN }, policy);
  if (vEmpty.allFourStable) return fail('fault5-empty-passed', 'empty ledger returned stable');
  const vShort = evaluateKingdomsStability({ now: endNow, samples: healthySamples.slice(-10), childCellStatuses: ALL_GREEN_CHILDREN }, policy);
  if (vShort.allFourStable) return fail('fault5-short-span-passed', '2.5h span returned stable');

  const corruptRoot = join(ctx.universeRoot, `k-corrupt-s${ctx.seed}-${ctx.engine}`);
  mkdirSync(corruptRoot, { recursive: true });
  for (const s of healthySamples) appendKingdomsAuditSample(corruptRoot, s, policy);
  appendFileSync(join(corruptRoot, policy.ledgerFile), '{not-valid-json\n', 'utf8');
  const corruptRead = readKingdomsAuditSamples(corruptRoot, policy);
  const vCorrupt = evaluateKingdomsStability({
    now: endNow,
    samples: corruptRead.samples,
    corruptRows: corruptRead.corruptRows,
    childCellStatuses: ALL_GREEN_CHILDREN,
  }, policy);
  if (corruptRead.corruptRows !== 1 || vCorrupt.allFourStable) {
    return fail('fault5-corrupt-ignored', JSON.stringify({ corruptRows: corruptRead.corruptRows, allFourStable: vCorrupt.allFourStable }));
  }

  const badPolicy = loadKingdomsStabilityPolicy('/nonexistent/kingdoms-stability.yaml');
  if (badPolicy.ok) return fail('fault5-missing-policy-passed', 'missing policy returned ok');

  ctx.recorder.event('kingdoms-loop-stable.faults', { seed: ctx.seed, engine: ctx.engine, checked: 5 });
  return { ok: true };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'KINGDOMS-LOOP-STABLE-24H',
    title: 'virtual 24h clock across all 4 kingdoms (guardian · res · rel · jud): tabs 0 · continuous 24h KPI ok · watch-only 0 · tick-stalls 0 · human 0 · child cells landed',
    run: runStable24h,
  },
  {
    id: 'KINGDOMS-LOOP-STABLE-FAULTS',
    title: 'legacy tab, watch-only/tick-stall/KPI breach, human intervention, pending child cell, short span, corrupt JSONL, and unreadable policy all fail closed',
    run: runFaults,
  },
];
