import { deepStrictEqual, equal, ok } from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { defaultSeams } from '../../../self-implement/seams.js';
import { seams } from '../../../self-implement/test-seams.js';
import { runSelfImplement } from '../../../self-implement/orchestrator.js';
import { readGraphRunFailure } from '../../../worker/child-harness-graph.js';
import { effectiveInstanceRoot } from '../../../instance/resolve.js';
import { childHarnessIncompleteSummary, withImplementAbort } from '../../../worker/fleet-child-harness.js';
import { classifyEnvelope, parseBatchOut, fleetYield } from '../../../kit/fleet-conductor/index.js';
import { loadFleetConductorPolicy, nodeHarvest, type ConductorPorts } from '../../../kit/fleet-conductor/graph-nodes.js';
import type { SimWorldScenario } from '../types.js';

const base = 'GOAL-CHILD-HARNESS-ABORT-REASON-FIX-PROOF';
// Synthetic provider events use the production log vocabulary; no provider/host is contacted.
const provider = '[llm.provider] selected {"source":"real","provider":"fixture-provider"}\n'
  + '[llm.stream] consume-start {"provider":"fixture-provider"}\n';
const mention = 'Inspected --fake-llm help; no fake provider was used.';
// Source: buildImplementReport's 2000-code-unit summary tail; exercise loss beyond that boundary.
const oversized = 'transcript output\n'.repeat(200);
const cases = [
  { id: base, transcript: provider + mention, reason: 'no-diff', stage: 'implement/no-diff' },
  { id: base + '-TIMEOUT', transcript: provider + mention + '\nprovider deadline exceeded', timedOut: true, reason: 'wallclock', stage: 'verify/wall-timeout' },
  { id: base + '-OVERSIZED', transcript: provider + 'focused tests failed\n' + oversized + mention, reason: 'no-diff', stage: 'implement/no-diff' },
];
export const simWorldScenarios: readonly SimWorldScenario[] = cases.map(scene => ({
  id: scene.id, title: `Real provider without a PR: ${scene.reason}`,
  async run(ctx) {
    try {
      // These process-lifecycle cases are outside this abort-classification scene:
      // proc-lifecycle/setsid: n/a - stated
      // proc-lifecycle/double-fork: n/a - stated
      // proc-lifecycle/sync-busy: n/a - stated
      // proc-lifecycle/reaper: n/a - stated
      // proc-lifecycle/windows: n/a - stated
      // proc-lifecycle/inherited-fd: n/a - stated
      ctx.recorder.event('child.abort.scope', { processLifecycle: {
        setsid: 'n/a - stated', 'double-fork': 'n/a - stated', 'sync-busy': 'n/a - stated',
        reaper: 'n/a - stated', windows: 'n/a - stated', 'inherited-fd': 'n/a - stated',
      } });
      const cwd = join(ctx.universeRoot, 'checkout');
      mkdirSync(cwd, { recursive: true });
      const git = (...args: string[]) => execFileSync('git', args, { cwd, env: process.env });
      git('init', '-q', '-b', 'main');
      git('-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.invalid', 'commit', '-qm', 'fixture', '--allow-empty');
      const { implement } = defaultSeams({ ptyAvailable: () => true,
        runHeadlessGoalLoopPty: async () => ({ ok: true, reachedCompletion: false, transcript: scene.transcript,
          toolCalls: 1, timedOut: scene.timedOut === true, exitReason: 'child-exit', exitCode: 0, ptyId: scene.id }),
        spawnSync: () => { throw Error('Unexpected fallback'); },
      });
      const result = await runSelfImplement({ feature: 'Repair the fixture', memory: false,
        seams: seams({ implement: input => implement({ ...input, cwd }) }),
      });
      equal(result.implementAbortReason, scene.reason);
      const detail = readGraphRunFailure(effectiveInstanceRoot(), 'si-pipeline', result.graphRunId!, { implement: 'agent' });
      ok(detail?.includes(`implement-abort=${scene.reason}`));
      const end = withImplementAbort({ state: 'blocked', reason: 'failed', turns: 1, sessionId: null, reply: '' }, detail, scene.id);
      const summary = childHarnessIncompleteSummary(end);
      const policy = loadFleetConductorPolicy();
      equal(classifyEnvelope(summary, policy).cls, scene.reason);
      const parsed = parseBatchOut(JSON.stringify({ envelopes: [{ id: scene.id, state: 'failed', summary,
        measurement: { driver: 'child-harness' } }] }))!;
      equal(parsed.envelopes[0]!.reason, scene.stage);
      const now = new Date('2026-12-22T00:00:00Z');
      const dir = join(ctx.universeRoot, 'fleet-conductor');
      mkdirSync(dir, { recursive: true });
      const host = 'fixture-host';
      writeFileSync(join(dir, 'ledger.json'), JSON.stringify({
        goals: { [scene.id]: { id: scene.id, status: 'placed', batch: 'batch', attempts: 1, triedHosts: [] } },
        batches: { batch: { id: 'batch', host, goals: [scene.id], at: now.toISOString(), state: 'placed' } }, pregates: {},
      }));
      const ports = { hosts: () => [host], readBatch: () => JSON.stringify({ envelopes: [{ id: scene.id, state: 'failed', summary,
        measurement: { driver: 'child-harness' } }] }) } as unknown as ConductorPorts;
      nodeHarvest({ dir, now, runId: scene.id, policy, ports });
      const events = readFileSync(join(dir, 'events.jsonl'), 'utf8').trim().split('\n').map(line => JSON.parse(line));
      const kpi = fleetYield({ events, batches: {}, goals: {}, pregates: [] }, policy, now).kpi;
      deepStrictEqual(kpi.abort_reasons_by_body, { 'child-harness': { [scene.reason]: 1 } });
      ctx.recorder.event('child.abort', { reason: scene.reason, stage: scene.stage, kpi });
      return { ok: true };
    } catch (error) { return { ok: false, reason: 'Abort evidence did not survive the capsule', diff: String(error) }; }
  },
}));
