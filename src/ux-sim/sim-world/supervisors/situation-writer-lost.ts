// SITUATION-WRITER-LOST — Stage meter keeps situation.json under 20m old for 1h after install
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import type { Facts } from '../../../kit/bottleneck-doctor/index.js';
import { situationDir } from '../../../kit/liaison/live.js';
import { runStageMeterNode } from '../../../kit/stage-meter/node.js';
import { runGraph, type GraphRunState } from '../../../graph-runner/runner.js';
import { openTriggerRegistry, readTriggerDecl, registerTrigger, tickTriggers } from '../../../loops/trigger-registry.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const GRAPH_PATH = resolve('graphs/triggers/stage-meter.yaml');
const MAX_AGE_MS = 20 * 60_000;
const FIVE_MIN_MS = 5 * 60_000;

const fakeFacts = (at: number): Facts => ({
  at,
  metrics: { lands_per_hour: 12, greens_per_hour: 7 },
  risk: {} as Facts['risk'],
  overloadedHosts: [],
  throughputAt: null,
});

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'SITUATION-WRITER-LOST',
    title: 'Stage meter keeps situation.json under 20m old for 1h after install',
    async run(ctx) {
      const stateRoot = join(ctx.universeRoot, 'state');
      mkdirSync(stateRoot, { recursive: true });
      const situationFile = join(situationDir(stateRoot), 'situation.json');
      mkdirSync(dirname(situationFile), { recursive: true });

      const installAt = new Date(Math.floor(Date.now() / FIVE_MIN_MS) * FIVE_MIN_MS + 1_000);
      let clock = installAt;
      let stallWrite = false;
      const runs: GraphRunState[] = [];
      let writes = 0;

      const runMeterGraph = async (runId: string): Promise<GraphRunState> => {
        const realNow = Date.now;
        Date.now = () => clock.getTime();
        try {
          return await runGraph(GRAPH_PATH, {
            runId,
            quiet: true,
            input: { vars: { stateRoot } },
            deps: {
              root: stateRoot,
              runBash: async (_command, opts) => {
                try {
                  const context = JSON.parse(readFileSync(opts.env!.ELANOUS_GRAPH_CONTEXT!, 'utf8'));
                  const result = await runStageMeterNode(context, {
                    observe: (async (_root: string, now: number) => fakeFacts(now)) as never,
                    situation: {
                      write: async (root, now) => {
                        if (stallWrite) return;
                        const file = join(situationDir(root), 'situation.json');
                        mkdirSync(dirname(file), { recursive: true });
                        writeFileSync(file, JSON.stringify({ at: now.toISOString() }));
                        writes++;
                      },
                    },
                  });
                  return { stdout: JSON.stringify(result), stderr: '', exitCode: 0 };
                } catch (error) {
                  return { stdout: JSON.stringify({ outcome: 'error', error: String(error) }), stderr: String(error), exitCode: 1 };
                }
              },
            },
          });
        } finally {
          Date.now = realNow;
        }
      };

      const db = openTriggerRegistry(stateRoot);
      try {
        const decl = readTriggerDecl(GRAPH_PATH, resolve('.'));
        if (decl.cron !== '*/5 * * * *') {
          return simWorldFailure(`Expected stage-meter cron '*/5 * * * *', got '${decl.cron}'`);
        }
        registerTrigger(db, decl, { now: installAt });

        const deps = {
          now: () => clock,
          vars: { stateRoot, seatState: join(ctx.universeRoot, 'seat') },
          postCard: async () => 'card',
          scheduleAction: async () => {},
          runGraph: async (_decl: unknown, _input: unknown, runId: string) => {
            const result = await runMeterGraph(runId);
            runs.push(result);
            return { status: result.status, runId };
          },
        };

        let maxObservedAgeMs = 0;
        for (let step = 0; step <= 12; step++) {
          clock = new Date(installAt.getTime() + step * FIVE_MIN_MS);
          await tickTriggers(db, deps, { only: 'stage-meter' });

          if (!existsSync(situationFile)) {
            return simWorldFailure(`situation.json missing at step ${step} (${step * 5}m after install)`);
          }
          const parsed = JSON.parse(readFileSync(situationFile, 'utf8')) as { at?: string };
          const writtenAt = typeof parsed.at === 'string' ? Date.parse(parsed.at) : Number.NaN;
          if (!Number.isFinite(writtenAt)) {
            return simWorldFailure(`situation.json has invalid 'at' at step ${step}: ${JSON.stringify(parsed)}`);
          }
          const ageMs = clock.getTime() - writtenAt;
          if (ageMs < 0 || ageMs > MAX_AGE_MS) {
            return simWorldFailure(`situation.json age ${Math.round(ageMs / 60_000)}m exceeded 20m at step ${step}`);
          }
          maxObservedAgeMs = Math.max(maxObservedAgeMs, ageMs);
        }

        if (writes < 4 || runs.length !== 13) {
          return simWorldFailure(`Expected 13 ticks and >=4 situation writes over 1h, got runs=${runs.length} writes=${writes}`);
        }

        // E1: stalled write that leaves situation.json old must fail the graph run, never return done
        stallWrite = true;
        writeFileSync(situationFile, JSON.stringify({ at: new Date(clock.getTime() - 60 * 60_000).toISOString() }));
        clock = new Date(clock.getTime() + FIVE_MIN_MS);
        await tickTriggers(db, deps, { only: 'stage-meter' });
        const failedRun = runs.at(-1);
        if (!failedRun || failedRun.status !== 'failed') {
          return simWorldFailure(`Expected stalled write to end in 'failed', got ${failedRun?.status ?? 'none'}`);
        }

        ctx.recorder.event('situation-writer-lost', {
          ticks: runs.length,
          writes,
          maxObservedAgeMs,
          failedStatus: failedRun.status,
        });
        return { ok: true };
      } finally {
        db.close();
      }
    },
  },
];
