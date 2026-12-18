// PRL-TRANSPORT-DEPLOY-RETRY (P0 · Win 감독14 실측 12-18: resume 직후 `prlctl exec` 의 간헐 «PrlJob_GetResult: Invalid argument» 로
// deploy 가 3회 연속 실패 — uia_runner.py 하나에 exec ~44회라 한 번만 걸려도 끝).
// 관측 = 가짜 prlctl 의 exec 수 · 대기 기록(ms) · 게스트 쪽 파일 바이트.
// 판단 근거 = 그 오류 문구 하나만 일시 오류 · 멱등 호출(mkdir·조각 쓰기·합치기·공유 복사·읽기)만 재시도 · 정책 exec_retry·ready_settle.
// 수복과 인계 = 일시 오류는 지수 대기 재시도로 통과 · 다른 오류·비멱등 호출·재시도 소진은 fail-closed(던짐 → 되돌림 → 인계).
import { strict as assert } from 'node:assert';
import { mkdirSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { prlTransportOptions } from '../../../land-graph/win-receipt-runner.js';
import { carrierShare, guest, prlctlTransport } from '../../../land-graph/win-scenario-prlctl-transport.js';
import type { DeploySettings } from '../../../land-graph/win-scenario-runner.js';
import type { SimWorldScenario } from '../types.js';
import { fakePrl } from './win-scenario-prlctl-transport.js';

const RUNNER = resolve(import.meta.dir, '../../../../scripts/win-scenario/uia_runner.py');
const steps = [{ id: 'install' }, { id: 'first-window' }] as never;
const SHARE_ID = '00000000-0000-4000-8000-0000000000a1';

export async function exerciseDeployRetry(root: string) {
  const po = prlTransportOptions();
  const home = join(root, 'carrier-home');
  mkdirSync(home, { recursive: true });
  const runner = readFileSync(RUNNER);
  const deploy = async (fake: ReturnType<typeof fakePrl>, share: boolean, sleeps: number[]) => {
    fake.run(['resume', 'vm'], 1);
    const sh = share ? carrierShare('local', { ...po.share, home }, undefined, SHARE_ID) : undefined;
    const t = prlctlTransport({ run: fake.run, vm: 'vm', dir: root, timeoutMs: 1000, python: 'py', config: () => ({ ok: 1 }),
      ...(sh ? { share: sh } : {}), retry: po.retry, settle: po.settle, denyGuestPaths: po.denyGuestPaths, sleep: ms => sleeps.push(ms) });
    // the config fake ignores the deploy settings
    try { await t.deploy(steps, undefined as unknown as DeploySettings); } finally { sh?.cleanup(); }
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
  }

  // B · no share (fallback): numbered parts are idempotent, so retries never double a chunk — bytes identical.
  {
    const sleeps: number[] = [];
    const fake = fakePrl({ transient: transientEvery(4) });
    await deploy(fake, false, sleeps);
    assert(fake.files.get('uia_runner.py')?.equals(runner), 'fallback bytes identical under retries');
    assert(sleeps.length > 0);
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
    await guest(fake.run, 'vm', 1000, undefined, { settle: po.settle }).ready(5_000, 1);
    assert(fake.calls.filter(c => c.at(-1) === 'exit 0').length >= 3 + po.settle);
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
