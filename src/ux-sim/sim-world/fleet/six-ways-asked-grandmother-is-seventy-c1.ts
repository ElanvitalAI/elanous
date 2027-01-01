import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { Command } from 'commander';
import { registerFleetUnion } from '../../../cli/fleet-union-cli.js';
import type { ComparePorts } from '../../../kit/union-spec/compare.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

// This checks handoffs to a fake brain, not the quality of a real itinerary.
export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'SIX-WAYS-ASKED-GRANDMOTHER-IS-SEVENTY-C1',
  title: 'Birthday trip sequential handoffs',
  async run(ctx) {
    const question = join(ctx.universeRoot, 'birthday.yaml');
    writeFileSync(question, readFileSync('docs/evidence/six-ways/asked-grandmother-is-seventy/question.yaml'));
    const calls: { id: string; prompt: string }[] = [];
    const ports: ComparePorts = {
      now: () => 0, random: () => 0,
      reserve: async () => ({
        release() {},
        async launch({ task }) {
          calls.push({ id: task.taskId, prompt: task.prompt });
          const stage = /:(conditions|itinerary|costs|packing)#/u.exec(task.taskId)?.[1];
          return { ok: true, output: stage ? `marker-${stage}` : 'independent answer', ran: { on: 'test', body: ['fake-subscription'] } };
        },
        async judge() { throw new Error('Fake brain does not measure answer quality'); },
      }),
    };
    let row: any;
    const fleet = new Command('fleet');
    registerFleetUnion(fleet, { root: () => ctx.universeRoot, execute: (async () => { throw new Error('unexpected execution'); }) as never, print: value => { row = value; }, compare: ports });
    await fleet.parseAsync(['node', 'fleet', 'union', 'compare', '--question', question]);
    const stages = calls.filter(call => /:(conditions|itinerary|costs|packing)#/u.test(call.id));
    assert.deepEqual(stages.map(call => /:(conditions|itinerary|costs|packing)#/u.exec(call.id)?.[1]), ['conditions', 'itinerary', 'costs', 'packing']);
    assert.ok(stages[1]?.prompt.includes('marker-conditions'), 'itinerary receives conditions');
    assert.ok(stages[2]?.prompt.includes('marker-itinerary'), 'costs receive itinerary');
    assert.ok(stages[3]?.prompt.includes('marker-costs'), 'packing receives costs');
    assert.ok(stages[1]?.prompt.includes('20분까지만'), 'walking limit reaches itinerary');
    assert.ok(stages[2]?.prompt.includes('합계가 240만 원을 넘으면 일정을 수정하거나 예산 초과라고 명시한다'), 'budget instruction reaches costs');
    assert.equal(row.status, 'unjudged', 'fake judge cannot produce a real measured comparison');
    assert.equal(row.verdict, null, 'unjudged comparison has no winner');
    return simWorldFailure('The simulated handoffs do not establish real answer quality.', 'real itinerary and subscription comparison not measured');
  },
}];
