import { expect, test } from 'bun:test';
import { onboardingPassed, type OnboardingEvent } from './ainuc-onboarding.js';

test('requires both SSH outputs, a pregate PASS, and an installed chat capture', () => {
  const events: OnboardingEvent[] = [
    { kind: 'ssh', target: 'windows', exitCode: 0, output: 'sim-windows' },
    { kind: 'ssh', target: 'wsl', exitCode: 0, output: 'sim-wsl' },
    { kind: 'pregate', status: 'PASS', output: 'Pregate completed' },
    { kind: 'installed-chat', prompt: 'Hello', reply: 'Hello from the desktop', capture: 'sim://chat/turn-1' },
  ];
  expect(onboardingPassed(events)).toBe(true);
  for (const [index] of events.entries()) {
    expect(onboardingPassed(events.filter((_, position) => position !== index))).toBe(false);
  }
});
