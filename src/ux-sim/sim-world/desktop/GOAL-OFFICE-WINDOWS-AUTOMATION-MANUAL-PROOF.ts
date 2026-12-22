import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { checkWindowsOfficeManual, manualPath } from '../../../../scripts/check-windows-office-manual.js';
import type { ManualIssue } from '../../../../scripts/check-windows-office-manual.js';
import type { SimWorldScenario } from '../types.js';

const cases: readonly { id: string; title: string; inject: (text: string) => string; expected: ManualIssue[] }[] = [
  { id: 'GOAL-OFFICE-WINDOWS-AUTOMATION-MANUAL-PROOF', title: 'Office manual matches safety and real CLI entry',
    inject: text => text, expected: [] },
  { id: 'OFFICE-WINDOWS-MANUAL-CLI-DRIFT', title: 'L2: synthetic CLI drift is rejected by the doc entry',
    inject: text => text.replace('eln doctor --onboarding --json', 'eln doctor --removed-office-option --json'), expected: ['cli-drift'] },
  { id: 'OFFICE-WINDOWS-MANUAL-HOST-LITERAL', title: 'L2: synthetic host literal is rejected by the doc entry',
    inject: text => `${text}\nInvoke-Command -ComputerName fixture.invalid\n`, expected: ['host-literal'] },
];

export const simWorldScenarios: readonly SimWorldScenario[] = cases.map(scene => ({
  id: scene.id, title: scene.title,
  async run(ctx) {
    const markdown = readFileSync(resolve(import.meta.dir, '../../../../', manualPath), 'utf8');
    const issues = await checkWindowsOfficeManual(scene.inject(markdown));
    ctx.recorder.event('desktop.office_manual.checked', { synthetic: true, issues });
    return JSON.stringify(issues) === JSON.stringify(scene.expected)
      ? { ok: true }
      : { ok: false, reason: 'office-manual-contract', diff: JSON.stringify({ expected: scene.expected, actual: issues }) };
  },
}));
