import assert from 'node:assert/strict';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { parse, stringify } from 'yaml';
import { createBodyHandler, type BodyDoor } from '../../../graph-runner/body-handler.js';
import { runGraph } from '../../../graph-runner/runner.js';
import { organAggregateHandler } from '../../../kit/elan-organ/aggregate.js';
import { simWorldScenarios as recovery } from '../elan-organ/union-scale-out.js';
import { simWorldScenarios as fanout } from '../supervisors/GOAL-M5-FANOUT-PARTIAL-AUTOPSY-PROOF.js';
import type { SimWorldScenario } from '../types.js';

// Main already implements these body doors. Only external devices are fake;
// graph execution, body routing, immutable handoffs, aggregation and receipts are real.
// Recovery subcases use the existing production captain/lease/autopsy/lesson paths.
export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'M5-MEMBER-HETERO-MIX',
  title: 'Codex, agy, ACP, harness-child and Grok finish one graph run',
  async run(ctx) {
    const root = join(ctx.universeRoot, 'mixed');
    const workdir = join(root, 'work');
    mkdirSync(workdir, { recursive: true });
    // Declarative test composition lives with the pack, as production graphs do.
    const { fixture: { graph } } = parse(readFileSync(join(import.meta.dir,
      '../../worlds/packs/enterprise/m5-member-hetero-mix.yaml'), 'utf8'));
    const graphPath = join(root, 'composition.yaml');
    writeFileSync(graphPath, stringify(graph));
    writeFileSync(join(root, 'recipes.yaml'), '{}\n');
    const calls: { body: string; door: string; runId: string; host: string }[] = [];
    const world = parse(readFileSync(join(import.meta.dir, '../elan-organ/union-scale-out.facts.yaml'), 'utf8'));
    const devices: Record<string, string> = {
      codex: world.hosts[0], agy: world.hosts[1], 'claude-acp': world.hosts[0],
      'child-harness': world.hosts[1], grok: world.hosts[1],
    };
    writeFileSync(join(root, 'devices.json'), JSON.stringify(devices));
    const hostDevices = new Map<string, { arrived: { body: string; door: string; runId: string }[]; handle: BodyDoor }>();
    for (const host of world.hosts as string[]) {
      const arrived: { body: string; door: string; runId: string }[] = [];
      hostDevices.set(host, {
        arrived,
        handle: async req => {
          arrived.push({ body: req.body, door: req.door, runId: req.runId });
          calls.push({ body: req.body, door: req.door, runId: req.runId, host });
          if (req.body === 'codex') {
            writeFileSync(join(req.workdir, 'result.ts'), 'export const value = 17;\n');
            return { ended: 'ok', text: 'Implementation written' };
          }
          assert.ok(req.handoffIn, 'Every consumer receives the producer handoff');
          assert.ok(readFileSync(req.handoffIn, 'utf8').includes('result.ts'));
          assert.equal(readFileSync(join(req.workdir, 'result.ts'), 'utf8'), 'export const value = 17;\n');
          if (req.body === 'child-harness') assert.equal(req.focusedTest, 'fixture.test.ts');
          if (req.body === 'grok') {
            assert.ok(req.goal.includes('"body":"claude-acp","verdict":"PASS"'));
            assert.ok(req.goal.includes('"body":"child-harness","verdict":"PASS"'));
          }
          return { ended: 'ok', text: 'PASS' };
        },
      });
    }
    const device: BodyDoor = async req => {
      const routing = JSON.parse(readFileSync(join(root, 'devices.json'), 'utf8')) as Record<string, string>;
      const targetHost = routing[req.body];
      const targetDevice = targetHost ? hostDevices.get(targetHost) : undefined;
      assert.ok(targetDevice, `Unexpected body ${req.body} or missing host ${targetHost}`);
      return targetDevice.handle(req);
    };
    const body = createBodyHandler({ installed: () => true,
      doors: { mission: device, acp: device, 'fleet-child-harness': device } });
    const ledger = join(root, 'receipt.jsonl');
    const result = await runGraph(graphPath, {
      input: { ask: 'Complete one synthetic union goal', context: {
        cell: 'M5-MEMBER-HETERO-MIX', workdir, focused_test: 'fixture.test.ts', receipt_ledger: ledger,
      } }, deps: { root, inProcessHandlers: { body, 'organ-aggregate': organAggregateHandler } }, quiet: true,
    });
    assert.equal(result.status, 'done');
    assert.deepEqual(result.path, ['make', 'agy-review', 'review', 'verify', 'supervise', 'aggregate', 'receipt', 'done']);
    assert.deepEqual(calls.map(c => [c.body, c.door]), [
      ['codex', 'mission'], ['agy', 'mission'], ['claude-acp', 'acp'],
      ['child-harness', 'fleet-child-harness'], ['grok', 'mission'],
    ]);
    assert.equal(new Set(calls.map(c => c.body)).size, 5);
    assert.equal(new Set(calls.map(c => c.host)).size, 2);
    const host0Arrived = hostDevices.get(world.hosts[0])!.arrived;
    const host1Arrived = hostDevices.get(world.hosts[1])!.arrived;
    assert.deepEqual(host0Arrived.map(c => c.body), ['codex', 'claude-acp']);
    assert.deepEqual(host1Arrived.map(c => c.body), ['agy', 'child-harness', 'grok']);
    assert.equal(host0Arrived.length + host1Arrived.length, 5);
    assert.deepEqual([...new Set(calls.map(c => c.runId))], [result.runId]);
    const rows = readFileSync(ledger, 'utf8').trim().split('\n').map(line => JSON.parse(line));
    assert.equal(rows.length, 1);
    assert.equal(rows[0].status, 'PASS');
    const receipt = rows[0].details;
    assert.equal(receipt.cell, 'M5-MEMBER-HETERO-MIX');
    assert.equal(receipt.runId, result.runId);
    assert.deepEqual([receipt.make.body, receipt.agy.body, receipt.review.body, receipt.verify.body, receipt.supervise.body],
      ['codex', 'agy', 'claude-acp', 'child-harness', 'grok']);
    for (const check of [receipt.agy, receipt.review, receipt.verify, receipt.supervise]) {
      assert.equal(check.verdict, 'PASS');
      assert.equal(check.handoff, receipt.make.handoff);
    }
    ctx.recorder.event('mixed-member.receipt', { calls, receipt, synthetic: true });

    // One registered scene, with isolated edge subcases; these are synthetic
    // recovery proofs, not a claim that the fake transports execute on live hosts.
    for (const id of ['M5-UNION-HOST-LOSS', 'M5-UNION-SPOT', 'M5-UNION-LESSON', 'GOAL-M5-FANOUT-PARTIAL-AUTOPSY-PROOF']) {
      const scenario = [...recovery, ...fanout].find(s => s.id === id)!;
      const universeRoot = join(ctx.universeRoot, id);
      mkdirSync(universeRoot, { recursive: true });
      const outcome = await scenario.run({ ...ctx, universeRoot });
      assert.equal(outcome.ok, true, JSON.stringify({ id, outcome }));
      ctx.recorder.event('mixed-member.edge', { id, ok: true });
    }
    return { ok: true };
  },
}];
