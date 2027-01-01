// PRL-TRANSIENT-GETRETCODE (updated for #57558: only PrlJob_GetResult: Invalid argument is retried; GetRetCode fails closed).
// 관측 = 가짜 prlctl 의 exec 수 · 대기 기록(ms) · 반환값.
// 판단 근거 = «PrlJob_GetResult: Invalid argument» 만 일시 오류로 재시도 · GetRetCode 문구와 비멱등 exec 는 fail-closed.
// 수복과 인계 = GetRetCode 는 재시도 없이 즉시 실패(던짐 → 되돌림 → 인계).
import { strict as assert } from 'node:assert';
import { prlTransportOptions } from '../../../land-graph/win-receipt-runner.js';
import { PRL_TRANSIENT, guest, type PrlRun } from '../../../land-graph/win-scenario-prlctl-transport.js';
import type { SimWorldScenario } from '../types.js';
import { fakePrl } from './win-scenario-prlctl-transport.js';

const GETRETCODE = 'PrlJob_GetRetCode: Invalid argument. An invalid argument was passed.';

/** The synthetic event: right after resume the FIRST guest exec answers `answer` once; every later call goes to the fake. */
function firstExecAfterResume(answer: string) {
  const fake = fakePrl();
  let armed = false;
  let execs = 0;
  const run: PrlRun = (args, ms) => {
    if (args[0] === 'resume') { armed = true; return fake.run(args, ms); }
    if (args[0] === 'exec') {
      execs++;
      if (armed) { armed = false; fake.calls.push(args); return { status: 1, stdout: '', stderr: answer }; }
    }
    return fake.run(args, ms);
  };
  run(['resume', 'vm'], 1);
  return { run, execs: () => execs, fake };
}

export function exerciseGetRetCode() {
  const po = prlTransportOptions();
  const deny = po.denyGuestPaths.length ? po.denyGuestPaths : ['\\\\Mac\\Home'];

  // A · home-share check right after resume: GetRetCode fails closed without retrying.
  const check = (() => {
    const sleeps: number[] = [];
    const ev = firstExecAfterResume(GETRETCODE);
    try {
      guest(ev.run, 'vm', 1000, undefined, { retry: po.retry, sleep: ms => sleeps.push(ms) }).visible(deny);
      return 'passed';
    } catch (e) {
      assert.equal(ev.execs(), 1, 'no retry on GetRetCode');
      assert.deepEqual(sleeps, [], 'no backoff on GetRetCode');
      assert.equal(String((e as Error).message), 'guest check');
      return 'thrown';
    }
  })();

  // B · same event on mkdir — also fails closed without retrying.
  const mkdir = (() => {
    const sleeps: number[] = [];
    const ev = firstExecAfterResume(GETRETCODE);
    try {
      guest(ev.run, 'vm', 1000, undefined, { retry: po.retry, sleep: ms => sleeps.push(ms) }).mkdir();
      return 'passed';
    } catch (e) {
      assert.equal(ev.execs(), 1, 'no retry on GetRetCode mkdir');
      assert.deepEqual(sleeps, [], 'no backoff on GetRetCode mkdir');
      assert.equal(String((e as Error).message), 'guest mkdir');
      return 'thrown';
    }
  })();

  // C · any other GetRetCode text is also not retried: one call, thrown.
  const other = (() => {
    const ev = firstExecAfterResume('PrlJob_GetRetCode: Access denied');
    try { guest(ev.run, 'vm', 1000, undefined, { retry: po.retry, sleep: () => assert.fail('no retry') }).visible(deny); return 'passed'; }
    catch (e) { assert.equal(ev.execs(), 1); return String((e as Error).message); }
  })();
  assert.equal(other, 'guest check');

  // D · non-idempotent guest code is never retried, even on the GetRetCode answer.
  const exec = (() => {
    const ev = firstExecAfterResume(GETRETCODE);
    try { guest(ev.run, 'vm', 1000, undefined, { retry: po.retry, sleep: () => assert.fail('no retry for exec') }).exec('exit 0'); return 'passed'; }
    catch (e) { assert.equal(ev.execs(), 1); return String((e as Error).message); }
  })();
  assert.equal(exec, 'guest exec');

  assert(!PRL_TRANSIENT.test(GETRETCODE) && PRL_TRANSIENT.test('PrlJob_GetResult: Invalid argument'));
  return { check, mkdir, other: 'thrown', exec: 'not-retried' };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'PRL-TRANSIENT-GETRETCODE',
  title: 'First prlctl exec after resume answers «PrlJob_GetRetCode: Invalid argument»: fails closed without retry · GetResult remains transient',
  async run(ctx) {
    ctx.recorder.event('desktop.prl-transient-getretcode', exerciseGetRetCode());
    return { ok: true };
  },
}];
