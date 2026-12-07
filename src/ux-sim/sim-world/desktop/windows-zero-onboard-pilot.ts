import { windowsPilotSteps, type PilotEvent, type PilotRun } from '../../../release/windows-pilot-contract.js';
import { evaluateWindowsPilot } from '../../../release/windows-pilot.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'DESKTOP-WIN-ZERO-ONBOARD-PILOT',
  title: 'Windows pilot receipts from synthetic onboarding and fault events',
  async run(ctx) {
    const events = windowsPilotSteps.map((step, index): PilotEvent => ({
      step, outcome: 'complete', atMs: (index + 1) * 112_500, evidence: `synthetic/${step}`,
    }));
    const onboarding: PilotRun[] = ['pilot-1', 'pilot-2', 'pilot-3'].map(pcId => ({
      pcId, zeroBase: true, nonDeveloper: true, startedAtMs: 0, case: 'onboarding', events,
    }));
    const primary = onboarding[0]!;
    const install = events[0]!;
    const output = events[6]!;
    const wsl = events[1]!;
    const runs: PilotRun[] = [
      ...onboarding,
      { ...primary, case: 'installer-read', events: [{ ...install, outcome: 'read-failed' }] },
      { ...primary, case: 'practice-write', events: [...events.slice(0, 6), { ...output, outcome: 'write-failed' }] },
      { ...primary, case: 'restart', events: [
        install,
        { ...wsl, atMs: wsl.atMs - 2, outcome: 'interrupted' },
        { ...wsl, atMs: wsl.atMs - 1, outcome: 'resumed' },
        ...events.slice(1),
      ] },
    ];
    const receipt = evaluateWindowsPilot(runs);
    ctx.recorder.event('windows.pilot.synthetic.receipt', { receipt });

    const latest = events.at(-1)!;
    const late = { ...primary, events: [...events.slice(0, -1), { ...latest, atMs: latest.atMs + 1 }] };
    const fallback = evaluateWindowsPilot([late, ...runs.slice(1)]);
    ctx.recorder.event('windows.pilot.synthetic.fallback', { receipt: fallback });

    if (receipt.verdict !== 'PASS' || fallback.proceedWith !== 'Codex Desktop') {
      return { ok: false, diff: JSON.stringify({ receipt, fallback }) };
    }
    return { ok: true };
  },
}];
