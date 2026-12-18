// PRL-TRANSIENT-GETRETCODE (EDGE of PRL-TRANSPORT-DEPLOY-RETRY · Win 감독15 실측 12-18: 본부 mshq Parallels 에서 resume 직후
// 첫 `prlctl exec` 가 «PrlJob_GetRetCode: Invalid argument» 로 답한다 — 6회 중 1회 · 멱등 «guest check» 가 재시도 없이 실패해
// vm-probe 1/3).
// 관측 = 가짜 prlctl 의 exec 수 · 대기 기록(ms) · 반환값.
// 판단 근거 = «Invalid argument» 일시 오류의 두 SDK 형태(GetResult · GetRetCode)만 재시도 · 멱등 호출만 · 정책 exec_retry.
// 수복과 인계 = 첫 exec 의 GetRetCode 는 재시도로 통과 · 다른 GetRetCode 문구·비멱등 호출은 fail-closed(던짐 → 되돌림 → 인계).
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

  // A · the idempotent home-share check right after resume: GetRetCode once → one back-off → answered «no».
  const check = (() => {
    const sleeps: number[] = [];
    const ev = firstExecAfterResume(GETRETCODE);
    const seen = guest(ev.run, 'vm', 1000, undefined, { retry: po.retry, sleep: ms => sleeps.push(ms) }).visible(deny);
    assert.equal(seen, false, 'guest check answers after one retry');
    assert.equal(ev.execs(), 2, 'exactly one retry');
    assert.deepEqual(sleeps, [po.retry.baseMs], 'first back-off step only');
    return 'retried';
  })();

  // B · same event on mkdir (another idempotent call) — also passes.
  {
    const ev = firstExecAfterResume(GETRETCODE);
    guest(ev.run, 'vm', 1000, undefined, { retry: po.retry, sleep: () => {} }).mkdir();
    assert.equal(ev.execs(), 2);
  }

  // C · any other GetRetCode text is not the transient answer: one call, thrown.
  const other = (() => {
    const ev = firstExecAfterResume('PrlJob_GetRetCode: Access denied');
    try { guest(ev.run, 'vm', 1000, undefined, { retry: po.retry, sleep: () => assert.fail('no retry') }).visible(deny); return 'passed'; }
    catch (e) { assert.equal(ev.execs(), 1); return String((e as Error).message); }
  })();
  assert.equal(other, 'guest check');

  // D · non-idempotent guest code is never retried, even on the GetRetCode transient.
  const exec = (() => {
    const ev = firstExecAfterResume(GETRETCODE);
    try { guest(ev.run, 'vm', 1000, undefined, { retry: po.retry, sleep: () => assert.fail('no retry for exec') }).exec('exit 0'); return 'passed'; }
    catch (e) { assert.equal(ev.execs(), 1); return String((e as Error).message); }
  })();
  assert.equal(exec, 'guest exec');

  assert(PRL_TRANSIENT.test(GETRETCODE) && PRL_TRANSIENT.test('PrlJob_GetResult: Invalid argument'));
  return { check, mkdir: 'retried', other: 'thrown', exec: 'not-retried' };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'PRL-TRANSIENT-GETRETCODE',
  title: 'First prlctl exec after resume answers «PrlJob_GetRetCode: Invalid argument»: idempotent calls retry and pass · other errors and exec fail closed',
  async run(ctx) {
    ctx.recorder.event('desktop.prl-transient-getretcode', exerciseGetRetCode());
    return { ok: true };
  },
}];
