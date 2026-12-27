import { basename, join, resolve } from 'node:path';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { adoptionCellGate, adoptionTick, latestAdoption, loadGraphAdoptionPolicy } from '../../../kit/ops-work/adoption.js';
import type { OpsWorkEntry } from '../../../kit/ops-work/index.js';
import { runGraph } from '../../../graph-runner/runner.js';
import { readResourceLedger } from '../../../resource-ledger/resource-ledger.js';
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
    const graphRuns: Array<{ status: string; runId: string; nodes: number; finishedAt?: string }> = [];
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
          graphRuns.push({ status: run.status, runId, nodes: run.nodes.length, ...(endedAt ? { finishedAt: endedAt } : {}) });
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
      return { ok: true };
    } finally {
      db.close();
    }
  },
}];
