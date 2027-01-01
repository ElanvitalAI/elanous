// SCENE-AUTHOR-393047DB5FAFEB921CE3FC74-REST-REMAINING — prove recovery and scheduler dispatch at the real graph entry point.
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { getElanousConfigDirOverride, getElanousConfigDirOverrideSource, resetElanousConfigDir, setElanousConfigDir } from '../../../elanous-config-dir.js';
import { runGraph } from '../../../graph-runner/runner.js';
import { defaultConditionProbes } from '../../../loops/trigger-conditions.js';
import { listFires, openTriggerRegistry, requestFire, tickTriggers } from '../../../loops/trigger-registry.js';
import { observeFleet, home, json } from '../../../kit/supply-refill/depth.js';
import { rosterNode } from '../../../kit/supply-refill/roster.js';
import { simCellContract } from '../fleet/cell-contract.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';
import { simWorldScenarios as diagnosticScenarios } from './GOAL-FU-RECOVERY-AE9596D3B3970544CB49-5984-PROOF.js';

const repo = resolve(import.meta.dir, '../../../..');
const version = '9.9.23';
const KPI = 'SUPPLY placeable_roster_depth=0/40 roster_total=6431/250 MUST=0/50 main=5614/150 reserve=817/100 basics:features=2759:3672 target=2:1 time_below_floor_min=0/0';
const goalId = 'FU-SYNTHETIC-RECOVERY-5984';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'SCENE-AUTHOR-393047DB5FAFEB921CE3FC74-REST-REMAINING',
  title: 'Prove recovery and scheduler dispatch from the real graph entry point',
  async run(ctx) {
    const previous = getElanousConfigDirOverride();
    const previousSource = getElanousConfigDirOverrideSource();
    const diagnosticRoot = join(ctx.universeRoot, 'diagnostic');
    const recoveryRoot = join(ctx.universeRoot, 'recovery');
    setElanousConfigDir(recoveryRoot);
    try {
      // The delivered part remains pinned: the historical proof still distinguishes the empty source from a bare KPI.
      const diagnostic = await diagnosticScenarios[0]!.run({ ...ctx, universeRoot: diagnosticRoot });
      if (diagnostic.ok !== true) return simWorldFailure('Delivered diagnostic proof regressed', JSON.stringify(diagnostic));

      const conductor = join(recoveryRoot, 'loop-agents/fleet-conductor');
      mkdirSync(conductor, { recursive: true });
      writeFileSync(join(conductor, 'ledger.json'), JSON.stringify({
        goals: {
          [goalId]: {
            id: goalId,
            kind: 'loop',
            status: 'done',
            summary: 'FU: Restore one synthetic roster cell after the low-watermark failure.',
            version,
          },
        },
        batches: {},
        pregates: {},
      }));
      const now = new Date();
      writeFileSync(join(conductor, 'candidates.json'), JSON.stringify({
        run: 'recovery-report',
        at: now.toISOString(),
        boards: [version],
        capacity: { freeHosts: 1 },
        supply: { read: true, depth: { placeable: 0, main: 5614, reserve: 817, must: 0, basics: 2759, features: 3672 }, why: {} },
      }));
      await observeFleet(recoveryRoot, conductor, 'recovery-report', now, 0);
      const tick = json(join(home(recoveryRoot), 'tick.json'));
      if (tick?.kpi !== KPI) return simWorldFailure(`Recovery input was not observed literally: ${tick?.kpi}`);

      const db = openTriggerRegistry(recoveryRoot, repo);
      const seen: string[] = [];
      const runs: string[] = [];
      const runSupplyGraph = async (input: Record<string, unknown>, runId: string) => runGraph(
        join(repo, 'graphs/triggers/supply-refill.yaml'),
        {
          input: { ...input, vars: { stateRoot: recoveryRoot } },
          runId,
          quiet: true,
          deps: {
            root: repo,
            runBash: async (_command, options) => {
              const graphInput = JSON.parse(readFileSync(options.env!.ELANOUS_GRAPH_CONTEXT!, 'utf8')) as {
                nodeInput: { operation: string };
              };
              seen.push(graphInput.nodeInput.operation);
              const result = await rosterNode(
                graphInput as never,
                { working: version, scheduled: [] },
                async cells => {
                  for (const cell of cells) cell.contract = simCellContract(cell.id);
                },
              );
              return { stdout: JSON.stringify(result), stderr: '', exitCode: 0 };
            },
          },
        },
      );
      try {
        // Keep one deterministic synthetic event at the product's real scheduler door; the
        // observation helper may leave a regular due window in the same fresh registry.
        db.query('DELETE FROM graph_trigger_fires').run();
        const registered = db.query('SELECT decl_json FROM graph_trigger_registry WHERE graph_id = ?').get('supply-refill') as { decl_json: string };
        const declaration = JSON.parse(registered.decl_json) as { cron?: string };
        declaration.cron = '0 0 1 1 *';
        db.query('UPDATE graph_trigger_registry SET decl_json = ? WHERE graph_id = ?').run(JSON.stringify(declaration), 'supply-refill');
        requestFire(db, 'supply-refill', now, 'synthetic low-watermark recovery');
        const schedulerEvents = await tickTriggers(db, {
          vars: { stateRoot: recoveryRoot, seatState: join(recoveryRoot, 'seat') },
          now: () => now,
          probes: defaultConditionProbes(),
          runGraph: async (_decl, input, runId) => {
            runs.push(runId);
            const result = await runSupplyGraph({ ...input }, runId);
            return result.status === 'done'
              ? { status: 'done', runId }
              : { status: 'failed', runId, error: result.reason ?? `graph status ${result.status}` };
          },
          postCard: async () => 'sim-card',
          scheduleAction: async () => {},
        }, { only: 'supply-refill' });
        const fires = listFires(db, 'supply-refill');
        const ledger = readFileSync(join(recoveryRoot, 'supply-refill', 'ledger.jsonl'), 'utf8')
          .trim().split('\n').map(line => JSON.parse(line) as { outcome: string; count: number });
        const added = ledger.at(-1);
        const observed = {
          diagnostic: diagnostic.ok,
          seen,
          recovery: { outcome: added?.outcome, count: added?.count },
          dispatch: { runs: runs.length, fired: schedulerEvents.some(event => event.event === 'fired'), status: fires[0]?.status },
        };
        ctx.recorder.event('recovery-dispatch', observed);
        const expected = {
          diagnostic: true,
          seen: ['measure', 'collect', 'author', 'lint', 'add'],
          recovery: { count: 1 },
          dispatch: { runs: 1, fired: true, status: 'dispatched' },
        };
        for (const key of ['diagnostic', 'seen', 'recovery', 'dispatch'] as const) {
          if (JSON.stringify(observed[key]) !== JSON.stringify(expected[key])) {
            return simWorldFailure(`literal mismatch ${key}: actual=${JSON.stringify(observed[key])} expected=${JSON.stringify(expected[key])}`);
          }
        }
      } finally {
        db.close();
      }
      return { ok: true };
    } finally {
      if (previous) setElanousConfigDir(previous, previousSource); else resetElanousConfigDir();
    }
  },
}];
