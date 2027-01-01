import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
const machineId = (host: string) => createHash('md5').update(host).digest('hex');
import { bodies, parity, verifyBody } from '../../../../scripts/body-parity.js';
import { createBodyHandler, graphSubagentDoor, type BodyDoor } from '../../../graph-runner/body-handler.js';
import { GrokProvider } from '../../../llm.js';
import type { SimWorldScenario } from '../types.js';
import { bodyFallback } from './body-parity.js';
import { env, flushPool, LOCAL, poolWorld, WORKERS } from './fleet-pool.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-HETERO-M2-BODY-PARITY-LIVE-PROOF',
  title: 'Verify requires six distinct ledger bodies and two remote hosts including the child harness',
  engines: ['graph'],
  async run(ctx) {
    assert.deepEqual([...bodies].sort(), ['agy', 'child-harness', 'claude-acp', 'codex', 'grok', 'subagent']);
    const fallback = await bodyFallback();
    assert.ok(fallback.ok, fallback.reason);
    const world = poolWorld({ bodies: WORKERS.slice(0, 2), random: ctx.random });
    world.pool.launch(env(1, { artifact: true }));
    const lost = world.pending[0]!.body;
    assert.equal(world.vanish(() => true), 1);
    world.advance(world.policy.leaseTtlS - 1);
    world.pool.tick();
    assert.equal(world.pool.snapshot().redispatched, 0);
    world.advance(2);
    world.pool.tick();
    await flushPool();
    const replacement = world.pending[0]!.body;
    assert.notEqual(replacement.host, lost.host);
    await world.drain();
    const { reclaimed, redispatched } = world.pool.snapshot();
    assert.deepEqual([reclaimed, redispatched, world.notes.length], [1, 1, 1]);

    const calls: string[] = [];
    const door: BodyDoor = async req => {
      assert.ok(req.handoffRef);
      assert.equal(req.focusedTest, 'parity.test.ts');
      assert.match(req.goal, /bun test \.\/parity\.test\.ts/);
      calls.push(req.body);
      return { ended: 'ok', text: 'PASS' };
    };
    const subagent = graphSubagentDoor(async (args, opts) => {
      assert.equal(args.isolation, 'cwd');
      assert.ok(opts.cwd && String(args.prompt).includes('Work in this folder: ' + opts.cwd));
      await assert.rejects(opts.dispatchTool!('Bash', { command: 'bun test' }), /Only the focused test/);
      assert.equal(await opts.dispatchTool!('Bash', { command: 'bun test ./parity.test.ts' }), 'PASS');
      calls.push('subagent');
      return { output: 'PASS' };
    }, GrokProvider, {}, () => 0);
    const handler = createBodyHandler({ installed: () => true,
      doors: { mission: door, acp: door, subagent, 'fleet-child-harness': door } });
    const root = ctx.universeRoot;
    const ids: string[] = [];
    const check = (runs: string[]) => parity(root, runs, { coordinator: LOCAL.host, machineId: machineId(LOCAL.host) });
    for (const body of bodies) {
      const host = body === 'child-harness' ? replacement.host : body === 'grok' ? WORKERS[2]!.host : LOCAL.host;
      const run = await verifyBody(root, body, { handler, host, machineId: machineId(host) });
      assert.equal(run.status, 'done');
      ids.push(run.runId);
    }
    assert.deepEqual(calls, bodies);
    const report = check(ids);
    assert.ok(report.ok);
    assert.equal(parity(root, ids).rows.length, 0, 'simulation cannot count as live');
    const liveReport = parity(root, ids);
    assert.equal(liveReport.ok, false, 'expected synthetic runs to fail live parity');
    assert.deepEqual([...liveReport.missing].sort(), [...bodies].sort(),
      'expected every body to remain missing from the live ledger report');
    assert.deepEqual(liveReport.hosts, [], 'expected no live remote hosts from synthetic runs');
    for (const id of ids) {
      assert.equal(parity(root, [id]).rows.length, 0,
        `expected synthetic run ${id} to contribute no live ledger row`);
    }
    for (const id of ids) {
      const five = ids.filter(other => other !== id);
      assert.equal(check([...five, five[0]!]).ok, false);
    }
    const unverified = createBodyHandler({ installed: () => true, doors: {
      subagent: graphSubagentDoor(async () => ({ output: 'PASS' }), GrokProvider, {}, () => 0),
    } });
    const skipped = await verifyBody(root, 'subagent', { handler: unverified, host: LOCAL.host });
    assert.equal(skipped.status, 'failed');
    assert.equal(check([skipped.runId]).rows.length, 0);
    const localChild = await verifyBody(root, 'child-harness', { handler, host: LOCAL.host, machineId: machineId(LOCAL.host) });
    const singleHost = await verifyBody(root, 'grok', { handler, host: replacement.host, machineId: machineId(replacement.host) });
    const without = (name: string) => report.rows.filter(r => r.body !== name).map(r => r.runId);
    assert.equal(check([...without('grok'), singleHost.runId]).ok, false);
    assert.equal(check([...without('child-harness'), localChild.runId, singleHost.runId]).ok, false);
    ctx.recorder.event('body.verify.parity', { synthetic: true, reclaimed, redispatched, bodies: calls.slice(0, 6), hosts: report.hosts });
    return { ok: true };
  },
}];
