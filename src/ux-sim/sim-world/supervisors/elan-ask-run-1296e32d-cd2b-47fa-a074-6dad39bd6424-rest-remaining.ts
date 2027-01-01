import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { parse } from 'yaml';
import { captainCodeStart } from '../../../kit/elan-organ/captain-code.js';
import type { LiveElanRequest, LiveOrganDeps } from '../../../kit/elan-organ/live.js';
import { createSubagentFleetDriver } from '../../../worker/fleet-subagent.js';
import { loadWorkerFleetPolicy } from '../../../worker/fleet.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'ELAN-ASK-RUN-1296E32D-CD2B-47FA-A074-6DAD39BD6424-REST-REMAINING',
  title: 'Carry child harness union member slices and receipts',
  async run(ctx) {
    const world = parse(readFileSync(join(import.meta.dir, 'capsule-spot-union.facts.yaml'), 'utf8')) as {
      hosts: string[]; captain: string; brain: string; base: string; branch: string;
    };
    const events: unknown[] = [];
    const receipts = new Map<string, string>();
    const pending: (() => void)[] = [];
    let dispatches = 0;
    const sub = createSubagentFleetDriver({
      spawn() { return { id: 'scout', done: Promise.resolve({ ok: true, text: 'scouted' }) }; },
      steer: () => '', abort: () => true,
    });
    const policy = loadWorkerFleetPolicy().drivers.subagent!;
    const local: LiveOrganDeps['start'] = async req => {
      const result = await sub.spawn({ goal: req.goal, owner: req.organ }, policy, () => {});
      const end = await sub.collect!(result.ref, policy, 'done');
      assert.equal(end.result?.ok, true);
      return { elan: result.ref, host: world.hosts[0], done: Promise.resolve({ verdict: 'done', reason: end.result!.summary, artifacts: [], bodyKind: 'subagent' }) };
    };
    const start = captainCodeStart(local, {
      code: text => text === 'code', source: () => ({ branch: world.branch, base: world.base }), localHost: world.captain,
      room: () => ({ slots: Object.fromEntries(world.hosts.slice(0, 2).map(host => [host, 1])), skipped: [] }),
      sleep: async () => {},
      git: args => args[0] === 'ls-remote' ? `${receipts.get(args.at(-1)!)}\t${args.at(-1)}`
        : args[0] === 'rev-list' ? '1' : args[0] === 'diff' ? 'slice.ts\0' : '',
      remote: {
        leaseMs: 1,
        ready: async () => true,
        async run(_host, goal, signal, renew, progress) {
          assert.equal(signal?.aborted, false);
          const index = dispatches++;
          const member = { captain: 'captain', lease: `lease-${index}`, unit: `slice-${index}`, verb: 'make', ladderLevel: 3 };
          assert.deepEqual(goal.member, member);
          assert.equal(goal.verb, 'make');
          assert.equal(goal.base, world.base);
          assert.equal(renew?.(), true);
          progress?.();
          events.push({ member, phase: 'output' });
          await new Promise<void>(resolve => pending.push(resolve));
          const head = String(index + 1).repeat(40);
          receipts.set(`refs/heads/${goal.branch}`, head);
          return {
            state: 'finished',
            envelope: {
              id: goal.id ?? String(index), goal: goal.goal, lane: '', workerId: String(index + 1), left: [], state: 'done',
              summary: 'patch tested', pid: index + 1,
              answeredBy: [{ provider: 'child-harness', model: world.brain }],
              selectedBrain: { name: world.brain, model: world.brain, provider: 'child-harness', billing: 'subscription' },
              code: { kind: 'CODE', branch: goal.branch!, base: world.base, head, files: ['slice.ts'],
                tests: { head, command: 'bun test slice.test.ts', exitCode: 0, receipt: 'PASS' } },
            },
          };
        },
      },
    });
    const request = (index: number): LiveElanRequest => ({
      organ: 'captain', lease: `lease-${index}`, role: 'make', template: 'code', lane: `lease-${index}`,
      goal: 'Implement this slice', onProgress: event => events.push(event),
      brain: { model: world.brain, declared: world.brain, grade: null, family: world.brain, route: world.brain, channel: 'native', skipped: [] },
      units: [{ id: `slice-${index}`, goal: 'Implement this slice', verb: 'make', ladderLevel: 3 }],
    });
    const first = await start(request(0));
    const second = await start(request(1));
    assert.ok('done' in first && 'done' in second);
    pending.splice(0).forEach(resolve => resolve());
    const firstEnd = await first.done;
    const secondEnd = await second.done;

    assert.equal(firstEnd.member?.lease, 'lease-0');
    assert.equal(firstEnd.member?.unit, 'slice-0');
    assert.equal(firstEnd.code?.head, '1'.repeat(40));
    assert.equal(firstEnd.code?.tests.receipt, 'PASS');
    assert.equal(secondEnd.member?.lease, 'lease-1');
    assert.equal(secondEnd.member?.unit, 'slice-1');
    assert.equal(secondEnd.code?.head, '2'.repeat(40));
    assert.equal(secondEnd.code?.tests.receipt, 'PASS');
    assert.notEqual(firstEnd.code?.head, secondEnd.code?.head);
    assert.equal(dispatches, 2);
    ctx.recorder.event('child-harness.union-member.receipts', {
      c1: 'member slices carry their associated receipts',
      e1: 'slice-0 and slice-1 remain paired with distinct heads',
      dispatches, events,
    });
    return { ok: true };
  },
}];
