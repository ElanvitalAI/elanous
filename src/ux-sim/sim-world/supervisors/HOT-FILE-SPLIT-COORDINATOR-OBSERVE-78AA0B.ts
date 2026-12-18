import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { observeCoordinatorOrgan, observationPath } from '../../../kit/elan-organ/coordinator-observe.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'HOT-FILE-SPLIT-COORDINATOR-OBSERVE-78AA0B',
  title: 'Coordinator mail responsibility split preserves the live unknown-agent response',
  async run(ctx) {
    const agentId = 'synthetic-unassigned-coordinator';
    const result = await observeCoordinatorOrgan({ stateRoot: ctx.universeRoot, agentId, organs: [] });
    const saved = JSON.parse(readFileSync(observationPath(ctx.universeRoot, agentId), 'utf8'));
    const entry = readFileSync(join(import.meta.dir, '../../../kit/elan-organ/coordinator-observe.ts'), 'utf8');
    const mail = readFileSync(join(import.meta.dir, '../../../kit/elan-organ/coordinator-mail.ts'), 'utf8');
    const observed = { unknown: result.outcome === 'unknown' && result.why.includes('no organ names'),
      saved: saved.outcome === result.outcome && saved.why === result.why,
      split: !entry.includes('export function intakeOrganMail(') && mail.includes('export function intakeOrganMail(') };
    ctx.recorder.event('coordinator.split', observed);
    return Object.values(observed).every(Boolean) ? { ok: true } : { ok: false, reason: 'split-or-entrypoint', diff: JSON.stringify(observed) };
  },
}];
