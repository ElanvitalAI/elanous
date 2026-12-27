// UNION-PROVES-THREE-REAL-JOBS — Each captain union step opens after three improving real jobs
// The outside is fake (three server jobs); the captain-union evaluator is the production path.
import assert from 'node:assert/strict';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { runCaptainUnionStep, type CaptainUnionAttempt, type CaptainUnionJob } from '../../../kit/grid/captain-live.js';
import type { SimWorldScenario } from '../types.js';

type ServerJobFile = { readonly id: string; readonly answers: readonly CaptainUnionAttempt[] };

const serverJob = (server: string, id: string, answers: readonly CaptainUnionAttempt[]): CaptainUnionJob => {
  const jobFile = join(server, `${id}.json`);
  writeFileSync(jobFile, JSON.stringify({ id, answers }));
  let cursor = 0;
  return {
    id,
    run: () => {
      const stored = JSON.parse(readFileSync(jobFile, 'utf8')) as ServerJobFile;
      assert.equal(stored.id, id);
      return stored.answers[cursor++] ?? stored.answers.at(-1)!;
    },
  };
};

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'UNION-PROVES-THREE-REAL-JOBS',
    title: 'Each captain union step opens after three improving real jobs',
    async run(ctx) {
      const server = join(ctx.universeRoot, `server-${ctx.seed}`);
      mkdirSync(server, { recursive: true });
      writeFileSync(join(server, 'device.json'), JSON.stringify({ server: `captain-${ctx.seed}`, jobs: 3 }));
      const device = JSON.parse(readFileSync(join(server, 'device.json'), 'utf8')) as { readonly server: string; readonly jobs: number };
      assert.equal(device.server, `captain-${ctx.seed}`);
      assert.equal(device.jobs, 3);

      // C1: three passing jobs open once, and the record is the reason.
      const opened = await runCaptainUnionStep({ id: 'captain-step' }, [
        serverJob(server, 'job-1', [{ state: 'passed', improved: true, record: 'job-1 validation record' }]),
        serverJob(server, 'job-2', [{ state: 'passed', improved: true, record: 'job-2 validation record' }]),
        serverJob(server, 'job-3', [{ state: 'passed', improved: true, record: 'job-3 validation record' }]),
      ]);
      assert.equal(opened.open, true);
      assert.equal(opened.openedNow, true);
      assert.match(opened.reason, /validation record: job-1 validation record \| job-2 validation record \| job-3 validation record/u);
      const openedAgain = await runCaptainUnionStep({ id: 'captain-step', alreadyOpen: true }, []);
      assert.equal(openedAgain.openedNow, false);
      assert.ok(opened.open && opened.openedNow && opened.reason.includes('validation record: job-1 validation record | job-2 validation record | job-3 validation record') && !openedAgain.openedNow);

      // C2: one failure closes the step and starts the consecutive count again.
      const reset = await runCaptainUnionStep({ id: 'captain-step' }, [
        serverJob(server, 'job-1', [{ state: 'passed', improved: true, record: 'first passed' }]),
        serverJob(server, 'job-2', [{ state: 'failed', record: 'one failed' }]),
        serverJob(server, 'job-3', [{ state: 'passed', improved: true, record: 'second passed' }]),
        serverJob(server, 'job-4', [{ state: 'passed', improved: true, record: 'third passed' }]),
      ]);
      assert.equal(reset.open, false);
      assert.equal(reset.consecutivePasses, 2);
      assert.match(reset.reason, /pass count is 2/u);

      // C3: three passes with no improvement stay closed and say why.
      const stale = await runCaptainUnionStep({ id: 'captain-step' }, [
        serverJob(server, 'job-1', [{ state: 'passed', improved: false, record: 'same as predecessor 1' }]),
        serverJob(server, 'job-2', [{ state: 'passed', improved: false, record: 'same as predecessor 2' }]),
        serverJob(server, 'job-3', [{ state: 'passed', improved: false, record: 'same as predecessor 3' }]),
      ]);
      assert.equal(stale.open, false);
      assert.equal(stale.consecutivePasses, 3);
      assert.match(stale.reason, /no use shown/u);

      // C4 + E1: a full brain waits; a lost server is retried and cannot alter the result.
      let transient = 0;
      const recovered = await runCaptainUnionStep({ id: 'captain-step' }, [
        serverJob(server, 'job-1', [{ state: 'passed', improved: true, record: 'recovered job 1' }]),
        serverJob(server, 'job-2', [
          { state: 'waiting', record: 'brain relay saturated' },
          { state: 'server-lost', record: 'server taken away' },
          { state: 'passed', improved: true, record: 'recovered job 2' },
        ]),
        serverJob(server, 'job-3', [{ state: 'passed', improved: true, record: 'recovered job 3' }]),
      ], () => { transient++; });
      assert.equal(recovered.open, true);
      assert.equal(recovered.consecutivePasses, 3);
      assert.equal(transient, 2);
      assert.equal(recovered.validations.length, 3);
      assert.doesNotMatch(recovered.reason, /brain relay saturated|server taken away/u);
      assert.ok(recovered.open && recovered.consecutivePasses === 3 && transient === 2 && recovered.validations.length === 3 && !recovered.reason.includes('server taken away'));

      ctx.recorder.event('union', { seed: ctx.seed, c1: opened, c2: reset, c3: stale, c4: recovered });
      return { ok: true as const };
    },
  },
];
