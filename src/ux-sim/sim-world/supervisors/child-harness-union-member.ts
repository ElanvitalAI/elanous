import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { parse } from 'yaml';
import { captainCodeStart } from '../../../kit/elan-organ/captain-code.js';
import type { LiveElanRequest, LiveOrganDeps } from '../../../kit/elan-organ/live.js';
import { createSubagentFleetDriver } from '../../../worker/fleet-subagent.js';
import { loadWorkerFleetPolicy } from '../../../worker/fleet.js';
import type { UnionMemberProgress } from '../../../worker/union-member.js';
import type { SimWorldScenario } from '../types.js';

const modes = ['PROOF', 'HOST-LOSS', 'CANCEL-LATE-RECEIPT', 'INVALID-LADDER'] as const;
export const simWorldScenarios: readonly SimWorldScenario[] = modes.map(mode => ({
  id: `GOAL-CHILD-HARNESS-UNION-MEMBER-${mode}`, title: `Captain child member: ${mode}`,
  async run(ctx) {
    const world = parse(readFileSync(join(import.meta.dir, 'capsule-spot-union.facts.yaml'), 'utf8')) as {
      hosts: string[]; captain: string; brain: string; base: string; branch: string;
    };
    const events: UnionMemberProgress[] = [];
    const receipts = new Map<string, string>();
    const pending: (() => void)[] = [];
    const signals: AbortSignal[] = [];
    const activity: (() => void)[] = [];
    let subagents = 0, dispatches = 0, fenced = false;
    let finishScout!: () => void;
    // The local member uses the shipped subagent driver; only the model completion is synthetic.
    const sub = createSubagentFleetDriver({ spawn() { subagents++; return { id: 'scout', done: new Promise(resolve => { finishScout = () => resolve({ ok: true, text: 'scouted' }); }) }; },
      steer: () => '', abort: () => true });
    const policy = loadWorkerFleetPolicy().drivers.subagent!;
    const local: LiveOrganDeps['start'] = async req => {
      let completed!: () => void;
      const completion = new Promise<void>(resolve => { completed = resolve; });
      const result = await sub.spawn({ goal: req.goal, owner: req.organ }, policy, e => { if (e.kind === 'result') completed(); });
      return { elan: result.ref, host: world.hosts[0], done: (async () => {
        await completion;
        const end = await sub.collect!(result.ref, policy, 'done');
        assert.equal(end.result?.ok, true);
        return { verdict: 'done', reason: end.result!.summary, artifacts: [], bodyKind: 'subagent' };
      })() };
    };
    const start = captainCodeStart(local, {
      code: t => t === 'code', source: () => ({ branch: world.branch, base: world.base }), localHost: world.captain,
      room: () => ({ slots: Object.fromEntries(world.hosts.slice(0, 2).map(h => [h, 1])), skipped: [] }),
      sleep: async () => { fenced = true; },
      git: args => args[0] === 'ls-remote' ? `${receipts.get(args.at(-1)!)}\t${args.at(-1)}`
        : args[0] === 'rev-list' ? '1' : args[0] === 'diff' ? 'slice.ts\0' : '',
      remote: { leaseMs: 1, ready: async () => true, async run(host, goal, signal, renew, progress) {
        const index = dispatches++;
        signals.push(signal!); activity.push(progress!);
        assert.deepEqual(goal.member, { captain: 'captain', lease: `lease-${index}`, unit: `slice-${index}`, verb: 'make', ladderLevel: 3 });
        assert.equal(goal.verb, 'make'); assert.equal(goal.base, world.base);
        assert.equal(renew?.(), true); progress?.();
        await new Promise<void>(resolve => pending.push(resolve));
        if (mode === 'HOST-LOSS' && index === 0) return { state: 'lost', detail: 'synthetic preemption' };
        const head = String(index + 1).repeat(40);
        receipts.set(`refs/heads/${goal.branch}`, head);
        return { state: 'finished', envelope: { id: goal.id ?? String(index), goal: goal.goal, lane: '', workerId: String(index + 1), left: [],
          state: 'done', summary: 'patch tested', pid: index + 1,
          answeredBy: [{ provider: 'child-harness', model: world.brain }],
          selectedBrain: { name: world.brain, model: world.brain, provider: 'child-harness', billing: 'subscription' },
          code: { kind: 'CODE', branch: goal.branch!, base: world.base, head, files: ['slice.ts'],
            tests: { head, command: 'bun test slice.test.ts', exitCode: 0, receipt: 'PASS' } } } };
      } },
    });
    const request = (i: number): LiveElanRequest => ({ organ: 'captain', lease: `lease-${i}`, role: 'make', template: 'code',
      lane: `lease-${i}`, goal: 'Implement this slice', onProgress: e => events.push(e),
      brain: { model: world.brain, declared: world.brain, grade: null, family: world.brain, route: world.brain, channel: 'native', skipped: [] },
      units: [{ id: `slice-${i}`, goal: 'Implement this slice', verb: 'make', ladderLevel: 3 }] });
    if (mode === 'INVALID-LADDER') {
      const req = request(0);
      const result = await start({ ...req, units: [{ ...req.units[0]!, ladderLevel: -1 }] });
      assert.ok('refused' in result && result.permanent); assert.equal(dispatches, 0);
      ctx.recorder.event('union.member.refused', { mode }); return { ok: true };
    }
    const scout = await start({ ...request(9), template: 'scout' });
    assert.ok('done' in scout);
    const first = await start(request(0)), second = await start(request(1));
    assert.ok('done' in first && 'done' in second);
    assert.equal(new Set([scout.host, first.host, second.host]).size, 2);
    finishScout(); assert.equal((await scout.done).bodyKind, 'subagent');
    const result = first.done.then(value => ({ value }), error => ({ error: String(error) }));
    if (mode === 'CANCEL-LATE-RECEIPT') {
      first.stop!('captain timeout'); assert.equal(signals[0]!.aborted, true);
      const before = events.length; activity[0]!(); assert.equal(events.length, before);
    }
    pending.splice(0).forEach(resolve => resolve());
    const end = await result;
    if (mode === 'PROOF') {
      assert.ok('value' in end);
      assert.deepEqual(end.value.member, { captain: 'captain', lease: 'lease-0', unit: 'slice-0', verb: 'make', ladderLevel: 3 });
      assert.equal(end.value.code?.head, '1111111111111111111111111111111111111111');
      assert.equal(end.value.code?.tests.receipt, 'PASS');
    } else { assert.ok('error' in end); assert.match(end.error, mode === 'HOST-LOSS' ? /pod-vanished/ : /cancelled/); }
    const secondEnd = await second.done;
    assert.deepEqual(secondEnd.member, { captain: 'captain', lease: 'lease-1', unit: 'slice-1', verb: 'make', ladderLevel: 3 });
    assert.equal(secondEnd.code?.head, '2222222222222222222222222222222222222222');
    assert.equal(secondEnd.code?.tests.receipt, 'PASS');
    assert.equal(fenced, mode === 'HOST-LOSS');
    assert.equal(subagents, 1); assert.equal(dispatches, 2);
    for (const lease of ['lease-0', 'lease-1']) {
      const phases = events.filter(e => e.member.lease === lease).map(e => e.phase);
      assert.deepEqual(phases.slice(0, 3), ['started', 'lease-renewed', 'output']);
      assert.equal(phases.includes('done'), lease === 'lease-1' || mode === 'PROOF');
    }
    const before = events.length; activity.forEach(call => call()); assert.equal(events.length, before);
    ctx.recorder.event('union.member.receipts', { mode, dispatches, subagents, fenced, events });
    return { ok: true };
  },
}));
