import type { SimWorldScenario } from '../types.js';
import { onboardingPassed, type OnboardingEvent } from './ainuc-onboarding.js';

// Synthetic receipts from one isolated run per case. The recorder retains the
// failed SSH output and the post-restart SSH and pregate results.
const windows = { kind: 'ssh', target: 'windows', exitCode: 0, output: 'sim-windows' } as const;
const wsl = { kind: 'ssh', target: 'wsl', exitCode: 0, output: 'sim-wsl' } as const;
const pregate = { kind: 'pregate', status: 'PASS', output: 'Pregate completed' } as const;
const chat = {
  kind: 'installed-chat',
  prompt: 'Hello',
  reply: 'Hello from the installed desktop',
  capture: 'sim://desktop/chat/turn-1',
} as const;
const offline = { ...wsl, exitCode: 255, output: 'ssh: Connection timed out' };
const denied = { ...windows, exitCode: 255, output: 'ssh: Permission denied (publickey).' };
const restart = { kind: 'wsl-restarted' } as const;
const failedPregate = { ...pregate, status: 'FAIL', output: 'Pregate failed' } as const;

const cases: { name: string; events: OnboardingEvent[]; passed: boolean }[] = [
  { name: 'complete', events: [windows, wsl, pregate, chat], passed: true },
  { name: 'key-rejected', events: [denied], passed: false },
  { name: 'wsl-offline', events: [windows, offline, chat], passed: false },
  {
    name: 'restart-without-fresh-pregate',
    events: [windows, wsl, pregate, chat, offline, restart, wsl],
    passed: false,
  },
  {
    name: 'restart-pregate-failed',
    events: [windows, offline, restart, wsl, failedPregate, chat],
    passed: false,
  },
  {
    name: 'restart-recovered',
    events: [windows, offline, restart, wsl, pregate, chat],
    passed: true,
  },
  { name: 'missing-capture', events: [windows, wsl, pregate, { ...chat, capture: ' ' }], passed: false },
];

export const simWorldScenarios: SimWorldScenario[] = [{
  id: 'RES-ONBOARD-AINUC',
  title: 'Windows and WSL onboarding requires SSH, pregate, and installed chat receipts',
  async run({ recorder }) {
    const mismatches: string[] = [];
    for (const fixture of cases) {
      for (const event of fixture.events) {
        recorder.event('onboarding-receipt', { case: fixture.name, source: 'synthetic', ...event });
      }
      const passed = onboardingPassed(fixture.events);
      recorder.event('onboarding-verdict', { case: fixture.name, source: 'synthetic', passed });
      if (passed !== fixture.passed) mismatches.push(fixture.name);
    }
    return mismatches.length
      ? { ok: false, reason: 'Unexpected onboarding verdict', diff: mismatches.join(', ') }
      : { ok: true };
  },
}];
