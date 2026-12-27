import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { checkOfficeRolloutDoc, officeManual } from '../../../../scripts/office-rollout-doc-check.js';
import type { SimWorldScenario } from '../types.js';

const root = resolve(import.meta.dir, '../../../..');
const cases = [
  { id: 'GOAL-OFFICE-ROLLOUT-MANUAL-PROOF', suffix: '', expected: [] },
  { id: 'OFFICE-ROLLOUT-MANUAL-PRIVATE-LITERAL',
    suffix: '\nCustomer: Synthetic Fixture\nHostname: synthetic.invalid\n', expected: ['private-literal', 'private-literal'] },
  { id: 'OFFICE-ROLLOUT-MANUAL-UNKNOWN-COMMAND',
    suffix: '\n```sh\nelanous synthetic-missing-office-command --json\n```\n', expected: ['unknown-command'] },
];
export const simWorldScenarios: readonly SimWorldScenario[] = cases.map(scene => ({
  id: scene.id,
  title: `Office rollout documentation: ${scene.id}`,
  async run(ctx) {
    const manual = readFileSync(resolve(root, officeManual), 'utf8');
    const map = readFileSync(resolve(root, 'docs/handbook/ENTRY-MAP-2026-10-15.md'), 'utf8');
    assert(map.includes('../manual/MANUAL-office-rollout.md'), 'ENTRY-MAP must link the manual');
    const findings = checkOfficeRolloutDoc(manual + scene.suffix);
    assert.deepEqual(findings.map(row => row.kind), scene.expected);
    if (scene.id === 'GOAL-OFFICE-ROLLOUT-MANUAL-PROOF') {
      assert.deepEqual(
        checkOfficeRolloutDoc(manual + '\n```sh\nelanous --nonsense\n```\n').map(row => row.kind),
        ['unknown-command'],
      );
      assert.deepEqual(
        checkOfficeRolloutDoc(manual + '\nSee customer Acme for details.\n').map(row => row.kind),
        ['private-literal'],
      );
    }
    ctx.recorder.event('desktop.office-rollout.doc-check', { scene: scene.id, findings });
    return { ok: true };
  },
}));
