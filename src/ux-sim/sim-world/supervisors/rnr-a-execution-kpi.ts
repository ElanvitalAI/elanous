// SIM-WORLD supervisors · RNR-A-EXECUTION-KPI (0.4.3 P1 · E4 conformance)
// Proves 1-hour accountable-actor directive execution KPI across 5 seeds on both engines:
//   1. Correlation binding separates executed, unexecuted, waiting, pending_deadline, duplicate, unobserved.
//   2. Ack-only (simple receipt) past due counts as unexecuted (NOT executed); absent events count as unobserved.
//   3. Exact parity across hourly retro, situation board, CLI (--retro / --json), and crossCheckExistingMeter.
//   4. Failure paths: directive/action read failure -> unobserved, concurrent duplicate -> duplicate, empty events -> unobserved.
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Command } from 'commander';
import { registerRnrCommands } from '../../../cli/rnr-cli.js';
import {
  aExecutionSituationLine,
  computeAExecutionKpi,
  computeAExecutionKpiSafe,
  crossCheckExistingMeter,
  formatAExecutionRetroSection,
  loadLiaisonMap,
  situationBlock,
  type ActorActionEvent,
  type DirectiveRecord,
} from '../../../kit/liaison/index.js';
import { writeSituation } from '../../../kit/liaison/live.js';
import type { SimWorldScenario, SimWorldScenarioContext, SimWorldScenarioOutcome } from '../types.js';

const MINUTE_MS = 60_000; // Source: RNR-A-EXECUTION-KPI 1-hour window unit (minutes -> ms)
const fail = (reason: string, diff: string): SimWorldScenarioOutcome => ({ ok: false, reason, diff });

async function sceneRnrExecutionKpi(
  ctx: SimWorldScenarioContext,
): Promise<SimWorldScenarioOutcome> {
  const seed = ctx.seed;
  const nowMs = Date.parse('2026-12-02T08:00:00.000Z') + seed * MINUTE_MS;
  const now = new Date(nowMs);
  const agoMin = (m: number): string => new Date(nowMs - m * MINUTE_MS).toISOString();
  const aheadMin = (m: number): string => new Date(nowMs + m * MINUTE_MS).toISOString();

  const [actorA, actorB, actorC, actorD, actorE, actorF, actorU] = [
    `SIM-EXEC-A-${seed}`,
    `SIM-EXEC-B-${seed}`,
    `SIM-ACKONLY-C-${seed}`,
    `SIM-REFUSE-D-${seed}`,
    `SIM-WAIT-E-${seed}`,
    `SIM-PENDING-F-${seed}`,
    `SIM-UNOBS-U-${seed}`,
  ];

  const directives: DirectiveRecord[] = [
    { id: `d-${seed}-1`, correlationId: `corr-${seed}-1`, accountable: actorA, domain: 'dom-1', issuedAt: agoMin(45), dueAt: agoMin(15) },
    // Duplicate of corr-1 inside 1h window -> excluded from validDenominator
    { id: `d-${seed}-2`, correlationId: `corr-${seed}-1`, accountable: actorA, domain: 'dom-1', issuedAt: agoMin(30), dueAt: agoMin(10) },
    { id: `d-${seed}-3`, correlationId: `corr-${seed}-2`, accountable: actorB, domain: 'dom-2', issuedAt: agoMin(40), dueAt: agoMin(10) },
    // Ack-only past due -> MUST classify as unexecuted (simple receipt is not execution)
    { id: `d-${seed}-4`, correlationId: `corr-${seed}-3`, accountable: actorC, domain: 'dom-3', issuedAt: agoMin(50), dueAt: agoMin(20) },
    // Explicit refusal with reason
    { id: `d-${seed}-5`, correlationId: `corr-${seed}-4`, accountable: actorD, domain: 'dom-4', issuedAt: agoMin(35), dueAt: agoMin(5) },
    // Waiting
    { id: `d-${seed}-6`, correlationId: `corr-${seed}-5`, accountable: actorE, domain: 'dom-5', issuedAt: agoMin(25), dueAt: agoMin(5) },
    // Pending deadline (due still in future)
    { id: `d-${seed}-7`, correlationId: `corr-${seed}-6`, accountable: actorF, domain: 'dom-6', issuedAt: agoMin(10), dueAt: aheadMin(20) },
    // Absent telemetry actor -> unobserved
    { id: `d-${seed}-8`, correlationId: `corr-${seed}-7`, accountable: actorU, domain: 'dom-7', issuedAt: agoMin(20), dueAt: agoMin(5) },
    // Outside 60-min window -> excluded
    { id: `d-${seed}-old`, correlationId: `corr-${seed}-old`, accountable: actorA, domain: 'dom-1', issuedAt: agoMin(75), dueAt: agoMin(65) },
  ];

  const actions: ActorActionEvent[] = [
    { eventId: `ev-${seed}-1`, correlationId: `corr-${seed}-1`, actor: actorA, kind: 'ack', at: agoMin(44) },
    { eventId: `ev-${seed}-2`, correlationId: `corr-${seed}-1`, actor: actorA, kind: 'executed', at: agoMin(40), action: 'act-1' },
    { eventId: `ev-${seed}-3`, correlationId: `corr-${seed}-2`, actor: actorB, kind: 'executed', at: agoMin(35), action: 'act-2' },
    { eventId: `ev-${seed}-4`, correlationId: `corr-${seed}-3`, actor: actorC, kind: 'ack', at: agoMin(49) },
    { eventId: `ev-${seed}-5`, correlationId: `corr-${seed}-4`, actor: actorD, kind: 'refused', at: agoMin(32), reason: 'out-of-scope-refusal' },
    { eventId: `ev-${seed}-6`, correlationId: `corr-${seed}-5`, actor: actorE, kind: 'waiting', at: agoMin(22), reason: 'awaiting-upstream' },
    { eventId: `ev-${seed}-7`, correlationId: `corr-${seed}-6`, actor: actorF, kind: 'ack', at: agoMin(9) },
  ];

  const kpi = computeAExecutionKpi({
    directives,
    actions,
    now,
    unobservedActors: [actorU],
  });

  if (!kpi.observable || kpi.executionRatePct !== 50 || kpi.counts.validDenominator !== 4
      || kpi.counts.executed !== 2 || kpi.counts.unexecuted !== 2 || kpi.counts.waiting !== 1
      || kpi.counts.pendingDeadline !== 1 || kpi.counts.duplicate !== 1 || kpi.counts.unobserved !== 1) {
    return fail('kpi-counts-mismatch', JSON.stringify(kpi.counts));
  }
  const byId = new Map(kpi.items.map((item) => [item.id, item]));
  if (byId.get(`d-${seed}-4`)?.status !== 'unexecuted' || byId.get(`d-${seed}-4`)?.ackOnly !== true) {
    return fail('ack-only-counted-executed', JSON.stringify(byId.get(`d-${seed}-4`)));
  }
  if (byId.get(`d-${seed}-8`)?.status !== 'unobserved') {
    return fail('absent-telemetry-not-unobserved', JSON.stringify(byId.get(`d-${seed}-8`)));
  }

  // Cross-check with existing meter (agreement & drift detection)
  const crossOk = crossCheckExistingMeter(kpi, { executed: 2, unexecuted: 2, duplicate: 1 });
  const crossDiff = crossCheckExistingMeter(kpi, { executed: 3, unexecuted: 1, duplicate: 0 });
  if (!crossOk.agree || crossOk.diffs.length !== 0 || crossDiff.agree || crossDiff.diffs.length === 0) {
    return fail('crosscheck-mismatch', JSON.stringify({ crossOk, crossDiff }));
  }

  // Parity across retro section, situation board, and rnr CLI
  const sitLine = aExecutionSituationLine(kpi);
  const retro = formatAExecutionRetroSection(kpi);
  if (!sitLine.includes('50.0%(2/4)') || !retro.includes('50.0% (2/4)') || !retro.includes('out-of-scope-refusal')) {
    return fail('surface-format-mismatch', JSON.stringify({ sitLine, retro }));
  }

  const runCli = async (args: string[]): Promise<string> => {
    const out: string[] = [];
    const prog = new Command();
    prog.exitOverride();
    registerRnrCommands(prog, { log: (s) => out.push(s), error: () => {}, loadExecutionKpi: () => kpi });
    await prog.parseAsync(['node', 'x', 'rnr', 'execution-kpi', ...args]);
    return out.join('\n');
  };
  const cliSit = await runCli([]);
  const cliRetro = await runCli(['--retro']);
  const cliJson = JSON.parse(await runCli(['--json'])) as { executionRatePct: number; counts: Record<string, number> };
  if (cliSit !== sitLine || cliRetro !== retro || cliJson.executionRatePct !== 50 || cliJson.counts.validDenominator !== 4) {
    return fail('cli-parity-mismatch', JSON.stringify({ cliJson }));
  }

  const root = mkdtempSync(join(tmpdir(), `sim-rnr-exec-s${seed}-`));
  try {
    const snapDir = join(root, 'snaps');
    const written = writeSituation(
      join(root, 'state'),
      {
        now: now.toISOString(),
        targets: { landsPerH: 20, greensPerH: 10 },
        landsLastHour: 12,
        greensLastHour: 6,
        land: { readyToLand: 3, slots: 2 },
        hands: { free: [`SIM-FREE-${seed}`], holdingIdle: [] },
        frozen: [],
        readyCells: 4,
        awaitingPregate: [],
      },
      snapDir,
      { aExecutionKpi: () => kpi },
    );
    const map = loadLiaisonMap();
    const block = situationBlock(snapDir, map, { recipe: false });
    if (written?.aExecutionKpi?.executionRatePct !== 50 || !block.includes('50.0%(2/4)')) {
      return fail('situation-board-missing-kpi', block);
    }

    // Failure path 1: directive / action read failure -> unobserved (not 0% or 100%)
    const boom = (): never => { throw new Error('sim-read-error'); };
    const dirFail = computeAExecutionKpiSafe(boom, () => [], now);
    const actFail = computeAExecutionKpiSafe(() => directives, boom, now);
    if (dirFail.observable || dirFail.executionRatePct !== null || dirFail.unobservedReason !== 'directives_read_failed') {
      return fail('directive-read-failure-not-unobserved', JSON.stringify(dirFail));
    }
    if (actFail.observable || actFail.executionRatePct !== null || actFail.unobservedReason !== 'actions_read_failed') {
      return fail('action-read-failure-not-unobserved', JSON.stringify(actFail));
    }

    // Failure path 2: concurrent identical directives at same instant -> exact 1 valid + rest duplicate
    const sameAt = agoMin(20);
    const concDirectives: DirectiveRecord[] = ['x1', 'x2', 'x3'].map((id) => ({
      id,
      correlationId: `conc-${seed}`,
      accountable: actorA,
      issuedAt: sameAt,
      dueAt: agoMin(5),
    }));
    const concActions: ActorActionEvent[] = [
      { eventId: `ev-c-${seed}`, correlationId: `conc-${seed}`, actor: actorA, kind: 'executed', at: agoMin(10) },
    ];
    const concKpi = computeAExecutionKpi({ directives: concDirectives, actions: concActions, now });
    if (concKpi.counts.duplicate !== 2 || concKpi.counts.validDenominator !== 1 || concKpi.counts.executed !== 1) {
      return fail('concurrent-duplicate-failed', JSON.stringify(concKpi.counts));
    }

    // Failure path 3: empty action event input with directives present -> unobserved
    const emptyKpi = computeAExecutionKpi({ directives: [directives[0]!], actions: [], now });
    if (emptyKpi.observable || emptyKpi.executionRatePct !== null || emptyKpi.unobservedReason !== 'actions_empty' || emptyKpi.counts.unobserved !== 1) {
      return fail('empty-events-not-unobserved', JSON.stringify(emptyKpi));
    }

    // Large input edge scalability (2,000 directives x 4,000 events under budget)
    const batchCount = 2_000;
    const largeDir: DirectiveRecord[] = [];
    const largeAct: ActorActionEvent[] = [];
    for (let i = 0; i < batchCount; i++) {
      const seat = `SIM-BATCH-${i % 20}`;
      largeDir.push({ id: `ld-${i}`, correlationId: `lc-${i}`, accountable: seat, issuedAt: agoMin(35), dueAt: agoMin(5) });
      largeAct.push({ eventId: `la-${i}`, correlationId: `lc-${i}`, actor: seat, kind: 'ack', at: agoMin(30) });
      if (i % 2 === 0) largeAct.push({ eventId: `lx-${i}`, correlationId: `lc-${i}`, actor: seat, kind: 'executed', at: agoMin(15) });
    }
    const largeKpi = computeAExecutionKpi({ directives: largeDir, actions: largeAct, now });
    if (largeKpi.counts.totalInWindow !== batchCount || largeKpi.executionRatePct !== 50) {
      return fail('large-input-mismatch', JSON.stringify(largeKpi.counts));
    }

    ctx.recorder.event('sup:rnr-a-execution-kpi', {
      seed,
      engine: ctx.engine,
      validDenominator: kpi.counts.validDenominator,
      executed: kpi.counts.executed,
      unexecuted: kpi.counts.unexecuted,
      executionRatePct: kpi.executionRatePct,
      duplicate: kpi.counts.duplicate,
      unobserved: kpi.counts.unobserved,
      crossCheckAgree: true,
      readFailureUnobserved: true,
      concurrentDuplicateCount: concKpi.counts.duplicate,
      emptyEventsUnobserved: true,
      largeBatchCount: batchCount,
    });
    return { ok: true };
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

export const simWorldScenarios: SimWorldScenario[] = [
  {
    id: 'RNR-A-EXECUTION-KPI',
    title: 'RNR-A-EXECUTION-KPI: 1h correlation binding, ack-only split, surface parity, cross-check, and 3 failure paths across 5 seeds',
    run: sceneRnrExecutionKpi,
  },
];
