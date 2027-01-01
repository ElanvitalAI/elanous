// CORE-FINDINGS-LAND-GRAPH-2: exercise shipped deploy and review-waiver paths with isolated fake outside devices.
import { strict as assert } from 'node:assert';
import { prlctlTransport, withSnapshot, type PrlRun } from '../../../land-graph/win-scenario-prlctl-transport.js';
import { deploySettings } from '../../../land-graph/win-scenario-runner.js';
import { fakePrl } from './win-scenario-prlctl-transport.js';
import { runTriageTick } from '../supervisors/review-fail-auto-classify.js';
import { coreLabelCase } from '../supervisors/GOAL-REVIEW-TRIAGE-CORE-LABEL-NOT-LOWERED-PROOF.js';
import { exerciseDeployRetry } from './prl-transport-deploy-retry.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'CORE-FINDINGS-LAND-GRAPH-2',
  title: 'RetCode fails closed and a current core label remains blocking',
  async run(ctx) {
    const fake = fakePrl();
    let mkdirCalls = 0;
    const sleeps: number[] = [];
    const run: PrlRun = (args, ms) => {
      if (args[0] === 'exec' && (args.at(-1) ?? '').includes('New-Item -ItemType Directory')) {
        mkdirCalls++;
        if (mkdirCalls === 1) return { status: 1, stdout: '', stderr: 'PrlJob_GetRetCode: Invalid argument' };
      }
      return fake.run(args, ms);
    };
    const target = { host: 'local', vm: 'vm', snapshot: 'base' };
    const transport = prlctlTransport({ run, vm: 'vm', dir: ctx.universeRoot, timeoutMs: 1000, python: 'py', config: () => ({}), retry: { tries: 3, baseMs: 1, maxMs: 1 }, sleep: ms => sleeps.push(ms) });
    const deploy = await withSnapshot(target, run, () => transport.deploy([{ id: 'install' }] as never, deploySettings('a'.repeat(40))));
    ctx.recorder.event('c1.deploy', { error: deploy.error ?? null, mkdirCalls, sleeps, restore: deploy.restore.ok, files: fake.files.size });
    assert.equal(deploy.error, 'guest mkdir', 'C1: RetCode fails deployment');
    assert.equal(mkdirCalls, 1, 'C1: RetCode is not retried');
    assert.deepEqual(sleeps, [], 'C1: no backoff');
    assert.equal(deploy.restore.ok, true, 'C1: snapshot restored');
    assert.equal(fake.files.size, 0, 'C1: no deployment after failure');

    const claim = '실패 원인이 로그에서 사라진다.';
    const labelled = `앞 지적(직전 head must #1): [core scene=land/example] ${claim}`;
    const tick = await runTriageTick([{ pr: 98001, expect: 'repair', findings: [labelled] }], {
      root: ctx.universeRoot,
      r1Overlap: 0.2,
      r1Eval: { 98001: { core: [], edges: [{ text: claim, cls: 'edge', disposition: 'reject' }] } },
    });
    const finding = tick.triaged.get(98001)?.[0];
    const gate = tick.admissionAfter.get(98001);
    ctx.recorder.event('c2.waiver', { verdict: tick.verdict.get(98001), cls: finding?.cls, rule: finding?.rule, waived: tick.waived, gate });
    assert.equal(tick.verdict.get(98001), 'repair', 'C2: current core label blocks despite r1 edge');
    assert.equal(finding?.cls, 'core', 'C2: classified core');
    assert.equal(finding?.rule, 'reviewer-core-label', 'C2: current label decides');
    assert.equal(tick.waived.length, 0, 'C2: no waiver');
    assert.equal(gate?.admit, false, 'C2: gate refuses landing');
    // E1: run both established contracts, including their fail-closed and waiver guards.
    assert.deepEqual(await exerciseDeployRetry(ctx.universeRoot), {
      share: 'pass', fallback: 'pass', exhausted: 'thrown', other: 'thrown',
      exec: 'not-retried', ready: 'settled', home: 'refused',
    }, 'E1: existing deploy contract remains pinned');
    const { observed } = await coreLabelCase();
    assert.deepEqual(observed, {
      verdict: 'repair', rule: 'reviewer-core-label',
      waived: [99014], waiverBy: ['DELEGATION:CROWN-1205-1143-OVER-STRICT'], gate: 'review-fail', edgeOnlyGate: 'admit:waiver',
      unlabelled: 'edge#14.0', carriedUnjudged: 'repair', carriedRejected: 'repair', carriedRejectedUnlabelled: 'delegate',
      keepCarried: 'repair', keepBare: 'proof-request', midLabel: 'core',
      // #63838 (12-30) added the contract-edge case to coreLabelCase: an edge line of the contract that the reviewer labelled core is repaired.
      contractEdge: 'contract-edge-line', contractEdgeLabelled: 'reviewer-core-label', contractEdgeVerdict: 'repair',
      inherited: ['carry-inherited-core'],
    }, 'E1: existing triage and waiver contract remains pinned');
    return { ok: true };
  },
}];
