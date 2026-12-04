import { expect, test } from 'bun:test';
import { DesktopHealthDoctor } from './desktop-health-doctor';

test('one doctor attempt per outage, with an actionable card on failure', async () => {
  let calls = 0;
  const states: string[] = [];
  const doctor = new DesktopHealthDoctor(async () => { calls++; return false; }, (state) => states.push(state));
  await doctor.unreachable();
  await doctor.unreachable();
  expect(calls).toBe(1);
  expect(states).toEqual(['checking', 'needs-you']);
  doctor.healthy();
  await doctor.unreachable();
  expect(calls).toBe(2);
  expect(states).toEqual(['checking', 'needs-you', 'healthy', 'checking', 'needs-you']);
});

test('a successful doctor run clears the warning; errors fail closed', async () => {
  const states: string[] = [];
  const doctor = new DesktopHealthDoctor(async () => true, (state) => states.push(state));
  await doctor.unreachable();
  expect(states).toEqual(['checking', 'recovered']);
  const failure: string[] = [];
  const failing = new DesktopHealthDoctor(async () => { throw new Error('offline'); }, (state) => failure.push(state));
  await failing.unreachable();
  expect(failure).toEqual(['checking', 'needs-you']);
});
