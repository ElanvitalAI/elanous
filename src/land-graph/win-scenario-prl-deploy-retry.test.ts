import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { exerciseDeployRetry } from '../ux-sim/sim-world/desktop/prl-transport-deploy-retry.js';
import { PRL_TRANSIENT, carrierShare, retryTransient } from './win-scenario-prlctl-transport.js';

test('PRL-TRANSPORT-DEPLOY-RETRY: share copy · idempotent retry · other errors / exec / exhaustion fail closed · home share refused', async () => {
  const root = mkdtempSync(join(tmpdir(), 'prl-deploy-'));
  try {
    expect(await exerciseDeployRetry(root)).toEqual({ share: 'pass', fallback: 'pass', exhausted: 'thrown', other: 'thrown',
      exec: 'not-retried', ready: 'settled', home: 'refused' });
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('retryTransient retries only the exact transient answer · timeouts and other failures return at once', () => {
  expect(PRL_TRANSIENT.test('Failed to execute: PrlJob_GetResult: Invalid argument')).toBe(true);
  expect(PRL_TRANSIENT.test('PrlJob_GetRetCode: Invalid argument. An invalid argument was passed.')).toBe(true);   // measured SDK form
  expect(PRL_TRANSIENT.test('PrlJob_GetRetCode: Access denied')).toBe(false);
  const seq = (outs: { status: number | null; stdout: string; stderr?: string; timedOut?: boolean }[]) => { let i = 0; return () => outs[Math.min(i++, outs.length - 1)]!; };
  const sleeps: number[] = [];
  const t = { status: 1, stdout: '', stderr: 'PrlJob_GetResult: Invalid argument' };
  // 출처: #47958 — fixture back-off values (tries · baseMs · maxMs), not product bounds
  expect(retryTransient(seq([t, t, { status: 0, stdout: 'ok' }]), { tries: 5, baseMs: 100, maxMs: 150 }, ms => sleeps.push(ms)).stdout).toBe('ok');
  expect(sleeps).toEqual([100, 150]);
  const calls: number[] = [];
  const once = (o: { status: number | null; stdout: string; stderr?: string; timedOut?: boolean }) => () => { calls.push(1); return o; };
  // 출처: #47958 — fixture back-off values
  retryTransient(once({ status: 1, stdout: '', stderr: 'Access is denied' }), { tries: 5, baseMs: 1, maxMs: 1 }, () => {});
  // 출처: #47958 — fixture back-off values
  retryTransient(once({ status: null, stdout: '', stderr: 'PrlJob_GetResult: Invalid argument', timedOut: true }), { tries: 5, baseMs: 1, maxMs: 1 }, () => {});
  expect(calls.length).toBe(2);
  // 출처: #47958 — fixture back-off values
  expect(retryTransient(seq([t]), { tries: 3, baseMs: 0, maxMs: 0 }, () => {})).toMatchObject({ transientExhausted: true });
  const rc = { status: 1, stdout: '', stderr: 'PrlJob_GetRetCode: Invalid argument. An invalid argument was passed.' };
  // 출처: #47958 — fixture back-off values
  expect(retryTransient(seq([rc, { status: 0, stdout: 'no' }]), { tries: 5, baseMs: 0, maxMs: 0 }, () => {}).stdout).toBe('no');
  // source: #47958 — fixture back-off values, not product bounds
  expect(retryTransient(seq([rc]), { tries: 3, baseMs: 0, maxMs: 0 }, () => {})).toMatchObject({ transientExhausted: true });
});

test('carrierShare: remote writes go through ssh stdin into <share>/<id> only · bad share paths refused', () => {
  const seen: { args: string[]; input?: Buffer }[] = [];
  const spawn = ((_c: string, args: string[], o: { input?: Buffer }) => { seen.push({ args, input: o.input }); return { status: 0, stdout: '' }; }) as never;
  const s = carrierShare('mac-a', { hostShare: 'eln-prl-share', guestShare: '\\\\Mac\\eln-prl-share' }, spawn, 'aaaaaaaa-0000-4000-8000-000000000abc');
  expect(s.guestDir).toBe('\\\\Mac\\eln-prl-share\\aaaaaaaa-0000-4000-8000-000000000abc');
  s.put('uia_runner.py', Buffer.from('x'));
  expect(seen[0]!.args.at(-1)).toBe("mkdir -p -- 'eln-prl-share/aaaaaaaa-0000-4000-8000-000000000abc' && cat > 'eln-prl-share/aaaaaaaa-0000-4000-8000-000000000abc/uia_runner.py'");
  expect(seen[0]!.input?.toString()).toBe('x');
  expect(() => s.put('../x', Buffer.from(''))).toThrow('guest name');
  expect(() => carrierShare('mac-a', { hostShare: '../home', guestShare: '\\\\Mac\\x' }, spawn)).toThrow('carrier share');
  expect(() => carrierShare('mac-a', { hostShare: 'x', guestShare: 'C:\\x' }, spawn)).toThrow('carrier share');
});
