import { expect, test } from 'bun:test';
import { RelayAdmission } from './admission';
import { RELAY_OFF, type RelayPolicy } from './policy';

const fixtureSeats = 2;
const policy: RelayPolicy = {
  ...RELAY_OFF, enabled: true, order: ['agy'],
  backends: { agy: { id: 'agy', route: 'agy', payer: 'agy', maxSessions: fixtureSeats, enabled: true } },
};

test('near-full admission distinguishes new and previously admitted capsules', async () => {
  let usage: number | null = 88;
  const admission = new RelayAdmission(policy, {
    payerUsagePercent: () => usage,
    nearFullPercent: () => 90,
    payerFactor: () => usage === 95 ? 0 : 1,
  });
  const first = await admission.admit('agy', 'existing');
  expect(first.ok).toBe(true);
  if (!first.ok) throw new Error(first.detail);
  first.release();
  usage = 90;
  expect(await admission.admit('agy', 'new')).toMatchObject({ ok: false, refusal: 'near-full' });
  const continued = await admission.admit('agy', 'existing');
  expect(continued.ok).toBe(true);
  if (!continued.ok) throw new Error(continued.detail);
  continued.release();
  usage = 95;
  expect(await admission.admit('agy', 'existing')).toMatchObject({ ok: false, refusal: 'payer-at-cap' });
  usage = null;
  const unknown = await admission.admit('agy', 'unknown');
  expect(unknown.ok).toBe(true);
  if (unknown.ok) unknown.release();
});

test('near-full admission reads the supplied brain-door line rather than a duplicate', async () => {
  let usage = 90;
  let nearFull = 91;
  const admission = new RelayAdmission(policy, {
    payerUsagePercent: () => usage,
    nearFullPercent: () => nearFull,
    payerFactor: () => 1,
  });
  const belowChangedLine = await admission.admit('agy', 'policy-line');
  expect(belowChangedLine.ok).toBe(true);
  if (belowChangedLine.ok) belowChangedLine.release();
  nearFull = 90;
  const policyLine2 = await admission.admit('agy', 'policy-line-2');
  const changedPolicyAssertion = !policyLine2.ok && policyLine2.refusal === 'near-full' && nearFull === 90;
  expect(changedPolicyAssertion).toBe(true);
});

test('near-full refusal retains a reason when no alternate backend is available', async () => {
  const admission = new RelayAdmission(policy, {
    payerUsagePercent: () => 90,
    nearFullPercent: () => 90,
    payerFactor: () => 1,
  });
  expect(await admission.admit('agy', 'no-alternate')).toMatchObject({
    ok: false, refusal: 'near-full', detail: expect.stringContaining('brain-door near_full.percent 90%'),
  });
});

test('returning queued turns keep the ban exception while near-full still refuses new capsules', async () => {
  let usage = 80;
  let banned = false;
  const singleSeat = 1;
  const claudePolicy: RelayPolicy = {
    ...policy, backends: { agy: { ...policy.backends.agy!, payer: 'claude:one', maxSessions: singleSeat } },
  };
  const admission = new RelayAdmission(claudePolicy, {
    payerUsagePercent: () => usage,
    nearFullPercent: () => 90,
    payerFactor: () => 1,
    claudeBan: (_now, _cache, _backend, begun) => banned && !begun ? 'banned' : null,
  });
  const prior = await admission.admit('agy', 'returner');
  expect(prior.ok).toBe(true);
  if (!prior.ok) throw new Error(prior.detail);
  prior.release();
  const holder = await admission.admit('agy', 'holder');
  if (!holder.ok) throw new Error(holder.detail);
  const waiting = admission.admit('agy', 'returner', undefined, { returning: true });
  usage = 90;
  banned = true;
  expect(admission.check('agy', 'returner')).toBeNull();
  expect(await admission.admit('agy', 'new')).toMatchObject({ ok: false, refusal: 'account-banned' });
  holder.release();
  const resumed = await waiting;
  expect(resumed.ok).toBe(true);
  if (resumed.ok) resumed.release();
  banned = false;
  expect(await admission.admit('agy', 'new')).toMatchObject({ ok: false, refusal: 'near-full' });
});

test('a usage read failure is unknown and does not block admission', async () => {
  let usageReaderFailed = false;
  const admission = new RelayAdmission(policy, {
    payerUsagePercent: () => { usageReaderFailed = true; throw new Error('ledger unavailable'); },
    nearFullPercent: () => 90,
    payerFactor: () => 1,
  });
  const result = await admission.admit('agy', 'unreadable-usage');
  const failedReadWasNotZeroAssertion = usageReaderFailed && result.ok;
  expect(failedReadWasNotZeroAssertion).toBe(true);
  if (result.ok) result.release();
});
