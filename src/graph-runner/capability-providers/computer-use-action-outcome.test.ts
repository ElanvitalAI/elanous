import { expect, test } from 'bun:test';
import { afterApply, afterAttempt, cancelled, isRetrySafe, mustStop } from './computer-use-action-outcome.js';

const ok = () => undefined;
const broken = () => { throw new Error('disk'); };
const rejecting = async () => { throw new Error('disk'); };

test('applied and recorded: not retryable, the session continues', async () => {
  const outcome = await afterApply(true, ok);
  expect(outcome).toEqual({ status: 'applied', applied: true, recorded: true, retry: false });
  expect(isRetrySafe(outcome)).toBe(false);
  expect(mustStop(outcome)).toBe(false);
});

test('applied then the ledger fails: applied-unrecorded keeps applied, never retried, session must stop', async () => {
  for (const write of [broken, rejecting]) {
    const outcome = await afterApply(true, write);
    expect(outcome).toMatchObject({ status: 'applied-unrecorded', applied: true, recorded: false, retry: false });
    expect(isRetrySafe(outcome)).toBe(false);
    expect(mustStop(outcome)).toBe(true);
  }
});

test('not applied and recorded is the only retry-safe outcome', async () => {
  const outcome = await afterApply(false, ok, 'target busy');
  expect(outcome).toEqual({ status: 'not-applied', applied: false, recorded: true, retry: true, reason: 'target busy' });
  expect(isRetrySafe(outcome)).toBe(true);
  expect(mustStop(outcome)).toBe(false);
});

test('not applied with a ledger fault fails closed', async () => {
  const outcome = await afterApply(false, broken);
  expect(outcome).toMatchObject({ status: 'failed', applied: false, recorded: false, retry: false });
  expect(isRetrySafe(outcome)).toBe(false);
  expect(mustStop(outcome)).toBe(true);
});

test('cancelled is never retried; an unrecorded cancel stops the session', async () => {
  const recorded = await cancelled(ok);
  expect(recorded).toEqual({ status: 'cancelled', applied: false, recorded: true, retry: false, reason: 'aborted' });
  expect(isRetrySafe(recorded)).toBe(false);
  expect(mustStop(recorded)).toBe(false);
  expect(mustStop(await cancelled(broken))).toBe(true);
});

test('afterAttempt: success is applied; a failure before delivery is the only retryable outcome', async () => {
  expect(await afterAttempt({ started: true, ok: true }, ok)).toMatchObject({ status: 'applied', applied: true, retry: false });
  const early = await afterAttempt({ started: false, ok: false }, ok, 'target busy');
  expect(early).toMatchObject({ status: 'not-applied', applied: false, recorded: true, retry: true });
  expect(isRetrySafe(early)).toBe(true);
});

test('afterAttempt: a failure or throw after delivery started is applied-unknown, never retried, session stops', async () => {
  for (const ok_ of [false, 'unknown'] as const) {
    for (const write of [ok, broken]) {
      const outcome = await afterAttempt({ started: true, ok: ok_ }, write);
      expect(outcome).toMatchObject({ status: 'applied-unknown', applied: 'unknown', retry: false,
        recorded: write === ok });
      expect(isRetrySafe(outcome)).toBe(false);
      expect(mustStop(outcome)).toBe(true);
    }
  }
});
