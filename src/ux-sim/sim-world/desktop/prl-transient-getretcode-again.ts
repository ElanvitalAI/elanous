// Only the Parallels response is synthetic; the guest entry and retry policy are shipped code.
import { strict as assert } from 'node:assert';
import { guest, type PrlRun } from '../../../land-graph/win-scenario-prlctl-transport.js';
import type { SimWorldScenario } from '../types.js';

const error = 'PrlJob_GetRetCode: Invalid argument. An invalid argument was passed.';
const paths = ['\\\\Mac\\Home'];
const retry = { tries: 3, baseMs: 1, maxMs: 2 };

export function exerciseGetRetCodeAgain() {
  const onceThenGood = (answer: string) => {
    let calls = 0;
    const run: PrlRun = () => ++calls === 1
      ? { status: 1, stdout: '', stderr: answer }
      : { status: 0, stdout: 'no' };
    return { run, calls: () => calls };
  };
  for (const answer of [error, 'PrlJob_GetResult: Invalid argument']) {
    const event = onceThenGood(answer);
    const sleeps: number[] = [];
    assert.equal(guest(event.run, 'vm', 1000, '00000000-0000-4000-8000-000000000001', { retry, sleep: ms => sleeps.push(ms) }).visible(paths), false);
    assert.equal(event.calls(), 2);
    assert.deepEqual(sleeps, [1]);
  }

  const mutation = onceThenGood(error);
  assert.throws(() => guest(mutation.run, 'vm', 1000, '00000000-0000-4000-8000-000000000001', { retry, sleep: () => assert.fail('mutating call retried') }).exec('Start-Process installer'), /^Error: guest exec$/);
  assert.equal(mutation.calls(), 1);

  let calls = 0;
  const sleeps: number[] = [];
  const alwaysFails: PrlRun = () => { calls++; return { status: 1, stdout: '', stderr: error }; };
  assert.throws(() => guest(alwaysFails, 'vm', 1000, '00000000-0000-4000-8000-000000000001', { retry, sleep: ms => sleeps.push(ms) }).visible(paths), /^Error: guest check \(prlctl transient, retries exhausted\)$/);
  assert.equal(calls, retry.tries);
  assert.equal(calls, 3);
  assert.deepEqual(sleeps, [1, 2]);

  const other = onceThenGood('PrlJob_GetRetCode: Access denied');
  assert.throws(() => guest(other.run, 'vm', 1000, '00000000-0000-4000-8000-000000000001', { retry, sleep: () => assert.fail('unrelated error retried') }).visible(paths), /^Error: guest check$/);
  assert.equal(other.calls(), 1);
  return { check: 'retried', mutation: 'sent-once', exhaustion: 'reported', other: 'sent-once' };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'PRL-TRANSIENT-GETRETCODE-AGAIN',
  title: 'Retry the measured GetRetCode answer only for idempotent guest calls',
  async run(ctx) {
    ctx.recorder.event('desktop.prl-transient-getretcode-again', exerciseGetRetCodeAgain());
    return { ok: true };
  },
}];
