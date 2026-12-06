import type { PracticeGateEvidence, PracticeRun, PracticeRunStatus } from '../../../release/kd-desktop-practice-contract.js';
import { evaluatePracticeGate } from '../../../release/kd-desktop-practice-gate.js';
import type { SimWorldScenario } from '../types.js';

const installer = 'Elanous-0.4.7-synthetic.exe';
const startedAt = Date.parse('2026-12-20T10:00:00+09:00');

function syntheticRun(pcId: string): PracticeRun {
  return {
    pcId, blankWindows11: true, nonStaff: true, helpReceived: false, startedAt, installer,
    events: [
      { step: 'install', outcome: 'complete', at: startedAt + 1, attachment: `synthetic/${pcId}/install.log` },
      { step: 'sign-in', outcome: 'complete', at: startedAt + 2, attachment: `synthetic/${pcId}/chatgpt.log` },
      { step: 'deliver', outcome: 'complete', at: startedAt + 3, attachment: `synthetic/${pcId}/elan-team.log` },
    ],
  };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'KD-DESKTOP-PRACTICE-GATE',
  title: 'Windows 11 practice gate evaluates synthetic classroom readiness evidence',
  async run(ctx) {
    const requiredDefectIds = Array.from({ length: 8 }, (_, index) => `synthetic-defect-${index + 1}`);
    const run = syntheticRun('blank-pc-1');
    const [install, signIn] = run.events;
    const packet: PracticeGateEvidence = {
      publishedInstaller: installer,
      classStartsAt: Date.parse('2027-01-04T10:00:00+09:00'),
      requiredDefectIds,
      greenDefects: requiredDefectIds.map(defectId => ({
        defectId, at: startedAt - 1, attachment: `synthetic/${defectId}.log`,
      })),
      shipment: { installer, guide: 'synthetic-guide.pdf', at: startedAt - 1, attachment: 'synthetic/shipment.log' },
      runs: [run, syntheticRun('blank-pc-2'), syntheticRun('blank-pc-3')],
    };
    const faults: { name: string; events: PracticeRun['events']; expected: PracticeRunStatus }[] = [
      { name: 'installer-read', events: [{ ...install!, step: 'install', outcome: 'read-failure' }],
        expected: 'installation-failed' },
      { name: 'delivery-write', events: [...run.events.slice(0, 2),
        { ...run.events[2]!, step: 'deliver', outcome: 'write-failure' }], expected: 'delivery-failed' },
      { name: 'install-stall', events: [{ ...install!, step: 'install', outcome: 'stalled' }],
        expected: 'incomplete' },
      { name: 'sign-in-stall', events: [install!, { ...signIn!, step: 'sign-in', outcome: 'stalled' }],
        expected: 'incomplete' },
    ];

    const positive = evaluatePracticeGate(packet);
    ctx.recorder.event('kd.practice.synthetic-evidence', { packet, verdict: positive });
    if (!positive.ok) return { ok: false, diff: JSON.stringify(positive) };

    for (const { name, events, expected } of faults) {
      const verdict = evaluatePracticeGate({ ...packet, runs: [{ ...run, events }, ...packet.runs.slice(1)] });
      ctx.recorder.event('kd.practice.synthetic-fault', { name, events, verdict });
      if (verdict.ok || verdict.runs[0]?.status !== expected) {
        return { ok: false, diff: `${name}: ${JSON.stringify(verdict)}` };
      }
    }

    return { ok: true };
  },
}];
