import {
  evaluateWindowsRelease,
  type SmartScreenObservation,
  type WindowsInstallerEvidence,
} from '../../../../apps/desktop/scripts/win-release-contract.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'DESKTOP-WIN-CODESIGN',
  title: 'A signed Windows installer completes on a fresh PC with zero SmartScreen warnings',
  async run(ctx) {
    const installer: WindowsInstallerEvidence = {
      sha256: 'A'.repeat(64), signature: 'valid', timestamped: true,
    };
    const observation: SmartScreenObservation = {
      installerSha256: installer.sha256, freshPc: true, smartScreenEnabled: true,
      internetDownload: true, installCompleted: true, warnings: 0,
    };
    const cases = [
      { name: 'fresh-pc', installer, observation, expected: true },
      { name: 'unsigned', installer: { ...installer, signature: 'invalid' } as const, observation, expected: false },
      { name: 'warning', installer, observation: { ...observation, warnings: 1 }, expected: false },
      { name: 'different-installer', installer, observation: { ...observation, installerSha256: 'B'.repeat(64) }, expected: false },
      { name: 'smartscreen-disabled', installer, observation: { ...observation, smartScreenEnabled: false }, expected: false },
    ];
    for (const sample of cases) {
      const verdict = evaluateWindowsRelease(sample.installer, sample.observation);
      ctx.recorder.event('windows.codesign.synthetic-evidence', { ...sample, synthetic: true, verdict });
      if (verdict.ok !== sample.expected) return { ok: false, diff: `${sample.name}: ${JSON.stringify(verdict)}` };
    }
    return { ok: true };
  },
}];
