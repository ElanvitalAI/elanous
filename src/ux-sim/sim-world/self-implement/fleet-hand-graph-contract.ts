// HETERO-M1-VERB-ON-HAND-TAB-5-1 — Fleet hand graph results preserve collected verb outputs.
// Drives real `createVerbOnHandTabHandler`, `createHandFleetDriver`, `resolveRunContract`, and
// `preserveSharedHandGraphResult` across two shipped verb executions in an isolated universe.
import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { GraphRunState } from '../../../graph-runner/runner-types.js';
import { resolveVerb, shippedVerbCatalog } from '../../../graph-runner/verb-catalog.js';
import { createVerbOnHandTabHandler } from '../../../graph-runner/verb-on-hand-tab.js';
import {
  RUN_CONTRACT_ENV,
  carryRunContract,
  preserveSharedHandGraphResult,
  resolveRunContract,
} from '../../../self-implement/graph-run-contract.js';
import { createHandFleetDriver } from '../../../worker/fleet-hand.js';
import { SIMKIT_METRIC_EVENT } from '../../simkit/receipt.js';
import type { SimWorldScenario } from '../types.js';

const childNodeId = 'unit';
const researchStepId = 'node-research';
const decideStepId = 'node-decide';

function buildExpectedRun(
  graphId: string,
  runId: string,
  nodeId: string,
  call: string,
  graphPath: string,
  runtime: string,
  workspace: string,
  payload: Record<string, unknown>,
  nodeOutput: Record<string, unknown>,
): GraphRunState {
  const identity = JSON.stringify([graphId, runId, nodeId, call, runtime, workspace, payload]);
  const launchKey = 'hand-verb:' + createHash('sha256').update(identity).digest('hex');
  const launchKeySha256 = createHash('sha256').update(launchKey).digest('hex');
  const expectedRunId = 'launch-' + launchKeySha256.slice(0, 32);
  return {
    runId: expectedRunId,
    graphId: call.split('@')[0]!,
    graphPath,
    dryRun: false,
    status: 'done',
    executed: 1,
    statePath: join(tmpdir(), `${expectedRunId}.json`),
    startedAt: '2026-12-08T00:00:00.000Z',
    path: ['unit', 'done'],
    nodes: [{
      nodeId: childNodeId,
      ok: true,
      exit: 0,
      executed: true,
      output: nodeOutput,
      startedAt: '2026-12-08T00:00:00.000Z',
      endedAt: '2026-12-08T00:00:00.000Z',
    }],
    launchKeySha256,
    input: payload,
  };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'FLEET-HAND-GRAPH-CONTRACT',
    title: 'Fleet hand graph results preserve collected verb outputs',
    async run(ctx) {
      const baseDir = ctx.universeRoot || tmpdir();
      mkdirSync(baseDir, { recursive: true });
      const workdir = mkdtempSync(join(baseDir, 'fleet-hand-verb-'));
      try {
        const { catalog } = shippedVerbCatalog();
        const researchUnit = catalog ? resolveVerb(catalog, 'research') : null;
        const decideUnit = catalog ? resolveVerb(catalog, 'decide') : null;
        if (!researchUnit || !decideUnit) {
          return { ok: false, diff: 'missing shipped verb units', reason: 'missing shipped verb units' };
        }

        const graphId = 'fleet-hand-graph';
        const parentRunId = 'run-sim-1';
        const workspace = 'sim-ws';
        const runtime = 'eln';

        const researchRun = buildExpectedRun(
          graphId,
          parentRunId,
          researchStepId,
          researchUnit.call,
          researchUnit.path,
          runtime,
          workspace,
          { ask: 'Inspect contract on origin/main' },
          { result: { summary: 'inspected shared hand contract' }, evidence: { checked: ['graph-run-contract.ts'] } },
        );
        const decideRun = buildExpectedRun(
          graphId,
          parentRunId,
          decideStepId,
          decideUnit.call,
          decideUnit.path,
          runtime,
          workspace,
          { ask: 'Choose envelope strategy', context: { workdir }, prior: { step: 1 } },
          { result: { decision: 'preserve-verb-outputs', risk: 'low' }, evidence: { chosenOption: 'A' } },
        );

        const runsById = new Map<string, GraphRunState>([
          [researchRun.runId, researchRun],
          [decideRun.runId, decideRun],
        ]);

        const handler = createVerbOnHandTabHandler({
          async open() {
            return { pane: 'sim-pane-1', delivered: true };
          },
          async status(pane) {
            return { pane, state: 'idle', reason: 'ready', inputEmpty: true, lastOutputAgoSec: 0, tool: null };
          },
          async readRun(_childGraphId, childRunId) {
            return runsById.get(childRunId);
          },
          now: () => 0,
          async wait() {},
        });

        const researchRes = await handler({
          graphId,
          runId: parentRunId,
          nodeId: researchStepId,
          input: {
            verb: 'research',
            workspace,
            runtime,
            ask: 'Inspect contract on origin/main',
            context: { workdir },
            prior: {},
          },
          outputs: {},
        });
        const decideRes = await handler({
          graphId,
          runId: parentRunId,
          nodeId: decideStepId,
          input: {
            verb: 'decide',
            workspace,
            runtime,
            ask: 'Choose envelope strategy',
            context: { workdir },
            prior: { step: 1 },
          },
          outputs: {},
        });

        const driver = createHandFleetDriver(async () => ({
          exitCode: 0,
          message: 'line 1\nnode-decide finished cleanly',
        }));
        const collectedScreen = await driver.collect!(
          'sim-pane-1',
          {
            id: 'hand',
            label: 'hand',
            contractKind: 'pane-agent',
            receives: ['pty'],
            operations: ['spawn', 'collect', 'stop'],
            collectTailLines: 5,
            defaultRuntime: 'eln',
            runtimes: {},
            cost: { rssMb: null, minutes: null, source: 'sim' },
            workspaceDir: null,
            salvageDir: null,
          },
          'done',
        );

        const contract = resolveRunContract({
          env: {
            [RUN_CONTRACT_ENV]: carryRunContract({
              substrate: 'pod',
              profile: 'impl-draft',
              effects: 'draft-pr',
            }),
          } as unknown as NodeJS.ProcessEnv,
        });
        const preserved = preserveSharedHandGraphResult({
          ok: researchRes.ok && decideRes.ok,
          outcome: decideRes.outcome,
          graphId,
          runId: parentRunId,
          runtime,
          pane: 'sim-pane-1',
          contract,
          collectedNodes: [
            { nodeId: researchStepId, outcome: researchRes.outcome, result: researchRes.result, undo: researchRes.undo, evidence: researchRes.evidence },
            { nodeId: decideStepId, outcome: decideRes.outcome, result: decideRes.result, undo: decideRes.undo, evidence: decideRes.evidence },
          ],
          tail: collectedScreen.tail,
        });

        ctx.recorder.event('fleet-hand.verb-outputs', {
          count: preserved.verbOutputs.length,
          verbs: preserved.verbOutputs.map((v) => v.verb),
          substrate: preserved.contract.substrate,
          tail: preserved.tail,
        });
        ctx.recorder.event(SIMKIT_METRIC_EVENT, {
          tasks: 2,
          completed: 2,
          hints: 0,
          calls: 2,
          costUsd: 0,
          timeMs: 1,
        });

        const errors: string[] = [];
        if (preserved.verbOutputs.length !== 2) errors.push(`expected 2 verb outputs, got ${preserved.verbOutputs.length}`);
        if (preserved.verbOutputs.map((v) => v.verb).join(',') !== 'research,decide') {
          errors.push(`unexpected verbs: ${preserved.verbOutputs.map((v) => v.verb).join(',')}`);
        }
        if ((preserved.verbOutputs[1]?.result as { decision?: string } | undefined)?.decision !== 'preserve-verb-outputs') {
          errors.push('decide verb result lost in envelope');
        }
        if (preserved.workerId !== 'worker-sim-pane-1' || preserved.contract.substrate !== 'pod') {
          errors.push('shared-hand contract metadata lost');
        }

        if (errors.length > 0) {
          const msg = errors.join('; ');
          return { ok: false, diff: msg, reason: msg };
        }
        return { ok: true, diff: null, reason: 'fleet hand graph run preserves collected verb outputs under shared-hand contract' };
      } finally {
        rmSync(workdir, { recursive: true, force: true });
      }
    },
  },
];
