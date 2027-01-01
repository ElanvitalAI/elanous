// UNION-PROVES-THREE-REAL-JOBS — every shape of the captain union runs the same real jobs and writes down what each brought; no shape waits for another (CEO, 12-29).
// The outside is fake (the servers and what they answer); proveStep, runJob and the hidden checks are the production path.
import assert from 'node:assert/strict';
import { hiddenCheck, hiddenTestScript, proveStep, readTrials, type UnionRow } from '../../../kit/grid/job-live.js';
import type { CarryBook } from '../../../kit/grid/carry.js';
import { runJob, type JobAsk, type JobRow } from '../../../kit/grid/job.js';
import { envelopeId } from '../../../kit/grid/envelope.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'UNION-PROVES-THREE-REAL-JOBS',
    title: 'Each shape of the captain union runs the same real jobs, waits for no other shape, and its results are written as they are',
    async run(ctx) {
      // One command runs a shape on the jobs of the repository. A job that failed is written as failed and stops no other shape; the minutes of the shape before stand beside it.
      const trials = readTrials(), rows: UnionRow[] = [], asks: JobAsk[] = [];
      const go = (step: 'captain' | 'grids' | 'elans' | 'bodies', minutes: number, bad?: string, moved = false) => proveStep(step, trials, { run: `try-${rows.length}`, widths: { widths: [1, 3, 8], share: 0.9 }, elans: 4, bodies: ['light', 'heavy'], now: () => 0, rows: () => rows, add: r => { rows.push(r as UnionRow); },
        job: async (ask, job): Promise<JobRow> => { asks.push(ask); const ok = job.name !== bad; return { kind: 'union-job', name: ask.name, at: '', captains: ask.captains, servers: 1, replaced: 0, doubled: 0, noCause: 0, head: null, minutes, whole: ask.envelopes.length, ended: ask.envelopes.length, ok, pieces: [], ...(moved ? { moves: [{ envelope: 'e', from: 'light', to: 'heavy', why: 'stopped' }] } : {}), check: { ok, why: ok ? 'it holds' : 'a hidden check is red' } }; } });
      const none0 = await go('elans', 12); assert.equal(none0.passed, 3, 'the second shape runs although the first one has brought nothing'); assert.ok(asks.slice(-3).every(a => a.elans === 4 && a.captains === 1)); assert.doesNotMatch(none0.reason, /captain:/u);
      const red = await go('captain', 20, 'facts'); assert.deepEqual([red.passed, red.of], [2, 3]); assert.match(red.reason, /facts: failed .*a hidden check is red/u); assert.ok(asks.slice(-3).every(a => a.captains === 1 && a.base === trials.base));
      assert.deepEqual(rows.filter(r => r.kind === 'union-trial' && r.step === 'captain').map(r => r.passed).sort(), [false, true, true], 'two of three are written as two of three');
      const beside = await go('elans', 12); assert.equal(beside.reason.match(/captain: 20/gu)?.length, 2, `only what passed before is a number to compare with: ${beside.reason}`);
      const same = await go('bodies', 5); assert.equal(same.passed, 2, 'a job that lost its body and shows no other kind of body did not show it'); assert.match(same.reason, /no other kind of body/u);
      const third = await go('bodies', 5, undefined, true); assert.equal(third.passed, 3, third.reason); assert.deepEqual(asks.slice(-3).map(a => [a.bodies?.join(), !!a.stopFirstAfterMin]), [['light,heavy', true], ['light,heavy', false], ['light,heavy', false]]);
      const wide = await go('grids', 20); assert.equal(wide.passed, 3); assert.ok(asks.at(-1)!.cutAfterMin! > 0); assert.ok(rows.every(r => !('open' in r)), 'a result opens or closes nothing');
      // The hidden checks: every answer, every page, every test. None is told to a body.
      const job = (name: string) => trials.jobs.find(j => j.name === name)!, facts = job('facts'), piece = (i: number, words: string) => ({ envelope: envelopeId(facts.pieces[i]!), do: '', batch: '', result: 'answered' as const, words }), none = { test: async () => ({ ok: true, why: '' }), show: () => null };
      const right = [piece(0, 'sequential, generator-verifier, orchestrator-workers, handoff, group-chat, blackboard; orchestrator-workers when none holds'), piece(1, '16 facts a turn, 8 in all'), piece(2, '4096 bytes and 8 commands')];
      for (const wrong of [[piece(0, 'generator-verifier, sequential, orchestrator-workers, handoff, group-chat, blackboard'), right[1]!, right[2]!], [right[0]!, piece(1, '8 in all, 16 facts a turn'), right[2]!], [right[0]!, right[1]!, piece(2, '8 commands and 4096 bytes')]]) assert.match((await hiddenCheck(facts, null, wrong, none)).why, /in another order/u);
      // The three jobs as they stand in the repository go through the door every job takes, and nobody looking at the whole is no pass.
      for (const j of trials.jobs) {
        const asked: string[] = [], row = await runJob({ name: `door-${j.name}`, base: trials.base, envelopes: j.pieces, captains: 1, places: 1, want: 0, tries: 2, minutes: trials.minutes }, { now: () => 0, join: () => null,
          carry: async (chunk, o) => { asked.push(...chunk.envelopes.map(envelopeId)); return { batch: chunk.batch, captain: chunk.captain, at: 'one', dir: '', until: o.until, want: 0, chunk, seats: [], running: {}, done: [], captains: 1, kept: Object.fromEntries(chunk.envelopes.map(e => [envelopeId(e), ['b'.repeat(40)]])), gathered: { branch: 'g', head: 'b'.repeat(40) },
            rows: chunk.envelopes.map(e => (e.gives ?? 'code') === 'code' ? { envelope: envelopeId(e), settled: 'taken', head: 'b'.repeat(40) } : { envelope: envelopeId(e), settled: 'answered', words: 'an answer' }) } as unknown as CarryBook; } });
        assert.deepEqual([asked.length, row.ended, row.ok, row.unchecked], [j.pieces.length, j.pieces.length, false, true], j.name);
      }
      assert.deepEqual([(await hiddenCheck(facts, null, right, none)).ok, (await hiddenCheck(facts, null, [right[0]!, piece(1, '16 facts a turn, 9 in all'), right[2]!], none)).ok, (await hiddenCheck(job('document'), 'a'.repeat(40), [], none)).ok, (await hiddenCheck(job('code'), null, [], none)).ok], [true, false, false, false]);
      assert.ok(trials.jobs.every(j => !JSON.stringify(j.pieces).includes('union-trial-korean'))); assert.throws(() => hiddenTestScript({ repo: '~/r', folder: '~/f', head: 'main', tests: [{ test: 'src/a.test.ts', text: '' }] }), /needs a commit/u);

      ctx.recorder.event('union', { seed: ctx.seed, first: red.reason, second: beside.reason });
      return { ok: true as const };
    },
  },
];
