// PRL-TRANSPORT-DEPLOY-RETRY (P0 · Win 감독14 실측 12-18: resume 직후 `prlctl exec` 의 간헐 «PrlJob_GetResult: Invalid argument» 로
// deploy 가 3회 연속 실패 — uia_runner.py 하나에 exec ~44회라 한 번만 걸려도 끝).
// 관측 = 가짜 prlctl 의 exec 수 · 대기 기록(ms) · 게스트 쪽 파일 바이트.
// 판단 근거 = 그 오류 문구 하나만 일시 오류 · 멱등 호출(mkdir·조각 쓰기·합치기·공유 복사·읽기)만 재시도 · 정책 exec_retry·ready_settle.
// 수복과 인계 = 일시 오류는 지수 대기 재시도로 통과 · 다른 오류·비멱등 호출·재시도 소진은 fail-closed(던짐 → 되돌림 → 인계).
import { strict as assert } from 'node:assert';
import { mkdirSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { prlTransportOptions } from '../../../land-graph/win-receipt-runner.js';
import { carrierShare, guest, prlctlTransport, withSnapshot as withCarrierSnapshot, type PrlRun, type PrlTarget } from '../../../land-graph/win-scenario-prlctl-transport.js';
import { deploySettings } from '../../../land-graph/win-scenario-runner.js';
import type { SimWorldScenario } from '../types.js';
import { fakeCarrier, fakePrl } from './win-scenario-prlctl-transport.js';

// The simulated carrier answers the adaptive-memory checks without contacting a host.
const withSnapshot = <T>(target: PrlTarget, run: PrlRun, fn: () => Promise<T>) =>
  withCarrierSnapshot(target, run, fn, undefined, undefined, fakeCarrier);

const RUNNER = resolve(import.meta.dir, '../../../../scripts/win-scenario/uia_runner.py');
const steps = [{ id: 'install' }, { id: 'first-window' }] as never;
const SHARE_ID = '00000000-0000-4000-8000-0000000000a1';

export async function exerciseDeployRetry(root: string) {
  const po = prlTransportOptions();
  const settings = deploySettings('a'.repeat(40));
  const home = join(root, 'carrier-home');
  mkdirSync(home, { recursive: true });
  const runner = readFileSync(RUNNER);
  const target = { host: 'local', vm: 'vm', snapshot: 'base' };
  const transient = { status: 1, stdout: '', stderr: 'PrlJob_GetResult: Invalid argument' };
  const deployGuest = async (run: PrlRun, share: boolean, sleeps: number[]) => {
    const sh = share ? carrierShare('local', { ...po.share, home }, undefined, SHARE_ID) : undefined;
    const t = prlctlTransport({ run, vm: 'vm', dir: root, timeoutMs: 1000, python: 'py', config: () => ({ ok: 1 }),
      ...(sh ? { share: sh } : {}), retry: po.retry, settle: po.settle, denyGuestPaths: po.denyGuestPaths, sleep: ms => sleeps.push(ms) });
    // the config fake ignores the deploy settings
    try { await t.deploy(steps, settings); } finally { sh?.cleanup(); }
  };
  const deploy = async (fake: ReturnType<typeof fakePrl>, share: boolean, sleeps: number[]) => {
    fake.run(['resume', target.vm], 1);
    await deployGuest(fake.run, share, sleeps);
  };
  const shareDir = join(home, po.share.hostShare, SHARE_ID);   // the guest's view of the share (\\Mac\<share>\<id>) in the fake
  const transientEvery = (k: number) => (n: number) => n % k === 0;

  // A · dedicated share + the transient answer on every 3rd exec: deploy passes, the guest holds the exact bytes, few execs.
  {
    const sleeps: number[] = [];
    const fake = fakePrl({ transient: transientEvery(3), shareDir });
    await deploy(fake, true, sleeps);
    assert(fake.files.get('uia_runner.py')?.equals(runner), 'runner bytes arrive whole through the share');
    assert.equal(JSON.parse(fake.files.get('scenario.json')!.toString()).ok, 1);
    assert(fake.execs() <= 12, `share path uses a handful of execs (${fake.execs()})`);
    assert(sleeps.length > 0 && sleeps.every(ms => ms === po.retry.baseMs), 'one retry each, first back-off step');
    assert(![...fake.files.keys()].some(k => /\.b64\.\d+$/.test(k)), 'no base64 chunk loop on the share path');
    const execCalls = fake.calls.filter(c => c[0] === 'exec');
    const allCopies = execCalls.filter(c => c.at(-1)!.includes('Copy-Item'));
    assert(allCopies.every(c => ['uia_runner.py', 'scenario.json'].some(name => c.at(-1)!.includes(`\\${name}' -Destination`))),
      'share copies only the two deployed files');
    for (const name of ['uia_runner.py', 'scenario.json']) {
      const copies = execCalls.map((c, i) => ({ body: c.at(-1)!, number: i + 1 }))
        .filter(c => c.body.includes('Copy-Item') && c.body.includes(`\\${name}' -Destination`));
      assert.equal(copies.filter(c => c.number % 3 !== 0).length, 1, `${name}: one successful guest copy`);
      assert.equal(copies.length, 1 + copies.filter(c => c.number % 3 === 0).length, `${name}: only transient copies retried`);
    }
  }

  // B · no share (fallback): numbered parts are idempotent, so retries never double a chunk — bytes identical.
  {
    const sleeps: number[] = [];
    const fake = fakePrl();
    fake.run(['resume', target.vm], 1);
    // Drop replies AFTER applying the writes, including the first part.
    let writes = 0;
    await deployGuest((args, ms) => {
      const result = fake.run(args, ms);
      return args.at(-1)!.includes('Set-Content') && writes++ % 4 === 0 ? transient : result;
    }, false, sleeps);
    assert(fake.files.get('uia_runner.py')?.equals(runner), 'fallback bytes identical under retries');
    assert(sleeps.length > 0);
  }

  // Lost replies after a combine and a read: both operations must be retried, with unchanged bytes.
  {
    const fake = fakePrl();
    fake.run(['resume', target.vm], 1);
    const sleeps: number[] = [];
    let combines = 0;
    let reads = 0;
    const run: PrlRun = (args, ms) => {
      const result = fake.run(args, ms);
      const body = args.at(-1)!;
      if (body.includes('FromBase64String') && ++combines === 1) return transient;
      if (body.includes('ToBase64String') && ++reads === 1) return transient;
      return result;
    };
    const g = guest(run, 'vm', 1000, undefined, { retry: po.retry, sleep: ms => sleeps.push(ms) });
    const bytes = Buffer.from('combine and read retry');
    try { g.put('retry.bin', bytes, 8); } catch (e) {
      assert.fail(`combine: expected successful retry, observed ${String(e)}`);
    }
    assert.equal(combines, 2, 'combine: expected two attempts after one lost reply');
    assert.deepEqual(fake.files.get('retry.bin'), bytes, 'combine: expected exact guest bytes');
    let read: Buffer;
    try { read = g.get('retry.bin'); } catch (e) {
      assert.fail(`read: expected successful retry, observed ${String(e)}`);
    }
    assert.equal(reads, 2, 'read: expected two attempts after one lost reply');
    assert.deepEqual(read, bytes, 'read: expected exact returned bytes');
    assert.deepEqual(sleeps, [po.retry.baseMs, po.retry.baseMs], 'combine and read: first back-off each');
  }

  // C · back-off is exponential and capped; a transient that never clears is exhausted and thrown (fail-closed).
  const exhausted = await (async () => {
    const sleeps: number[] = [];
    const fake = fakePrl({ transient: (_n, body) => body.includes('New-Item') });
    try { await deploy(fake, false, sleeps); return 'passed'; } catch (e) {
      assert.deepEqual(sleeps, Array.from({ length: po.retry.tries - 1 }, (_, i) => Math.min(po.retry.maxMs, po.retry.baseMs * 2 ** i)));
      return String((e as Error).message);
    }
  })();
  assert.match(exhausted, /retries exhausted/);

  // D · any other error is not retried: one call, then thrown.
  const other = await (async () => {
    const sleeps: number[] = [];
    const fake = fakePrl({ shareDir: join(root, 'nowhere') });   // Copy-Item fails with a plain error
    try { await deploy(fake, true, sleeps); return 'passed'; } catch (e) {
      assert.deepEqual(sleeps, []);
      assert.equal(fake.calls.filter(c => c[0] === 'exec' && c.at(-1)!.includes('Copy-Item')).length, 1);
      return String((e as Error).message);
    }
  })();
  assert.equal(other, 'guest put');

  // E · non-idempotent guest code (exec · script) is never retried, even on the transient answer.
  {
    const fake = fakePrl({ transient: (_n, body) => body.includes('uia_runner.py') && body.includes('PYTHONUTF8') });
    fake.run(['resume', 'vm'], 1);
    const g = guest(fake.run, 'vm', 1000, undefined, { retry: po.retry, sleep: () => assert.fail('no sleep for exec') });
    assert.throws(() => g.exec("$env:PYTHONUTF8='1'; & 'py' uia_runner.py"), /guest exec/);
    assert.equal(fake.calls.filter(c => c[0] === 'exec').length, 1);
  }

  // F · ready waits for `settle` answers in a row (a flapping guest right after resume is not ready yet).
  {
    let n = 0;
    const fake = fakePrl({ transient: (_k, body) => body === 'exit 0' && ++n <= 3 && n !== 2 });
    fake.run(['resume', 'vm'], 1);
    await guest(fake.run, 'vm', 1000, undefined, { settle: po.settle, retry: po.retry, sleep: () => {} }).ready(5_000, 1);
    assert(fake.calls.filter(c => c.at(-1) === 'exit 0').length >= 3 + po.settle);
  }

  // A failed probe followed by a healthy guest must still abort on a terminal error.
  // Inject at the actual deploy boundary, then require a second snapshot switch before handoff.
  for (const [fault, message] of [
    ['timeout', 'guest readiness timeout'],
    ['denied', 'guest readiness'],
    ['interrupted', 'guest readiness'],
    ['exhausted', 'guest readiness (prlctl transient, retries exhausted)'],
    ['unknown share', 'guest check: unexpected response'],
  ] as const) {
    const fake = fakePrl({ shareDir });
    const sleeps: number[] = [];
    let injected = 0;
    const run: PrlRun = (args, ms) => {
      const result = fake.run(args, ms);
      const body = args.at(-1)!;
      if (fault === 'unknown share') return body.includes('Test-Path') ? { status: 0, stdout: 'unknown' } : result;
      if (body !== 'exit 0' || injected >= (fault === 'exhausted' ? po.retry.tries : 1)) return result;
      injected++;
      if (fault === 'timeout') return { ...transient, status: null, timedOut: true };
      if (fault === 'interrupted') return { ...transient, status: null };
      if (fault === 'denied') return { status: 1, stdout: '', stderr: 'Access denied' };
      return transient;
    };
    const out = await withSnapshot(target, run, () => deployGuest(run, true, sleeps));
    assert.equal(out.error, message);
    assert.equal(out.restore.ok, true);
    assert.equal(fake.state(), 'suspended');
    assert.equal(fake.calls.filter(c => c[0] === 'snapshot-switch').length, 2);
    assert.equal(fake.files.size, 0);
    if (fault !== 'unknown share') assert.equal(fake.execs(), injected);
    assert.deepEqual(sleeps, Array.from({ length: Math.max(0, injected - 1) },
      (_, i) => Math.min(po.retry.maxMs, po.retry.baseMs * 2 ** i)));
  }

  // Lose the script reply after its side effect. Replaying the script could duplicate it.
  {
    const fake = fakePrl();
    const run: PrlRun = (args, ms) => {
      const result = fake.run(args, ms);
      return args.at(-1)!.includes('probe.ps1') ? transient : result;
    };
    const out = await withSnapshot(target, run, async () =>
      guest(run, target.vm, 1000, undefined, { retry: po.retry, sleep: () => assert.fail() }).script('probe.ps1'));
    assert.match(out.error ?? '', /not retried/);
    assert(fake.files.has('probe.json'));
    assert.equal(fake.execs(), 2);
    assert(out.restore.ok);
  }

  // A genuine script failure must be reported and the snapshot restored as well.
  {
    const fake = fakePrl({ fail: 'script' });
    const out = await withSnapshot(target, fake.run, async () =>
      guest(fake.run, target.vm, 1000, undefined, { retry: po.retry, sleep: () => assert.fail() }).script('probe.ps1'));
    assert.match(out.error ?? '', /guest script/);
    assert(!fake.files.has('probe.json'));
    assert.equal(fake.execs(), 2);
    assert.equal(out.restore.ok, true);
    assert.equal(fake.state(), 'suspended');
    assert.equal(fake.calls.filter(c => c[0] === 'snapshot-switch').length, 2);
  }

  // G · the share path refuses a guest that also sees the carrier's home share.
  const home2 = await (async () => {
    const fake = fakePrl({ homeShare: true });
    try { await deploy(fake, true, []); return 'passed'; } catch (e) { return String((e as Error).message); }
  })();
  assert.equal(home2, 'home share visible in guest');
  return { share: 'pass', fallback: 'pass', exhausted: 'thrown', other: 'thrown', exec: 'not-retried', ready: 'settled', home: 'refused' };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'PRL-TRANSPORT-DEPLOY-RETRY',
  title: 'Parallels deploy survives the transient prlctl exec answer: share copy · idempotent retry only · other errors fail closed',
  async run(ctx) {
    ctx.recorder.event('desktop.prl-deploy-retry', await exerciseDeployRetry(ctx.universeRoot));
    return { ok: true };
  },
}];
