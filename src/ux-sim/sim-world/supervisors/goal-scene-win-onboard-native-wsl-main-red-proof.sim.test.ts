import { expect, test } from 'bun:test';
import { simWorldScenarios } from './goal-scene-win-onboard-native-wsl-main-red-proof.js';
import type { SimWorldScenarioContext } from '../types.js';
import { AssertionError } from 'node:assert';
import { FirstRunSetup } from '../../../../apps/desktop/src/first-run-setup.js';
import { simWorldScenarios as desktopScenarios } from '../desktop/win-onboard-native-first-wsl-add.js';

const onboarding = desktopScenarios.find(scenario => scenario.id === 'WIN-ONBOARD-NATIVE-FIRST-WSL-ADD')!;
const ctx = { recorder: { event: () => {} } } as unknown as SimWorldScenarioContext;

test('supervisor proof exercises native-first no-ask through the actual setup entry point', async () => {
  const events: Array<{ name: string; data: any }> = [];
  const ctx = { recorder: { event: (name: string, data: unknown) => events.push({ name, data }) } } as unknown as SimWorldScenarioContext;
  expect(await simWorldScenarios[0]!.run(ctx)).toEqual({ ok: true });
  const noAsk = events.find(event => event.name === 'windows.wsl.add' && event.data.outcome === 'no-ask');
  expect(noAsk).toBeDefined();
  expect(noAsk!.data.modes).toEqual([]);
  expect(noAsk!.data.opened).toHaveLength(1);
  expect(events.some(event => event.name === 'windows.wsl.add' && event.data.outcome === 'later')).toBe(true);
  const empty = events.find(event => event.name === 'windows.native.upgrade-empty');
  expect(empty!.data.opened).toBe(2); // first start and the reopen each open the app once
  expect(empty!.data.order.slice(0, 7)).toEqual(['install', 'doctor --fix --yes --json', 'git', 'node', 'python', 'codex', 'doctor --upgrade --json']);
  expect(events.find(event => event.name === 'windows.native.mutation')!.data).toEqual({ disabled: 'nativeDoctorUpgrade', red: true });
});

test('proof sees the actual no-ask order AssertionError from the mutated original scenario', async () => {
  const real = onboarding.run;
  let calls = 0;
  let caught: unknown;
  onboarding.run = async (context) => {
    calls++;
    try { return await real(context); } catch (error) { caught = error; throw error; }
  };
  try {
    expect(await simWorldScenarios[0]!.run(ctx)).toEqual({ ok: true });
    expect(calls).toBe(2);
    expect(caught).toBeInstanceOf(AssertionError);
    const assertion = caught as AssertionError;
    expect(assertion.message).toMatch(/^no-ask(?:\n|$)/);
    expect(assertion.operator).toBe('deepStrictEqual');
    expect(assertion.actual).toEqual(['install', 'doctor --fix --yes --json', 'git', 'node', 'python', 'codex']);
    expect(assertion.expected).toEqual(['install', 'doctor --fix --yes --json', 'git', 'node', 'python', 'codex', 'doctor --upgrade --json']);
  } finally { onboarding.run = real; }
});

test('proof rejects a mutant that does not fail', async () => {
  const real = onboarding.run;
  let calls = 0;
  onboarding.run = async (context) => ++calls === 2 ? { ok: true } : real(context);
  try {
    await expect(simWorldScenarios[0]!.run(ctx)).rejects.toThrow('disabling the doctor upgrade step must turn the scene RED');
    expect(calls).toBe(2);
  } finally { onboarding.run = real; }
});

test.each([
  ['ordinary error with no-ask message', new Error('no-ask')],
  ['unrelated assertion', new AssertionError({ message: 'different assertion' })],
  ['misleading no-ask assertion', new AssertionError({ message: 'no-ask', actual: 1, expected: 2, operator: 'strictEqual' })],
  ['wrong actual order', new AssertionError({ message: 'no-ask', actual: [], expected: ['install', 'doctor --fix --yes --json', 'git', 'node', 'python', 'codex', 'doctor --upgrade --json'], operator: 'deepStrictEqual' })],
  ['wrong expected order', new AssertionError({ message: 'no-ask', actual: ['install', 'doctor --fix --yes --json', 'git', 'node', 'python', 'codex'], expected: [], operator: 'deepStrictEqual' })],
  ['wrong assertion message', new AssertionError({ message: 'other', actual: ['install', 'doctor --fix --yes --json', 'git', 'node', 'python', 'codex'], expected: ['install', 'doctor --fix --yes --json', 'git', 'node', 'python', 'codex', 'doctor --upgrade --json'], operator: 'deepStrictEqual' })],
  ['unrelated multiline assertion', new AssertionError({ message: 'no-ask\nunrelated failure', actual: ['install', 'doctor --fix --yes --json', 'git', 'node', 'python', 'codex'], expected: ['install', 'doctor --fix --yes --json', 'git', 'node', 'python', 'codex', 'doctor --upgrade --json'], operator: 'deepStrictEqual' })],
  ['non-error throw', 'no-ask'],
  ['null throw', null],
])('proof rejects %s from the mutated scenario', async (_label, failure) => {
  const real = onboarding.run;
  const proto = FirstRunSetup.prototype as unknown as { nativeDoctorUpgrade: () => Promise<boolean> };
  const upgrade = proto.nativeDoctorUpgrade;
  let calls = 0;
  onboarding.run = async (context) => {
    if (++calls === 2) throw failure;
    return real(context);
  };
  try {
    await expect(simWorldScenarios[0]!.run(ctx)).rejects.toBe(failure);
    expect(calls).toBe(2);
    expect(proto.nativeDoctorUpgrade).toBe(upgrade);
  } finally { onboarding.run = real; }
});
