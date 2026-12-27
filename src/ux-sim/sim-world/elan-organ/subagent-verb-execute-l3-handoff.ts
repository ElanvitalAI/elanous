// SUBAGENT-VERB-EXECUTE-L3-HANDOFF — the execute goal enters the shipped union-member door.
// Only the goal event is synthetic; the fleet placement, handoff validation, receipt and repair path are product code.
import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { unionMemberStart } from '../../../kit/elan-organ/union-members.js';
import type { LiveElanRequest } from '../../../kit/elan-organ/live.js';
import type { ExecuteHandoffInput } from '../../../kit/elan-organ/execute-handoff.js';
import { loadHeteroBodyContract, verifyHandoffManifest, writeHandoffManifest } from '../../../kit/hetero-body/contract.js';
import type { BodyFact } from '../../../worker/fleet-pool.js';
import type { SimWorldScenario } from '../types.js';

const SCENE = 'SUBAGENT-VERB-EXECUTE-L3-HANDOFF';
const L3_BODY = 'child-harness';
const REPAIR_REASON = 'Synthetic action postcondition';
const EXECUTE_GOAL = 'Synthetic execute goal';

type Mode = 'happy' | 'unavailable' | 'repair';

/** Publish fake body files through the real handoff@1 publisher, never by writing the checked answer directly. */
function publish(root: string, contract: ReturnType<typeof loadHeteroBodyContract>, node: string, body: string, text: string) {
  const source = join(root, node);
  mkdirSync(source, { recursive: true });
  writeFileSync(join(source, 'receipt.txt'), text);
  writeFileSync(join(source, 'receipt.artifact.json'), JSON.stringify({
    apiVersion: 'elanous/elan-artifact@1', id: `${node}.receipt`, kind: 'doc', title: 'Synthetic execution receipt',
    path: 'receipt.txt', producedBy: { elan: 'fixture', template: 'fixture', role: body }, version: 1, facts: {},
  }));
  const result = writeHandoffManifest(contract, { node, body, sourceDir: source, artifactsDir: root, files: ['receipt.txt'] });
  assert.ok(result.ok, JSON.stringify(result));
  return { artifactsDir: root, manifestPath: result.manifestPath, manifestSha256: result.manifestSha256 };
}

async function exercise(ctxRoot: string, mode: Mode) {
  const contract = loadHeteroBodyContract();
  const plan = publish(ctxRoot, contract, 'plan', 'subagent', 'Apply the synthetic action; inspect before repair.');
  const rows: Record<string, unknown>[] = [];
  const opened: { kind: string; request: LiveElanRequest }[] = [];
  const bodies: BodyFact[] = [{
    id: 'fixture-l3', host: 'fixture-host', kind: L3_BODY, universe: 'test', online: mode !== 'unavailable',
    ramFreeMb: 60000, ramTotalMb: 64000, cpus: 16,
  }];
  let clock = 1000;
  let releaseWait!: () => void;
  const waitSeen = new Promise<void>(resolve => { releaseWait = resolve; });
  const start = unionMemberStart({
    world: { bodies: () => bodies, account: () => ({ concurrency: null, factor: 1 }), now: () => clock, store: key => key },
    // The real execute adapter promotes even a planner's light request to the L3 body set.
    admit: req => {
      assert.equal(req.goal, EXECUTE_GOAL);
      assert.equal(req.units[0]?.verb, 'execute');
      assert.equal('shadow' in req, false);
      return { universe: 'test', payer: null, shape: 'light', bodies: ['in-process', L3_BODY] };
    },
    execute: {
      plan: async req => {
        assert.equal(req.goal, EXECUTE_GOAL);
        return plan;
      },
      async verify(snapshot) {
        // This is the L1 verifier port. It receives an immutable file list and a capability-limited reader.
        assert.equal(snapshot.level, 'L1');
        assert.deepEqual(Object.keys(snapshot).sort(), ['files', 'level', 'read']);
        assert.equal(snapshot.read('../outside'), undefined);
        return { ok: snapshot.read('receipt.txt') === 'applied', reason: REPAIR_REASON };
      },
    },
    async open(req, body) {
      opened.push({ kind: body.kind, request: req });
      assert.equal(body.kind, L3_BODY);
      const handoff = (req as LiveElanRequest & { executeHandoff?: ExecuteHandoffInput }).executeHandoff;
      assert.ok(handoff);
      const checkedPlan = verifyHandoffManifest(contract, handoff.plan.artifactsDir, handoff.plan.manifestPath, handoff.plan.manifestSha256);
      assert.ok(checkedPlan.ok && checkedPlan.outcome === 'ready');
      assert.equal(checkedPlan.manifest.apiVersion, 'elanous/handoff@1');
      assert.equal(handoff.attempt, opened.length - 1);
      if (handoff.attempt === 1) {
        assert.equal(handoff.repair, REPAIR_REASON);
        assert.ok(handoff.prior);
      }
      const failedFirst = mode === 'repair' && handoff.attempt === 0;
      const result = publish(ctxRoot, contract, `result-${handoff.attempt}`, L3_BODY, failedFirst ? 'not-applied' : 'applied');
      return { elan: `fixture-${opened.length}`, done: Promise.resolve({
        verdict: 'done', reason: 'L3 receipt', artifacts: [], handoff: result,
      }) };
    },
    record(row) {
      rows.push(row);
      if (row.kind === 'union.member.wait') releaseWait();
    },
  });
  const request = {
    organ: 'fixture-organ', lease: 'execute', role: 'execute', template: 'fixture',
    units: [{ id: 'action', verb: 'execute', goal: 'Synthetic action' }], goal: EXECUTE_GOAL, lane: null,
    brain: { route: 'fixture', family: 'fixture', channel: 'fixture', model: 'fixture', why: 'synthetic event only', skipped: [] },
  } as unknown as LiveElanRequest;

  const opening = start(request);
  if (mode === 'unavailable') {
    await waitSeen;
    assert.equal(opened.length, 0);
    const wait = rows.find(row => row.kind === 'union.member.wait');
    assert.equal(typeof wait?.reason, 'string');
    assert.ok(String(wait?.reason).length > 0);
    assert.equal(rows.some(row => row.kind === 'execute.handoff'), false);
    // No L2 fallback: this admission has no accepted L2 body, and no body was opened.
    assert.equal(opened.some(entry => entry.kind === 'in-process'), false);
    clock = Number.MAX_SAFE_INTEGER;
    const refused = await opening;
    assert.ok('refused' in refused);
    assert.equal(opened.length, 0);
    return { rows, opened };
  }

  const handle = await opening;
  assert.ok(!('refused' in handle));
  const end = await handle.done;
  assert.equal(end.verdict, 'done');
  const attempts = mode === 'repair' ? 2 : 1;
  assert.equal(opened.length, attempts);
  assert.equal(opened.every(entry => entry.kind === L3_BODY), true);
  assert.equal(rows.filter(row => row.kind === 'execute.handoff').length, attempts);
  assert.equal(rows.filter(row => row.kind === 'execute.receipt').length, attempts);
  assert.equal(rows.filter(row => row.kind === 'execute.verify' && row.level === 'L1').length, attempts);
  assert.equal(rows.filter(row => row.kind === 'execute.repair').length, mode === 'repair' ? 1 : 0);
  assert.equal(rows.some(row => row.kind === 'execute.verify' && row.ok === true), true);
  const firstHandoff = (opened[0]?.request as LiveElanRequest & { executeHandoff?: ExecuteHandoffInput }).executeHandoff;
  assert.equal(firstHandoff?.plan.manifestPath.includes(ctxRoot), true);
  return { rows, opened };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: SCENE,
  title: 'Execute goals hand off to an L3 child harness and verify at L1',
  async run(ctx) {
    const observations: Record<string, unknown> = {};
    try {
      // Three independent cases make each promised row literal and visible in the scene evidence.
      const happy = await exercise(join(ctx.universeRoot, 'happy'), 'happy');
      observations.happy = { opened: happy.opened.map(entry => entry.kind), rows: happy.rows.map(row => row.kind) };
      const unavailable = await exercise(join(ctx.universeRoot, 'unavailable'), 'unavailable');
      observations.unavailable = { opened: unavailable.opened.map(entry => entry.kind), rows: unavailable.rows.map(row => row.kind) };
      const repair = await exercise(join(ctx.universeRoot, 'repair'), 'repair');
      observations.repair = { opened: repair.opened.map(entry => entry.kind), rows: repair.rows.map(row => row.kind) };
      ctx.recorder.event('execute-l3-handoff.checked', {
        syntheticEvent: true, shadowMode: false, l3Body: L3_BODY, handoffApi: 'elanous/handoff@1', verifyLevel: 'L1', observations,
      });
      return { ok: true };
    } catch (error) {
      const diff = error instanceof assert.AssertionError ? error.message : String(error);
      ctx.recorder.event('execute-l3-handoff.failed', { observations, diff });
      return { ok: false, diff };
    }
  },
}];
