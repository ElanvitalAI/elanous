import { mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { runHelpdesk, type OfficeJobPort } from '../../../office-helpdesk/entry.js';
import type { HelpdeskRecipe } from '../../../office-helpdesk/recipe.js';
import { signRecipeBody } from '../../../browser-shared/recipe-signing.js';
import type { SimWorldScenario } from '../types.js';

const cases = [
  ['PROOF', 'done', 'confirmed', 1, 1],
  ['UNKNOWN', 'diagnosis', 'unknown-symptom', 0, 0],
  ['UAC', 'paused', 'elevation-or-secure-desktop', 0, 0],
  ['MISMATCH', 'needs-repair', 'screen-mismatch', 1, 1],
  ['NO-FACTS', 'diagnosis', 'diagnosis-not-confirmed', 0, 0],
  ['HOST-LOSS', 'paused', 'office-job-unavailable', 0, 0],
] as const;
/** Script only the external office-job boundary. The entry, signed store, diagnosis
 * gate, phase sequencing and persisted receipt are production code. */
export function scenarios(repairEnabled = true): readonly SimWorldScenario[] {
  return cases.map(([name, status, reason, repairs, captures]) => ({
    id: `GOAL-OFFICE-HELPDESK-SELF-HEAL-RECIPE-${name}`,
    title: `Office helpdesk ${name}: signed recipe through the office job port`,
    async run(ctx) {
      const root = join(ctx.universeRoot, name);
      const dir = join(root, 'recipes', 'office');
      mkdirSync(dir, { recursive: true });
      const key = 'synthetic-recipe-key';
      const seeds: HelpdeskRecipe[] = JSON.parse(readFileSync(join(import.meta.dir, '../../../../test/fixtures/office-helpdesk/seeds.json'), 'utf8'));
      for (const body of seeds) writeFileSync(join(dir, body.name + '.json'), JSON.stringify({ body, sig: signRecipeBody(body, key) }));
      let repairCount = 0, captureCount = 0;
      const phases: string[] = [];
      const job: OfficeJobPort = { async run(_target, step) {
        phases.push(step.phase);
        if (name === 'HOST-LOSS') throw new Error('Synthetic host unavailable');
        if (step.phase === 'diagnose') return { status: 'done', cim: name !== 'NO-FACTS', eventLog: true, finding: 'spooler-stopped' };
        if (step.phase === 'repair') {
          if (name === 'UAC') return { status: 'needs-human' };
          if (repairEnabled) repairCount++;
          return { status: 'done' };
        }
        captureCount++;
        return { status: 'done', observed: name !== 'MISMATCH' && repairCount === 1 ? 'printer-ready' : 'printer-offline', captureHandle: 'handle:synthetic-capture' };
      } };
      const receipt = await runHelpdesk({ symptom: name === 'UNKNOWN' ? 'Unrecognized synthetic symptom' : '프린터 안 됨', targetHandle: 'handle:synthetic-target' }, { root, signingKey: key, job });
      const files = readdirSync(join(root, 'receipts', 'office-helpdesk'));
      const actual = { status: receipt.status, reason: receipt.reason, repairs: repairCount, captures: captureCount, receipts: files.length };
      const expected = { status, reason, repairs, captures, receipts: 1 };
      const persisted = JSON.parse(readFileSync(join(root, 'receipts', 'office-helpdesk', files[0]!), 'utf8'));
      ctx.recorder.event('office.helpdesk.receipt', { actual, expected, phases, receipt });
      const ok = JSON.stringify(actual) === JSON.stringify(expected) && JSON.stringify(persisted) === JSON.stringify(receipt)
        && (name !== 'PROOF' || phases.join(',') === 'diagnose,repair,confirm')
        && (name !== 'UNKNOWN' || phases.length === 0)
        && (name !== 'UAC' || receipt.card === 'needs-human')
        && (name !== 'MISMATCH' || receipt.rows.at(-1)?.status === 'needs-repair');
      return ok ? { ok: true } : { ok: false, reason: 'Helpdesk receipt differs', diff: JSON.stringify({ actual, expected }) };
    },
  }));
}
export const simWorldScenarios = scenarios();
