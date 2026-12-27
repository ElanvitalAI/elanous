import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { runGraph } from '../../../graph-runner/runner.js';
import { openTriggerRegistry, readTriggerDecl, registerTrigger, tickTriggers } from '../../../loops/trigger-registry.js';
import { machineTrigger } from '../../../res-graphs/machine-trigger.js';
import { observeMachine } from '../../../res-graphs/machine-live.js';
import { emptyFleet, saveFleet } from '../../../res-graphs/spot-workers.js';
import { writeHost } from '../../../resource-ledger/host-registry.js';
import { resourceLedgerPath } from '../../../resource-ledger/resource-ledger.js';
import { spotWorld } from '../fleet/guardian-spot-workers.js';
import { machineSwitchesOn } from '../ops/machine-switches.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';
import type { HostFact } from '../../../kit/resource-facts/types.js';

const repo = resolve(import.meta.dir, '../../../..');
const graphFile = 'graphs/triggers/guardian-machine-lifecycle.yaml';
const HOST = 'aws9';
const EXPECTED_REASON = 'decide: aws9: Machine lifecycle failed at provision: Interrupted drain without a recorded replacement';
const EXPECTED_FIRE_ERROR = `graph run failed: ${EXPECTED_REASON}`;

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'MACHINE-SWEEP-FAIL-CARRIES-REASON',
    title: 'Rejected host in machine-sweep carries host name and reason to execution record error',
    async run(ctx) {
      const root = join(ctx.universeRoot, 'state');
      mkdirSync(root, { recursive: true });
      const now = new Date('2026-12-22T19:55:00Z');
      const worldLedgerPath = resourceLedgerPath(root);
      const w = spotWorld(root, { now, worldLedgerPath, placedBatches: () => ({}), stageSlots: () => ({ stages: {} }) });
      const db = openTriggerRegistry(root);
      try {
        const d = w.deps();
        d.deskJobs = () => [];
        d.newWorkHold = () => null;
        const offer = d.policy.offers.find(o => o.market === 'spot' && o.provider === 'aws')!;
        const fact: HostFact = {
          host: HOST,
          paid: true,
          paidApproved: true,
          preemptible: true,
          hq: false,
          roles: ['test'],
          health: 'healthy',
          priority: 1,
          ncpu: null,
          note: null,
          source: 'ledger',
          tags: ['cloud:aws', 'billing:spot'],
        };
        writeHost(
          { host: HOST, op: 'add', by: 'loop:guardian', kind: 'vm', health: 'ready', reason: 'Synthetic worker', addTags: [...(fact.tags ?? [])] },
          { ledgerPath: worldLedgerPath, now },
        );
        saveFleet(d, {
          ...emptyFleet(),
          workers: [{
            host: HOST,
            stage: 'replacement',
            offerId: offer.id,
            provider: offer.provider,
            region: offer.region,
            market: offer.market,
            zone: offer.zone,
            type: offer.type,
            instanceId: 'i-aws9',
            state: 'draining',
            why: 'Machine lifecycle',
            launchedAt: '2026-12-22T19:00:00Z',
            stateAt: '2026-12-22T19:30:00Z',
            roles: ['test'],
            hourlyUsd: offer.maxHourlyUsd,
            publicIp: null,
            tailnetIp: '100.64.0.9',
          }],
        });
        await machineSwitchesOn(root, now);
        mkdirSync(join(root, 'machine-lifecycle'), { recursive: true });
        writeFileSync(
          join(root, 'machine-lifecycle', `${HOST}.json`),
          JSON.stringify({ at: '2026-12-22T19:30:00Z', failures: 3 }),
        );
        mkdirSync(join(root, 'host-readiness'), { recursive: true });
        writeFileSync(
          join(root, 'host-readiness/last.json'),
          JSON.stringify({ results: [{ host: HOST, measuredAt: now.toISOString(), outcome: 'not-ready' }] }),
        );

        const decl = readTriggerDecl(graphFile, repo);
        registerTrigger(db, decl, { now, packageRoot: repo });

        const observe: typeof observeMachine = (r, h, row, deps) => observeMachine(r, h, row, deps, {
          network: async () => ({ lookup: async () => ({ id: 'd', name: HOST, addresses: ['100.64.0.9'] }), remove: async () => {}, rename: async () => {} }) as never,
          inventory: async () => ({ providers: [], hosts: [] }),
          run: async () => '{}',
          hosts: () => [fact],
        });

        const captured: { sweepJson: Record<string, unknown> | null } = { sweepJson: null };
        let runReason: string | undefined;
        let runStatus: string | undefined;
        await tickTriggers(db, {
          now: () => now,
          vars: { stateRoot: root, seatState: d.seatState },
          postCard: async () => 'card',
          scheduleAction: async () => {},
          runGraph: async (graph, input, runId) => {
            const state = await runGraph(resolve(repo, graph.file), {
              input,
              runId,
              quiet: true,
              deps: {
                root,
                runBash: async (_command, opts) => {
                  const graphCtx = JSON.parse(readFileSync(opts!.env!.ELANOUS_GRAPH_CONTEXT!, 'utf8'));
                  const result = await machineTrigger(graphCtx, false, d, () => [fact], observe);
                  captured.sweepJson = result as unknown as Record<string, unknown>;
                  return { stdout: JSON.stringify(result), stderr: '', exitCode: 0 };
                },
              },
            });
            runStatus = state.status;
            runReason = state.reason;
            return { status: state.status, runId, ...(state.status === 'done' ? {} : { error: state.reason ?? `ended at ${state.path.at(-1) ?? '?'}` }) };
          },
        }, { only: decl.graphId });

        const fire = db
          .query('SELECT status, error FROM graph_trigger_fires WHERE graph_id = ? ORDER BY rowid DESC LIMIT 1')
          .get(decl.graphId) as { status: string; error: string | null } | null;

        ctx.recorder.event('machine_sweep_fail', {
          sweepWhy: captured.sweepJson?.why ?? null,
          runStatus: runStatus ?? null,
          runReason: runReason ?? null,
          fireStatus: fire?.status ?? null,
          fireError: fire?.error ?? null,
        });
        ctx.recorder.event('simkit.metric', {
          tasks: 1,
          completed: runReason === EXPECTED_REASON && fire?.error === EXPECTED_FIRE_ERROR ? 1 : 0,
          hints: 0,
          calls: 1,
        });

        if (runStatus !== 'failed') {
          return simWorldFailure('graph run status must be failed', `got ${JSON.stringify(runStatus)}`);
        }
        if (!runReason || runReason.includes('no-reason')) {
          return simWorldFailure('graph run reason must not be no-reason', `got ${JSON.stringify(runReason)}`);
        }
        if (runReason !== EXPECTED_REASON) {
          return simWorldFailure(`expected run reason «${EXPECTED_REASON}»`, `got «${runReason}»`);
        }
        if (!fire || fire.status !== 'exception') {
          return simWorldFailure('execution fire record status must be exception', `got ${JSON.stringify(fire)}`);
        }
        if (!fire.error || fire.error.includes('no-reason')) {
          return simWorldFailure('execution fire record error must not be no-reason', `got ${JSON.stringify(fire.error)}`);
        }
        if (fire.error !== EXPECTED_FIRE_ERROR) {
          return simWorldFailure(`expected fire error «${EXPECTED_FIRE_ERROR}»`, `got «${fire.error}»`);
        }
        return { ok: true };
      } finally {
        db.close();
        w.restoreEnv();
      }
    },
  },
];
