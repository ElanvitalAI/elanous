import { basename, join, resolve } from 'node:path';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { adoptionCellGate, adoptionFindings, adoptionTick, latestAdoption, legacyShimRows, liveRuns, loadGraphAdoptionPolicy, refViolations, replacedScripts, scanScriptRefs } from '../../../kit/ops-work/adoption.js';
import { censusFindings, collectSightings, normalizeScriptPath, registeredPaths } from '../../../kit/ops-work/census.js';
import { loadOpsWorkPolicy, type OpsWorkEntry } from '../../../kit/ops-work/index.js';
import { runGraph } from '../../../graph-runner/runner.js';
import { readResourceLedger } from '../../../resource-ledger/resource-ledger.js';
import { listFires, listTriggers } from '../../../loops/trigger-ledger-read.js';
import { openTriggerRegistry, promoteTrigger, readTriggerDecl, registerTrigger, rollbackTrigger, tickTriggers, type TriggerDecl } from '../../../loops/trigger-registry.js';
import { runResPatrolWith, type PatrolRunDeps } from '../../../res-policy/patrol-run.js';
import type { SimWorldScenario, SimWorldScenarioContext, SimWorldScenarioOutcome } from '../types.js';

const packageRoot = resolve(import.meta.dir, '../../../..');
const graphFile = 'graphs/ops/res-patrol.yaml';
const graphPath = join(packageRoot, graphFile);
const graphId = basename(graphFile, '.yaml');
const oldTrigger = 'cron-res-patrol-8dbd';
const oldPath = 'cron-res-patrol-8dbd.yaml';
// The runner's shipped entry owns its completion timestamp; this scene only supplies the outside clock.
const now = new Date();
const replayAt = new Date(now.getTime() - 25 * 60 * 60_000);

const fail = (reason: string, expected: unknown, observed: unknown): SimWorldScenarioOutcome => ({
  ok: false,
  reason,
  diff: `${reason}: expected ${JSON.stringify(expected)}; observed ${JSON.stringify(observed)}`,
});

/** The real patrol entry's outside ports. The ledger, process table and clock are the simulated world; runResPatrolWith is not. */
function patrolDeps(root: string, at: Date): PatrolRunDeps {
  const ledgerPath = join(root, 'resource-ledger', 'events.jsonl');
  return {
    now: () => at,
    config: () => ({ mode: 'live' }),
    ledger: () => readResourceLedger(ledgerPath),
    processTable: () => [{ pid: 501, ppid: 1, pgid: 501, stat: 'S', tty: '?', rssKb: 1024, command: 'sleep' }],
    localMemory: () => ({}),
    localHost: () => 'scene-host',
    inflightDir: () => join(root, 'inflight'),
    alive: () => false,
    cloud: async () => [],
    credentials: async () => [],
    statePath: () => join(root, 'loops', 'res-patrol', 'state.json'),
    applyReap: async () => ({ ok: false, detail: 'unexpected reap' }),
    runVmCommand: () => ({ status: 0, output: '' }),
    recordDecision: () => {},
    postCard: () => {},
    releaseSchedules: () => [],
  };
}

function seedLedger(root: string): void {
  const dir = join(root, 'resource-ledger');
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, 'events.jsonl'), `${JSON.stringify({
    event: 'host-readiness-heartbeat', at: replayAt.toISOString(),
    heartbeat: { host: 'scene-host', at: replayAt.toISOString(), sshAvailable: true, maintenance: false,
      gateProtected: false, tools: {}, sample: { load1: 0.2, memoryAvailablePercent: 80, bunProcesses: 1, bunRssMb: 32 } },
  })}\n`);
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'RES-PATROL-ADOPT', title: 'Resource patrol adoption registration gate',
  async run(ctx: SimWorldScenarioContext) {
    const policy = loadGraphAdoptionPolicy();
    const ledgerPath = join(ctx.universeRoot, 'ops-graphs', 'adoption.jsonl');
    const entry: OpsWorkEntry = { graphId: basename(graphFile, '.yaml'), file: graphFile, uses: [], header: { owner: 'OP', purpose: 'patrol', replaces: ['cron-res-patrol-8dbd.yaml'], effect: 'completion' } };
    const cell = { id: 'RES-PATROL-ADOPT', evidence: 'effect-after: completion 100%', contract: { adoption: {
      graph: 'graphs/ops/res-patrol.yaml', sim: { ref: 'supervisors/RES-PATROL-ADOPT', replay: 'ledger', diff_zero: true },
      callers: [{ id: 'cron', cell: 'RES-PATROL-ADOPT-CRON', file: 'cron-res-patrol-8dbd.yaml' }],
      live: { window_h: 24, min_rows: 1, legacy_calls: 0, effect: { metric: 'completion', before: '0%' } }, rollback: 'restore trigger',
    } } };

    // Keep the original registration-gate check: an unregistered graph must still be refused.
    adoptionTick({ policy, now, entries: [entry], declaredAt: () => now,
      runs: () => ({ runs: 1, okRuns: 1, ledgerRuns: 1, ledgerRows: 1, lastRunAt: now.toISOString() }),
      legacy: () => ({ count: 0, sources: [] }), registered: () => false,
    }, { stampPath: join(ctx.universeRoot, 'adoption.stamp'), ledgerPath, openKeys: () => [], raise: () => 'opened', resolve: () => {} });
    const verdict = adoptionCellGate(cell, id => latestAdoption(ledgerPath, id), policy, now);
    ctx.recorder.event('adoption.registration', { verdict });
    if (verdict.need !== 'missing' || !verdict.why.includes('not confirmed registered')) return { ok: false, diff: `unregistered graph was not refused: ${JSON.stringify(verdict)}` };

    seedLedger(ctx.universeRoot);
    const oldRoot = join(ctx.universeRoot, 'old-path');
    const graphRoot = join(ctx.universeRoot, 'graph-path');
    mkdirSync(oldRoot, { recursive: true }); mkdirSync(graphRoot, { recursive: true });
    seedLedger(oldRoot); seedLedger(graphRoot);

    // Enter through the shipped trigger registration and rollback doors. The schedule id is the preserved old caller;
    // no product code or shipped graph input is changed by the scene.
    const declared = readTriggerDecl(graphFile, packageRoot);
    const declaration: TriggerDecl = { ...declared, legacy: { kind: 'schedule', id: oldTrigger } };
    const db = openTriggerRegistry(ctx.universeRoot);
    const schedule: string[] = [];
    const legacyExecutions: Array<{ at: string; path: string }> = [];
    const graphRuns: Array<{ status: string; runId: string; nodes: number; firstNodeId?: string; finishedAt?: string }> = [];
    let graphResult: Awaited<ReturnType<typeof runResPatrolWith>> | undefined;
    try {
      registerTrigger(db, declaration);
      const triggerDeps = (clock: Date) => ({
        now: () => clock, vars: { seatState: ctx.universeRoot, stateRoot: ctx.universeRoot },
        scheduleAction: async (action: 'disable' | 'enable', id: string) => { schedule.push(`${action}:${id}`); },
        postCard: async () => 'scene-card', cutoverAfterOverride: undefined,
      });

      // Roll back once without changing code: the old schedule is enabled before the row becomes shadow.
      await promoteTrigger(db, graphId, triggerDeps(replayAt), 'scene cutover');
      const rolled = await rollbackTrigger(db, graphId, triggerDeps(replayAt));
      if (rolled.stage !== 'shadow' || schedule.join(',') !== `disable:${oldTrigger},enable:${oldTrigger}`) {
        return fail('rollback switch', ['shadow', `disable:${oldTrigger},enable:${oldTrigger}`], [rolled.stage, schedule]);
      }
      const oldResult = await runResPatrolWith(patrolDeps(oldRoot, replayAt));
      legacyExecutions.push({ at: replayAt.toISOString(), path: oldPath });
      ctx.recorder.event('adoption.rollback', { stage: rolled.stage, oldPath, legacyExecutions: legacyExecutions.length });

      // Promote again, then let the real trigger tick launch the real graph. Only the shell boundary is faked;
      // its command invokes the shipped RES patrol entry rather than returning a prepared answer.
      await promoteTrigger(db, graphId, triggerDeps(now), 'scene live adoption');
      const tick = await tickTriggers(db, {
        ...triggerDeps(now),
        runGraph: async (_decl, _input, runId) => {
          const run = await runGraph(graphPath, {
            quiet: true, runId, input: {}, deps: { root: graphRoot,
              runBash: async (body: string) => {
                if (!body.includes('res patrol --json')) throw new Error(`unexpected graph command: ${body}`);
                graphResult = await runResPatrolWith(patrolDeps(graphRoot, replayAt));
                return { stdout: `${JSON.stringify(graphResult)}\n`, stderr: '', exitCode: 0 };
              },
            },
          });
          const endedAt = run.finishedAt ?? run.nodes.at(-1)?.endedAt;
          graphRuns.push({ status: run.status, runId, nodes: run.nodes.length, firstNodeId: run.nodes[0]?.nodeId, ...(endedAt ? { finishedAt: endedAt } : {}) });
          return { status: run.status, runId };
        },
      }, { only: graphId });
      const trigger = tick.find(e => e.graphId === graphId && (e.event === 'done' || e.event === 'fired'));
      if (!trigger || graphRuns.length !== 1 || graphRuns[0]!.status !== 'done' || !graphResult) {
        return fail('graph caller', 'one completed graph run', { tick, graphRuns, graphResult: !!graphResult });
      }

      const replayDiff = JSON.stringify(oldResult) === JSON.stringify(graphResult) ? 0 : 1;
      if (replayDiff !== 0) return fail('ledger replay result diff', 0, replayDiff);

      const observedAt = new Date();
      const graphCompletedAt = new Date().toISOString();
      const inWindow = legacyExecutions.filter(row => Date.parse(row.at) >= observedAt.getTime() - 24 * 3_600_000 && Date.parse(row.at) <= observedAt.getTime());
      const liveRun = graphRuns[0]!;
      const registered = (db.query('SELECT stage FROM graph_trigger_registry WHERE graph_id = ?').get(graphId) as { stage?: string } | null)?.stage === 'live';
      const measure = adoptionTick({ policy, now: observedAt, entries: [entry], declaredAt: () => now,
        runs: () => ({ runs: graphRuns.length, okRuns: graphRuns.filter(r => r.status === 'done').length,
          ledgerRuns: graphRuns.length, ledgerRows: liveRun.nodes, lastRunAt: graphCompletedAt }),
        legacy: () => ({ count: inWindow.length, sources: inWindow.map(row => row.path) }), registered: () => registered,
      }, { stampPath: join(ctx.universeRoot, 'adoption-live.stamp'), ledgerPath, openKeys: () => [], raise: () => 'opened', resolve: () => {} });
      if (measure.rows !== 1) return fail('daily adoption measure', 1, measure);
      const liveVerdict = adoptionCellGate(cell, id => latestAdoption(ledgerPath, id), policy, observedAt);
      ctx.recorder.event('adoption.live', { runs: graphRuns.length, legacyCalls: inWindow.length, replayDiff, verdict: liveVerdict, trigger: trigger.event });
      if (liveVerdict.need !== 'met') return fail('daily adoption gate', 'met', liveVerdict);

      // Exercise production trigger-registry readers (discovery & routing), 24h run-ledger reader (liveRuns),
      // legacy-execution reader (legacyShimRows + collectSightings), and negative cases for bypassing callers / legacy runs.
      const windowStart = new Date(observedAt.getTime() - policy.detect.windowH * 3_600_000);
      const regRow = listTriggers(db).find(r => r.graphId === graphId);
      const fires = listFires(db, graphId, 20);
      if (!regRow || regRow.stage !== 'live' || fires.length < 1) {
        return fail('production trigger registry routing', { stage: 'live', minFires: 1 }, { regRow: regRow?.stage, fires: fires.length });
      }
      const graphRunObs = liveRuns(graphRoot, graphId, windowStart, observedAt);
      if (graphRunObs.runs < 1 || !graphRunObs.lastRunAt) {
        return fail('production liveRuns on graphRoot', { minRuns: 1, hasLastRunAt: true }, graphRunObs);
      }

      if (!liveRun.firstNodeId) return fail('graph node record', 'a recorded node ID', liveRun.firstNodeId);
      const obsRoot = join(ctx.universeRoot, 'obs-prod');
      const obsStepLedger = join(obsRoot, 'ops-graphs', `${graphId}.jsonl`);
      const obsAdoptionLedger = join(obsRoot, 'ops-graphs', 'adoption.jsonl');
      mkdirSync(join(obsRoot, 'ops-graphs'), { recursive: true });
      writeFileSync(obsStepLedger, `${JSON.stringify({ at: observedAt.toISOString(), runId: liveRun.runId, nodeId: liveRun.firstNodeId, outcome: 'ok' })}\n`);
      const prodRunsClean = liveRuns(obsRoot, graphId, windowStart, observedAt);
      const prodLegacyClean = legacyShimRows(obsRoot, graphId, windowStart);
      if (prodRunsClean.runs !== 1 || prodRunsClean.okRuns !== 1 || prodRunsClean.ledgerRuns !== 1 || prodRunsClean.ledgerRows !== 1 || prodLegacyClean !== 0) {
        return fail('production clean readers', { runs: 1, okRuns: 1, ledgerRuns: 1, ledgerRows: 1, legacy: 0 }, { prodRunsClean, prodLegacyClean });
      }
      adoptionTick({
        policy, now: observedAt, entries: [entry], declaredAt: () => now,
        runs: (g, since) => liveRuns(obsRoot, g, since, observedAt),
        legacy: (e, since) => ({ count: legacyShimRows(obsRoot, e.graphId, since), sources: [] }),
        registered: e => listTriggers(db).some(t => t.graphId === e.graphId && t.stage === 'live'),
      }, { stampPath: join(obsRoot, 'adoption-clean.stamp'), ledgerPath: obsAdoptionLedger, openKeys: () => [], raise: () => 'opened', resolve: () => {} });
      const prodCleanVerdict = adoptionCellGate(cell, id => latestAdoption(obsAdoptionLedger, id), policy, observedAt);
      if (prodCleanVerdict.need !== 'met') return fail('production clean adoption gate', 'met', prodCleanVerdict);

      // Negative case 1: observed legacy execution via legacy-shim row + crontab sighting blocks adoption.
      writeFileSync(obsStepLedger, `${JSON.stringify({ at: observedAt.toISOString(), runId: liveRun.runId, nodeId: liveRun.firstNodeId, outcome: 'ok' })}\n${JSON.stringify({ at: observedAt.toISOString(), runId: 'legacy-1', nodeId: liveRun.firstNodeId, caller: 'legacy-shim:cron', outcome: 'ok' })}\n`);
      const prodLegacySeen = legacyShimRows(obsRoot, graphId, windowStart);
      if (prodLegacySeen !== 1) return fail('production legacyShimRows observed', 1, prodLegacySeen);
      const opsPolicy = loadOpsWorkPolicy();
      const simHome = `/home/scene-${ctx.seed}`;
      const simSeatState = `${simHome}/hq/seat-state`;
      const legacyScript = `${simSeatState}/OP/tools/cron-res-patrol-8dbd.sh`;
      const { sightings } = collectSightings({
        crontab: () => `*/5 * * * * zsh ${legacyScript}`,
        launchd: () => [],
        processes: () => '',
      }, opsPolicy, simHome);
      const legacySighting = sightings.filter(s => normalizeScriptPath(s.path, simHome) === legacyScript);
      if (legacySighting.length !== 1) return fail('production legacy sighting discovery', 1, sightings);
      const legacyObservedAt = new Date(observedAt.getTime() + 1000);
      const legacyTick = adoptionTick({
        policy, now: legacyObservedAt, entries: [entry], declaredAt: () => now,
        runs: (g, since) => liveRuns(obsRoot, g, since, legacyObservedAt),
        legacy: (e, since) => {
          const shim = legacyShimRows(obsRoot, e.graphId, since);
          const count = (shim ?? 0) + legacySighting.length;
          return { count, knownCount: count, sources: [...(shim ? [`legacy-shim×${shim}`] : []), ...legacySighting.map(s => `${s.source}:${s.path}`)] };
        },
        registered: e => listTriggers(db).some(t => t.graphId === e.graphId && t.stage === 'live'),
      }, { stampPath: join(obsRoot, 'adoption-legacy.stamp'), ledgerPath: obsAdoptionLedger, openKeys: () => [], raise: () => 'opened', resolve: () => {} });
      const legacyBlockedVerdict = adoptionCellGate(cell, id => latestAdoption(obsAdoptionLedger, id), policy, legacyObservedAt);
      const legacyFindings = adoptionFindings({
        policy, now: legacyObservedAt, entries: [entry], declaredAt: () => now,
        runs: (g, since) => liveRuns(obsRoot, g, since, legacyObservedAt),
        legacy: (e, since) => {
          const shim = legacyShimRows(obsRoot, e.graphId, since);
          const count = (shim ?? 0) + legacySighting.length;
          return { count, knownCount: count, sources: [...(shim ? [`legacy-shim×${shim}`] : []), ...legacySighting.map(s => `${s.source}:${s.path}`)] };
        },
        registered: e => listTriggers(db).some(t => t.graphId === e.graphId && t.stage === 'live'),
      });
      if (legacyTick.rows !== 1 || legacyBlockedVerdict.need !== 'missing' || !legacyFindings.findings.some(f => f.kind === 'legacy-live')) {
        return fail('negative observed legacy execution', { need: 'missing', kind: 'legacy-live' }, { legacyTick, legacyBlockedVerdict, findings: legacyFindings.findings });
      }

      // Negative case 2: bypassing caller in repo code and in crontab census.
      const scripts = new Set(replacedScripts([entry]).keys());
      const bypassRefs = scanScriptRefs([{ path: 'src/bypass-caller.ts', text: `run("{seatState}/OP/tools/${oldPath}");\n` }], scripts, policy);
      const bypassVerdict = refViolations(bypassRefs, policy, observedAt);
      if (bypassVerdict.unallowed.length !== 1 || bypassVerdict.unallowed[0]?.script !== oldPath) {
        return fail('negative bypassing caller refViolations', { unallowed: 1, script: oldPath }, bypassVerdict);
      }
      const known = registeredPaths([entry], opsPolicy, { seatState: simSeatState, home: simHome }, null);
      const bypassCensus = censusFindings(sightings, known, opsPolicy);
      if (bypassCensus.length !== 1 || bypassCensus[0]?.path !== legacyScript) {
        return fail('negative bypassing caller census', { count: 1, path: legacyScript }, bypassCensus);
      }
      ctx.recorder.event('adoption.production_readers', {
        graphRootRuns: graphRunObs.runs,
        prodCleanRuns: prodRunsClean.okRuns,
        legacyBlocked: legacyBlockedVerdict.need,
        bypassUnallowed: bypassVerdict.unallowed.length,
        bypassCensus: bypassCensus.length,
      });

      return { ok: true };
    } finally {
      db.close();
    }
  },
}];
