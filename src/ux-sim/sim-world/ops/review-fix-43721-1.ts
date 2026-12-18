import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { liveIncidentIo } from '../../../kit/incident/live.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'REVIEW-FIX-43721-1',
  title: 'Preserve OP delivery unless the incident owner is registered',
  async run(ctx) {
    const dir = join(ctx.universeRoot, 'cos');
    mkdirSync(dir, { recursive: true });
    // Retry two saved decisions, then send a fresh incident and a ladder escalation.
    writeFileSync(join(dir, 'intake.jsonl'), [
      JSON.stringify({ id: 'retry', decision: 'fold', reason: 'duplicate', owner: 'ORG-SENSOR' }),
      JSON.stringify({ id: 'known', decision: 'fold', reason: 'duplicate', owner: 'GUARDIAN' }),
    ].join('\n') + '\n');
    const sent: string[][] = [];
    const io = liveIncidentIo(ctx.universeRoot, (key, to) => sent.push([key, to]));
    if (!io?.notify) return { ok: false, diff: 'Incident policy unavailable' };
    for (const id of ['retry', 'known', 'fresh', 'escalation']) {
      io.notify({ kind: 'mail', to: 'OP', role: id === 'escalation' ? 'eln_op' : 'owner',
        key: 'subject-lost:' + id, body: 'Subject unavailable', dedupeKey: id,
        mailKind: 'event', actionRequired: false, threadRef: 'incident:subject-lost:' + id });
    }
    ctx.recorder.event('incident-deliveries', { sent });
    const expected = [['retry', 'OP'], ['known', 'GUARDIAN'], ['fresh', 'GUARDIAN'], ['escalation', 'OP']];
    return JSON.stringify(sent) === JSON.stringify(expected)
      ? { ok: true }
      : { ok: false, diff: `Expected ${JSON.stringify(expected)}, got ${JSON.stringify(sent)}` };
  },
}];
