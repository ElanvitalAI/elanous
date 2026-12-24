// Review #50222: generate matched child-harness runs through the fleet driver and inspect the real matrix.
// Drives the real runM1 runner, verb unit graphs, hand-tab handler, child-harness fleet driver,
// subagent verb runner, world-ledger idleM1Tab selection, and `graph runs verb-matrix --m1` CLI
// inside ctx.universeRoot against fake external effects only.
import { Command } from 'commander';
import { EventEmitter } from 'node:events';
import type { ChildProcess } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { idleM1Tab, runM1 } from '../../../../scripts/hetero-m1-live.js';
import { buildMakeDocOutput, buildVerifyEnvelope, buildVerifyOutput, unpackMakeDocEnvelope } from '../../../../scripts/graph-units/verbs-envelope.js';
import { plainDraft, plainGate, plainReview } from '../../../../scripts/graph-units/verbs/plain-dir.js';
import { researchUnitOutput } from '../../../../scripts/graph-units/verbs/research.js';
import { watchUnitOutput } from '../../../../scripts/graph-units/verbs/watch.js';
import { resetElanousConfigDir } from '../../../elanous-config-dir.js';
import { graphSubagentDoor } from '../../../graph-runner/body-handler.js';
import { registerGraphCommands } from '../../../graph-runner/graph-cli.js';
import { readGraphRun, runGraph } from '../../../graph-runner/runner.js';
import type { GraphRunOptions } from '../../../graph-runner/runner-types.js';
import { createTaExecuteHandler } from '../../../graph-runner/ta-execute-handler.js';
import { taDecideHandler } from '../../../graph-runner/ta-decide-make-handlers.js';
import { taRememberHandler } from '../../../graph-runner/ta-remember-handler.js';
import type { m1VerbBodyView } from '../../../graph-runner/verb-body-matrix.js';
import { foldWorld } from '../../../resource-ledger/world-registry.js';
import { createChildHarnessFleetDriver } from '../../../worker/fleet-child-harness.js';
import { loadWorkerFleetPolicy } from '../../../worker/fleet.js';
import { currentElanWorkdirFacts, loadElanWorkdirPolicy, resolveElanWorkdirContract } from '../../../worker/workdir-contract.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

type MatrixView = ReturnType<typeof m1VerbBodyView>;

const EXPECTED_VERBS = ['watch', 'research', 'decide', 'make', 'execute', 'verify', 'remember'] as const;
const TWO_BODIES = ['hand-tab', 'child-harness'] as const;

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'GOAL-POST-LAND-CORE-50222-PROOF',
    title: 'Close M1 7-verb x 2-body (14/14) live runs and verify M1 matrix',
    async run(ctx) {
      const root = join(ctx.universeRoot, 'm1-close');
      mkdirSync(root, { recursive: true });
      const lines: string[] = [];
      let delivered = 0;
      let verifiedHandoffs = 0;
      let triggerRevived = 0;

      const graphDeps: GraphRunOptions['deps'] = {
        root,
        memoryIdentity: { memberId: 'synthetic-member', universe: 'test', provenance: 'sim' },
        inProcessHandlers: {
          'ta-decide': taDecideHandler,
          'ta-remember': taRememberHandler,
          'ta-execute': createTaExecuteHandler({
            executors: {
              'trigger.revive': request => {
                triggerRevived++;
                const undo = request.undo as { action?: unknown } | undefined;
                if (undo?.action !== 'trigger.retire') {
                  return { ok: false, result: 'missing retire undo', evidence: { applied: false } };
                }
                return { ok: true, result: 'Synthetic trigger revived', evidence: { applied: true }, undo: request.undo };
              },
            },
          }),
        },
        async runBash(command, options) {
          const runCtx = JSON.parse(readFileSync(options.env!.ELANOUS_GRAPH_CONTEXT!, 'utf8'));
          let value: unknown;
          if (command.includes('/verbs/watch.ts')) {
            value = await watchUnitOutput(runCtx.input);
          } else if (command.includes('"dryRun":true')) {
            value = { outcome: 'done', result: { met: true, key: 'dry-run', detail: 'dry-run' }, evidence: { method: 'trigger-conditions', dryRun: true } };
          } else if (command.includes('/verbs/research.ts')) {
            value = await researchUnitOutput(runCtx.input.ask, async topic => ({
              topic, skill: 'OmniSearch', ok: true,
              output: 'Synthetic source https://example.org/source',
              metadata: {}, startedAt: '', finishedAt: '', durationMs: 0,
            }));
          } else if (command.includes('make-doc-input')) {
            value = unpackMakeDocEnvelope(runCtx.input);
          } else if (command.includes('make-doc-output')) {
            value = buildMakeDocOutput(runCtx);
          } else if (command.includes('verify-envelope')) {
            if (!runCtx.input.context.handoff_ref?.manifestPath || runCtx.input.context.handoff_ref.manifestPath !== runCtx.input.context.handoff_in) {
              throw new Error('verify-envelope lost make handoff reference');
            }
            verifiedHandoffs++;
            value = buildVerifyEnvelope(runCtx);
          } else if (command.includes('verify-output ')) {
            value = buildVerifyOutput(runCtx, runCtx.nodeId);
          } else if (command.includes('headless-goal-loop.ts')) {
            value = await plainDraft(runCtx, runCtx.outputs.prepare.goal, {
              brain: async (_prompt, cwd) => {
                writeFileSync(join(cwd, 'fixture.md'), '# Ready\n');
                return { ok: true, reply: 'Fixture written' };
              },
            });
          } else if (command.includes('verify-stage.ts')) {
            value = command.endsWith(' gate')
              ? plainGate(runCtx)
              : await plainReview(runCtx, runCtx.input.ask, {
                  brain: async () => ({ ok: true, reply: '{"verdict":"pass","must-fix":[],"summary":"Fixture checked"}' }),
                });
          } else {
            throw new Error(`Unexpected recipe: ${command}`);
          }
          return { exitCode: 0, stdout: JSON.stringify(value), stderr: '' };
        },
      };

      let dryRunChild = false;
      async function runUnit(command: readonly string[]) {
        const input = JSON.parse(command[command.indexOf('--input') + 1]!);
        return runGraph(command[command.indexOf('run') + 1]!, {
          input,
          dryRun: dryRunChild,
          quiet: true,
          routeGraphEvents: false,
          deps: graphDeps,
          ...(command.includes('--launch-key') ? { launchKey: command[command.indexOf('--launch-key') + 1] } : {}),
        });
      }

      const hand = {
        async open(request: { command: readonly string[] }) {
          delivered++;
          await runUnit(request.command);
          return { pane: 'synthetic-pane', delivered: true };
        },
        async status(pane: string) {
          return { pane, state: 'idle' as const, lastOutputAgoSec: 0 } as any;
        },
        async readRun(graph: string, id: string) {
          try { return readGraphRun(graph, id, root); }
          catch (error) {
            if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
            return undefined;
          }
        },
        now: () => performance.now(),
        wait: async () => {},
      };

      const childHost = {
        git() { throw new Error('Plain fixture must not use git'); },
        rssBytes: () => null,
        start(command: readonly string[]) {
          const child = Object.assign(new EventEmitter(), {
            stdout: new EventEmitter(),
            stderr: new EventEmitter(),
            kill: () => true,
          });
          setTimeout(async () => {
            try {
              const out = await runUnit(command);
              child.stdout.emit('data', Buffer.from(`${JSON.stringify(out)}\n`));
              child.emit('close', 0);
            } catch (error) {
              child.stderr.emit('data', Buffer.from(String(error)));
              child.emit('close', 1);
            }
          }, 0);
          return child as unknown as ChildProcess;
        },
      };

      const subagentDoor = graphSubagentDoor(async (_args, opts) => {
        const tools = opts.buildChildToolCatalog!(opts.cwd!);
        const result = await tools.dispatch(tools.specs[0]!.name, {});
        return { output: JSON.stringify(result) };
      }, { available: () => false } as any, {}, () => 0);

      const readMatrix = async (): Promise<{ view: MatrixView; exitCode: number }> => {
        let stdout = '';
        const program = new Command().configureOutput({ writeOut: text => { stdout += text; } });
        registerGraphCommands(program, { root });
        const savedExit = process.exitCode ?? 0;
        process.exitCode = 0;
        try {
          await program.parseAsync(['graph', 'runs', 'verb-matrix', '--m1', '--json'], { from: 'user' });
          const exitCode = typeof process.exitCode === 'number' ? process.exitCode : 0;
          return { view: JSON.parse(stdout) as MatrixView, exitCode };
        } finally {
          process.exitCode = savedExit;
        }
      };

      try {
        // Verify world-ledger idle hand-tab selection rejects busy tabs and picks the live idle eln hand tab.
        const at = new Date().toISOString();
        const actors = foldWorld([
          { event: 'world-actor', at, by: 'sim', actor: { id: 'pane:hand-sim', kind: 'pane', mode: 'owner', registered: true, owner: 'sim', purpose: 'sim-hand' } },
          { event: 'world-sweep', at, by: 'sim', scope: 'registries', ok: true, appeared: ['pane:hand-sim'], gone: [], beats: {}, counts: {} },
        ], new Date()).actors;
        const pane = { address: 'w/t/p', seat: 'sim-hand', title: 'sim-hand', workspace: 'sim', kind: 'eln', state: 'idle', activityState: 'idle' };
        const busyPane = { ...pane, seat: 'sim-busy', address: 'w/t/busy', state: 'working' };
        if (idleM1Tab(actors, [busyPane, pane]) !== pane) {
          return simWorldFailure('idleM1Tab did not select the idle registered eln hand tab', 'world-selection-mismatch');
        }

        // Phase 1: run only hand-tab (7/14 of the 2-body matrix).
        await runM1({ configDir: root, universe: 'test', from: 'sim', body: 'hand-tab' }, {
          log: line => lines.push(line),
          graphDeps,
          hand,
          cli: async () => { throw new Error('Injected hand port must not spawn CLI'); },
        });

        // Run a real child-harness dry-run on the watch unit; it must not satisfy watch/child-harness.
        const dryFolder = join(root, 'dry-watch-work');
        mkdirSync(dryFolder, { recursive: true });
        writeFileSync(join(dryFolder, 'ready.txt'), 'ready\n');
        const fleetPolicy = loadWorkerFleetPolicy();
        const dryDriver = createChildHarnessFleetDriver(childHost, { afterDone: null });
        const dryContract = resolveElanWorkdirContract({
          ...currentElanWorkdirFacts({ run: 'm1-dry-watch', repo: dryFolder, universe: 'test' }),
          stateRoot: root, configDir: root,
        }, loadElanWorkdirPolicy());
        async function runMatchedChild(dry: boolean): Promise<string> {
          dryRunChild = dry;
          try {
          const dryCapsule = await dryDriver.spawn({
            goal: 'Handle the synthetic M1 fixture: watch',
            owner: 'sim',
            params: {
              repo: dryFolder,
              workdir: dryContract,
              deliverable: 'document',
              verb: 'watch',
              context: { workdir: dryFolder, universe: 'test', condition: { kind: 'watch', watch: 'file-exists:' + join(dryFolder, 'ready.txt') } },
              prior: { ready: true },
            },
          }, fleetPolicy.drivers['child-harness']!, () => {});
          while (!dryDriver.end(dryCapsule.ref)) await new Promise(r => setTimeout(r, 10));
          await dryDriver.cleanup!(dryCapsule.ref, fleetPolicy.drivers['child-harness']!);
          const dryHandback = dryDriver.handoff(dryCapsule.ref);
          if (!dryHandback) throw new Error('Missing child handoff');
          const dryReceipt = JSON.parse(readFileSync(join(dryHandback.artifactsDir, 'verb.watch.json'), 'utf8'));
          const dryRunId = dryReceipt.runId;
          const dryGraphId = dryReceipt.graphId;
          if (typeof dryRunId !== 'string' || !dryRunId || typeof dryGraphId !== 'string' || !dryGraphId) {
            throw new Error('Missing child receipt identity');
          }
          const dryRecord = readGraphRun(dryGraphId, dryRunId, root);
          if (Boolean(dryRecord.dryRun) !== dry || dryRecord.status !== 'done') {
            throw new Error(`Unexpected child record: ${JSON.stringify(dryRecord)}`);
          }
          return dryRunId;
          } finally {
            dryRunChild = false;
          }
        }
        const dryRunId = await runMatchedChild(true);

        const afterHand = await readMatrix();
        const handCells = afterHand.view.cells.filter(c => c.body === 'hand-tab');
        const childCellsBefore = afterHand.view.cells.filter(c => c.body === 'child-harness');
        if (afterHand.exitCode !== 1 || afterHand.view.complete
          || afterHand.view.rejected !== 1
          || afterHand.view.cells.some(c => c.lastRunId === dryRunId)
          || handCells.length !== 7 || handCells.some(c => c.runs !== 1 || !c.lastRunId)
          || childCellsBefore.length !== 7 || childCellsBefore.some(c => c.runs !== 0 || c.lastRunId !== null)) {
          return simWorldFailure(`after hand-tab expected 7/7 hand-tab, 0/7 child-harness, and rejected dry-run ${dryRunId}: ${JSON.stringify(afterHand)}`, 'hand-phase-mismatch');
        }

        // The identical request, with only dry-run status changed, must be counted.
        const liveRunId = await runMatchedChild(false);
        const matched = await readMatrix();
        const watch = matched.view.cells.find(c => c.verb === 'watch' && c.body === 'child-harness');
        if (watch?.runs !== 1 || watch.lastRunId !== liveRunId || liveRunId === dryRunId || matched.view.rejected !== 1) {
          return simWorldFailure(`matched live run was not counted: ${JSON.stringify(matched)}`, 'matched-live-mismatch');
        }

        // Phase 2: run child-harness to close all 14 combinations of 7 verbs x 2 bodies.
        await runM1({ configDir: root, universe: 'test', from: 'sim', body: 'child-harness' }, {
          log: line => lines.push(line),
          graphDeps,
          childHost,
          cli: async () => { throw new Error('Injected childHost must not spawn CLI'); },
        });

        const afterTwoBodies = await readMatrix();
        const twoBodyCells = EXPECTED_VERBS.flatMap(verb =>
          TWO_BODIES.map(body => afterTwoBodies.view.cells.find(c => c.verb === verb && c.body === body)),
        );
        const twoBodyIds = twoBodyCells.map(c => c?.lastRunId).filter((id): id is string => Boolean(id));
        const missingTwoBody = EXPECTED_VERBS.flatMap(verb =>
          TWO_BODIES.filter(body => !afterTwoBodies.view.cells.find(c => c.verb === verb && c.body === body && c.runs === (verb === 'watch' && body === 'child-harness' ? 2 : 1) && c.lastRunId))
            .map(body => `${verb}/${body}`),
        );
        if (twoBodyCells.length !== 14 || twoBodyIds.length !== 14 || new Set(twoBodyIds).size !== 14
          || twoBodyIds.includes(dryRunId) || afterTwoBodies.view.rejected !== 1 || missingTwoBody.length !== 0) {
          return simWorldFailure(`expected 14/14 distinct completed 7x2 cells (excluding dryRunId=${dryRunId}), missing=${missingTwoBody.join(',')}`, 'matrix-14-incomplete');
        }

        // Phase 3: also run subagent body so full `graph runs verb-matrix --m1` reaches complete=true (21/21, exit 0).
        await runM1({ configDir: root, universe: 'test', from: 'sim', body: 'subagent' }, {
          log: line => lines.push(line),
          graphDeps,
          subagentDoor,
          cli: async () => { throw new Error('Injected subagentDoor must not spawn CLI'); },
        });

        const afterAll = await readMatrix();
        const allIds = afterAll.view.cells.map(c => c.lastRunId).filter((id): id is string => Boolean(id));
        if (afterAll.exitCode !== 0 || !afterAll.view.complete || !afterAll.view.distinct
          || afterAll.view.missing.length !== 0 || afterAll.view.cells.length !== 21
          || allIds.includes(dryRunId) || afterAll.view.rejected !== 1
          || new Set(allIds).size !== 21 || delivered !== 7 || verifiedHandoffs !== 3 || triggerRevived !== 3) {
          return simWorldFailure(`expected full M1 closure (exit=0, 21/21): ${JSON.stringify({ exitCode: afterAll.exitCode, view: afterAll.view, delivered, verifiedHandoffs, triggerRevived })}`, 'full-m1-incomplete');
        }

        ctx.recorder.event('m1.matrix', {
          twoBodyCompleted: twoBodyIds.length,
          twoBodyTotal: 14,
          allCompleted: allIds.length,
          delivered,
          verifiedHandoffs,
          triggerRevived,
        });
        ctx.recorder.event('simkit.metric', { tasks: 14, completed: 14, hints: 0, calls: delivered + 7 });
        return { ok: true };
      } finally {
        resetElanousConfigDir();
      }
    },
  },
];
