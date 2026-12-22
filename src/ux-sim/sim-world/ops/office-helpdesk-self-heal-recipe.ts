import { randomUUID } from 'node:crypto';
import { mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { signRecipeBody } from '../../../browser-shared/recipe-signing.js';
import { runHelpdesk, type OfficeJobPort } from '../../../office-helpdesk/entry.js';
import type { HelpdeskRecipe } from '../../../office-helpdesk/recipe.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const diagnosis = { phase: 'diagnose', layer: 'api', status: 'done' };
const repair = { phase: 'repair', layer: 'api', status: 'done' };
const screen = { phase: 'confirm', layer: 'screen', status: 'done', captureHandle: 'handle:printer-screen' };
const sequence = ['cim-event-log', 'print-spooler-restart', 'skydive'];
const cases = {
  printer: { status: 'done', card: null, calls: sequence, rows: [diagnosis, repair, screen] },
  unknown: { status: 'diagnosis', card: 'diagnosis', calls: [], rows: [] },
  tampered: { status: 'diagnosis', card: 'diagnosis', calls: [], rows: [] },
  missingLog: { status: 'diagnosis', card: 'diagnosis', calls: ['cim-event-log'], rows: [diagnosis] },
  uac: { status: 'paused', card: 'needs-human', calls: ['cim-event-log', 'print-spooler-restart'],
    rows: [diagnosis, { ...repair, status: 'needs-human' }] },
  mismatch: { status: 'needs-repair', card: 'diagnosis', calls: sequence,
    rows: [diagnosis, repair, { ...screen, status: 'needs-repair' }] },
};

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'OFFICE-HELPDESK-SELF-HEAL-RECIPE',
  title: 'Verify printer recovery and safe helpdesk handoffs',
  async run(ctx) {
    const [body]: HelpdeskRecipe[] = JSON.parse(readFileSync(
      join(import.meta.dir, '../../../../test/fixtures/office-helpdesk/seeds.json'), 'utf8'));
    if (!body) return simWorldFailure('Missing printer fixture');
    const signingKey = randomUUID();
    const sig = signRecipeBody(body, signingKey);
    for (const [name, expected] of Object.entries(cases)) {
      const root = join(ctx.universeRoot, name);
      const dir = join(root, 'recipes', 'office');
      mkdirSync(dir, { recursive: true });
      writeFileSync(join(dir, 'printer.json'), JSON.stringify({
        body: name === 'tampered' ? { ...body, revision: 2 } : body, sig,
      }));

      const calls: string[] = [];
      let running = false;
      const job: OfficeJobPort = { async run(_target, step) {
        calls.push(step.operation);
        switch (step.operation) {
          case 'cim-event-log':
            return { status: 'done', cim: true, eventLog: name !== 'missingLog', finding: 'spooler-stopped' };
          case 'print-spooler-restart':
            if (name === 'uac') return { status: 'needs-human' };
            running = true;
            return { status: 'done' };
          case 'skydive':
            return { status: 'done', captureHandle: 'handle:printer-screen',
              observed: running && name !== 'mismatch' ? 'printer-ready' : 'printer-offline' };
          default:
            return { status: 'failed' };
        }
      } };
      const receipt = await runHelpdesk({
        symptom: name === 'unknown' ? 'The desk lamp flickers' : '프린터 안 됨',
        targetHandle: 'handle:synthetic-printer',
      }, { root, signingKey, job });
      const receipts = join(root, 'receipts', 'office-helpdesk');
      const files = readdirSync(receipts);
      const actual = { status: receipt.status, card: receipt.card, calls, rows: receipt.rows };
      ctx.recorder.event('office.helpdesk.result', { name, ...actual, receipts: files.length });
      if (!isDeepStrictEqual(actual, expected) || files.length !== 1
        || !isDeepStrictEqual(JSON.parse(readFileSync(join(receipts, files[0]!), 'utf8')), receipt)) {
        return simWorldFailure(JSON.stringify({ name, expected, actual, receipts: files.length }), 'Unexpected helpdesk receipt');
      }
    }
    return { ok: true };
  },
}];
