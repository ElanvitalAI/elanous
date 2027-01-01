import { expect, test } from 'bun:test';
import { createOfficeWindowsStepRunner, type OfficeStep, type WindowsStepResult } from './office-windows-step-runner.js';
import { windowsJobReadiness } from './windows-job-readiness.js';

test('readiness loads its policy and wakes once before proceeding', async () => {
  const reasons: string[] = [];
  let awake = false, wakes = 0;
  const readiness = windowsJobReadiness({
    async inspect() { return { state: awake ? 'ready' : 'sleeping', wol: true }; },
    async wake() { wakes++; },
    async changed() { awake = true; },
    async card() { throw new Error('unexpected human card'); },
    async record(row) { reasons.push(row.reason); },
  }, new AbortController().signal);
  await readiness.ready();
  expect(wakes).toBe(1);
  expect(reasons).toEqual(['wake', 'resumed']);
});

const step: OfficeStep = { ref: { run: 'fixture-run', graph: 'office', node: 'windows' }, pc: 'fixture-pc', step: 'fixture-step' };
function setup() {
  let expire = () => {};
  let check!: (ready: boolean) => void;
  let finish!: (result: WindowsStepResult) => void;
  let resumes = 0;
  let aborts = 0;
  let handoffId = '';
  const runner = createOfficeWindowsStepRunner(step.ref.run, {
    execute: async () => ({ status: 'needs-human', reason: 'secure-desktop' }),
    ready: () => new Promise(resolve => { check = resolve; }),
    resume: () => { resumes++; return new Promise(resolve => { finish = resolve; }); },
    abort: () => { aborts++; }, upsertCard(card) { handoffId = card.targets[0]?.handoffId ?? ''; }, transition() {},
    schedule: callback => { expire = callback; return () => {}; },
  });
  return { runner, expire: () => expire(), check: (ready: boolean) => check(ready),
    finish: () => finish({ status: 'done' }), resumes: () => resumes, aborts: () => aborts,
    // A person answers the card that is open now; its generation comes with the answer.
    reply: () => ({ runId: step.ref.run, pc: step.pc, step: step.step, handoffId }) };
}
test('TTL during readiness probe prevents late consent from resuming', async () => {
  const f = setup(); await f.runner.run(step);
  const reply = f.reply();
  const answer = f.runner.humanActed(reply);
  f.expire(); f.check(true);
  expect(await answer).toBe(false);
  expect(f.resumes()).toBe(0); expect(f.aborts()).toBe(1);
});
test('resuming continuation excludes later steps and duplicate replies', async () => {
  const f = setup(); await f.runner.run(step);
  const reply = f.reply();
  const answer = f.runner.humanActed(reply);
  f.check(true); await Promise.resolve();
  expect(f.resumes()).toBe(1);
  await expect(f.runner.run({ ...step, step: 'fixture-next' })).rejects.toThrow('awaits human');
  expect(await f.runner.humanActed(reply)).toBe(false);
  f.finish(); expect(await answer).toBe(true);
});
